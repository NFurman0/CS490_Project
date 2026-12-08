# Review Ingestion Approach (S1-019, S1-020)

ReviewLens supports one review platform: **Google Maps**. Reviews come from **SerpApi's [Google Maps Reviews API](https://serpapi.com/google-maps-reviews-api)**. Only the API calls SerpApi. The browser never does.

## Why SerpApi

- Google has no public API that returns all of a place's reviews. The official Places API returns at most 5.
- Scraping Google Maps directly needs browser automation, breaks whenever the page changes, and is against Google's terms. SerpApi handles that and returns stable JSON.
- Each request returns one page of reviews and costs one search from the team's SerpApi plan.

## Where the code lives

| File                                                          | Job                                                                                          |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `apps/api/src/modules/ingestion/review-source.ts`             | The `ReviewSource` interface and the `RawReview` shape. The rest of the app uses only these. |
| `apps/api/src/adapters/serpapi/place-url.ts`                  | Turns a Google Maps URL into a SerpApi place identifier.                                     |
| `apps/api/src/adapters/serpapi/serpapi.client.ts`             | Fetches one page from SerpApi and turns failures into outcome codes.                         |
| `apps/api/src/adapters/serpapi/serpapi.parser.ts`             | Pure parsing of a SerpApi response into `RawReview` records.                                 |
| `apps/api/src/adapters/serpapi/serpapi-review-source.ts`      | Puts the pieces together: resolve, page, cap.                                                |
| `apps/api/src/modules/ingestion/ingestion.routes.ts`          | The endpoint that starts a run (S1-019).                                                     |
| `apps/api/src/modules/ingestion/ingestion.service.ts`         | The request checks, the run lifecycle, and the call to the `ReviewSource`.                   |
| `apps/api/src/modules/ingestion/ingestion-runs.repository.ts` | Database access for `IngestionRun`.                                                          |

Parsing is separate from HTTP and from the UI, so it is tested against saved responses with no network.

## Supported source URLs

| Format                 | Example                                                                                       | Becomes                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Full place link        | `https://www.google.com/maps/place/Name/@40.7,-74.1,17z/data=!4m6!3m5!1s0x89c2…:0x40a0…!8m2…` | `data_id`                                                        |
| Place ID query         | `https://www.google.com/maps/place/?q=place_id:ChIJ…`                                         | `place_id`                                                       |
| Search link with place | `https://www.google.com/maps/search/?api=1&query=…&query_place_id=ChIJ…`                      | `place_id`                                                       |
| Share short link       | `https://maps.app.goo.gl/…` or `https://goo.gl/maps/…`                                        | Its redirect is read once and parsed as one of the formats above |

Country domains such as `google.co.uk` work. Any other URL, such as a Maps search with no single place, directions, or a non-Google site, fails as `SOURCE_UNRESOLVABLE` without calling SerpApi. For short links we only read the `Location` header of the redirect. We never load the Google Maps page itself.

## Paging and the review cap

1. Page 1 is requested with `engine=google_maps_reviews`, `data_id` or `place_id`, `hl=en`, and `sort_by=newestFirst`. SerpApi's default page size is 10.
2. While SerpApi returns a `next_page_token` and we have fewer than `MAX_REVIEWS_PER_RUN` reviews, the next page is requested with that token and `num=20`.
3. Every page also sets `no_cache=true`: an explicit first ingestion or refresh should not reuse a potentially hour-old SerpApi response. This forces a fresh provider search per page, consuming quota even when a cached result would have been free.
4. The result is trimmed to `MAX_REVIEWS_PER_RUN` (default 50 raw reviews). This is **not a four-search budget**: underfilled nonempty pages with a next token can require up to one paid request per raw review (50 searches at the default cap). An empty page stops paging.

Paging also stops if a page comes back empty, so a bad token can never loop and spend searches.

## Field mapping (SerpApi → `RawReview`)

| `RawReview`      | SerpApi field                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| `sourceReviewId` | `review_id`                                                                                                 |
| `text`           | `extracted_snippet.original`, else `snippet` (the original language is preferred over Google's translation) |
| `rating`         | `rating` (numbers only. Any other type becomes `null`.)                                                     |
| `reviewerName`   | `user.name`                                                                                                 |
| `publishedAt`    | `iso_date`                                                                                                  |
| `reviewUrl`      | `link`                                                                                                      |
| `metadata`       | `likes`, `date` → `relativeDate`, `user.local_guide` → `reviewerIsLocalGuide`, `response` → `ownerResponse` |

The adapter **extracts but does not judge**. A record with missing text or rating is passed on with `null` in that field. The normalizer (S1-021) decides what happens to invalid records. One malformed record never causes the rest of the page to be dropped.

The ingestion run stores both `reviewCount` (rows successfully inserted) and `skippedCount` (source records rejected by normalization). Missing text, invalid ratings, and malformed individual source records increase the skipped count; they are not saved as Reviews. The latest-run API returns these counts after a page refresh. A provider failure before any records are returned has a skipped count of zero.

## Outcomes

Source and provider failures are returned as values, not thrown (Engineering Standards §6.4):

| Situation                                                                       | Result                                                                 |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| URL is not a Google Maps place                                                  | `SOURCE_UNRESOLVABLE`                                                  |
| SerpApi says it found nothing, and returns no place info                        | `SOURCE_UNRESOLVABLE`                                                  |
| The place exists but has no reviews                                             | `SOURCE_NO_REVIEWS`                                                    |
| No response within 15 seconds                                                   | `PROVIDER_TIMEOUT`                                                     |
| HTTP 429, or "run out of searches"                                              | `PROVIDER_QUOTA_EXHAUSTED`                                             |
| Network failure, non-JSON body, unexpected shape, invalid API key, other errors | `PROVIDER_ERROR`                                                       |
| Page 1 succeeded but a later page failed                                        | Success with the reviews collected so far, plus `stoppedEarly: <code>` |

## Starting a run (S1-019)

`POST /api/analysis-targets/:targetId/ingestion-runs` with an empty body starts ingestion for one target. The source is always the target's stored `sourceUrl`. The client cannot pass a different URL.

The checks run in this order, and the first one that fails ends the request (`docs/security-guardrails.md` §4.3):

1. **Signed in.** Otherwise `401 UNAUTHENTICATED` (`requireUser`).
2. **Target exists and the caller owns it.** One query by `targetId` and `ownerId`. A missing target, someone else's target, and a `targetId` that is not a UUID all get the same `404 NOT_FOUND`, so the response never reveals whether a target exists.
3. **Source information is present.** A target with a blank `sourceUrl` gets `400 VALIDATION_FAILED` with a message saying the link is missing.

Only after all three pass is an `IngestionRun` created (`status: running`) and the `ReviewSource` called. A request that fails a check creates no run and never reaches SerpApi. The integration tests assert both.

The run then finishes with one of these outcomes. Source outcomes return `201` with the run
because the request itself was valid; unexpected errors return a generic HTTP `500`:

| Source result                             | Run                                                                                           |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- |
| Usable reviews saved                      | `succeeded`, `reviewCount` = number inserted                                                  |
| Reviews saved, but a later page failed    | `succeeded`, `reviewCount` = number inserted, `errorCode` = why paging stopped (a partial result) |
| Any outcome code from the table above     | `failed`, that `errorCode`, `reviewCount: 0`                                                  |
| The source throws (a bug)                 | Run marked `failed` / `PROVIDER_ERROR`, then a generic `500`                                  |
| Saving reviews fails                      | Batch rolled back; run marked `failed` / `PERSISTENCE_ERROR` / count 0 if the database is available, then a generic `500` |

A run is finalized when the database is available; if the database cannot record even the
failure outcome, the request still returns a generic 500 and the unfinished run requires recovery.

Runs are **synchronous**: the request waits for SerpApi, with at most `MAX_REVIEWS_PER_RUN` raw reviews returned (default 50) and a 15-second timeout per page (Engineering Standards §13). Underfilled pages can require more than four searches; each uncached page consumes quota.

**Sprint 1 baseline and S3-009 refresh:**

- Normalized reviews are saved under their owned target in a short transaction with the run's success update (S1-022). The network call runs before the transaction.
- S3-009: Re-ingestion merges each fetched batch under the existing target. Stable source IDs update the newest matching row, new identities insert, and previously saved reviews absent from a partial or capped batch remain. The owned target row is locked during the short save transaction to serialize concurrent saves; fetching remains outside the lock. Existing historical duplicate rows are left for S3-011.
- `reviewCount` still means **newly inserted rows in this attempt**; updates do not increase it. The saved-review summary reports the accumulated active dataset independently of the latest run.
- `editedCount` counts distinct, reliably matched reviews whose normalized text or rating changed in this successful attempt; unchanged optionals or repeated source IDs do not increase it. The saved row retains an edit marker and last observed edit time. Older runs have an unavailable edit count, not an invented zero; an absent or unidentifiable review cannot be called an edit.
- Q&A history retains its original answer and cited excerpt. New answers also save the numeric rating of each referenced review at ask time, so a later edit cannot change the stars shown with that answer. Older answers have an unavailable original rating rather than showing today's rating as historical. Full linked review text and other optional details still come from the current row; edits after an answer flag it as potentially different. Original ratings for pre-migration answers and full historical review details cannot be reconstructed.
- Identity priority is a stable source review ID, then a verified individual Google Maps `/maps/reviews/data=...!1s...` link, then a fallback of reviewer name, published date, normalized text and rating. SerpApi documents `reviews[].link` as a link to that review; generic place or contributor links are not identity. The URL and fallback remain weaker aliases when a source ID is present, allowing a unique earlier no-ID row to be promoted in place when its ID appears. A later observation that temporarily omits the ID retains the already stored ID when one unique weaker alias matches. Ambiguous weaker aliases are never chosen, and conflicting stable IDs remain separate even if their content or URL is identical. Identical anonymous reviews still cannot be distinguished and may be combined; edited text/rating without a stable link or ID may become a new row.

## No substitute data

The app always calls SerpApi. It never falls back to sample, cached, or hard-coded reviews when ingestion fails. A failure is reported as a failure. The JSON files in `apps/api/test/fixtures/serpapi/` are used only by tests.

## Secrets

`SERPAPI_API_KEY` is server-side only. SerpApi takes the key as a query parameter, so the request URL is never logged, thrown, or returned. Logs carry only the page number, HTTP status, and outcome code. A unit test checks this.

## Re-recording fixtures

To capture a real SerpApi response (this uses one search from your key):

```bash
cd apps/api
npm run record:fixture -- "https://www.google.com/maps/place/..." my-place-page-1.json
```

The script prints the place, the review count, and whether there is a next page. It saves the response with every key-bearing URL replaced by `[scrubbed]`, and refuses to save if the key still appears anywhere. Before committing, check the file yourself for `api_key`.
