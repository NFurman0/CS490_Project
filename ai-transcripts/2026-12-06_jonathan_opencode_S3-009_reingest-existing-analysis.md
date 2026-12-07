# S3-009 — AI-assisted work summary

**Developer:** Jonathan · **Tool:** OpenCode · **Story:** Re-Ingest an Existing Analysis (#103)

This is a condensed account of the requests, decisions, changes, and evidence. It does not contain real review content, reviewer identities, session tokens, API keys, or provider request URLs.

## Requests and resulting changes

| Request / decision | Implementation |
| --- | --- |
| Refresh an owned analysis without creating another target or losing reviews omitted from a partial response. | Reused the existing authenticated ingestion route and stored source URL. Each request records its own run. A short transaction locks the owned target, merges usable reviews, retains absent saved rows, and commits the merge with the run outcome. Provider calls remain outside that transaction. |
| Avoid duplicate rows during repeated refreshes while distinguishing new reviews from edits. | Prefer the target-scoped provider review ID, then a verified individual-review Maps link. Identical provider IDs within one batch use the last usable value. No-ID fallback is documented as ambiguous. Historical physical duplicates are not deleted; comprehensive deduplication remains S3-011. |
| Keep the run count honest. | `reviewCount` counts newly inserted review identities in that attempt, while the saved-review summary describes the accumulated active dataset. Failed or partial requests do not delete earlier reviews. |
| Make an existing dataset's action clearer and keep saved content available during refresh. | Labeled the action **Fetch Latest Reviews**, showed pending and latest-attempt states separately from the saved-review summary, and reloaded the browser after a completed attempt without clearing saved content. |
| Preserve rating/date filters when fetching again. | Kept the S3-016 review browser mounted and invalidated its request after ingestion. Applied filters survive the refresh and the browser requests the updated dataset. |
| Explain why a newly visible provider review did not appear locally. | Read-only, quota-approved diagnostics showed that a normal provider request omitted the review within the configured raw-review cap, while a fresh cache-bypass request with the same stored place reference returned it with usable text and rating. A later ordinary result showed the review after time had passed. This strongly supports a stale provider cache; it does not imply a normalizer, merge, or UI insertion failure for that review. |
| Prefer fresh results for explicit first ingestions and refreshes. | Added SerpApi `no_cache=true` to every requested review page. The review cap was not changed. Each uncached page consumes search quota; the raw-review cap is not a fixed four-search budget. |
| Recognize source review edits and warn about affected older Q&A answers without copying full review text for every question. | On a reliably matched text/rating change, update the same Review row, persist an edit marker and observation time, and increment a separate per-run `editedCount`. Display the pencil/edit label in the current review browser. Mark older Q&A answers **This review has been edited. Answer may differ.** when a referenced review changed after the question or a saved excerpt no longer matches. The warning reloads when ingestion finishes; asking another question is not required. |
| Show the edit label beside the source link and toward the right edge. | Kept edited-review metadata together on one row and positioned the badge toward the right. Narrow layouts can scroll that metadata row instead of placing the badge below the link. |
| Keep the original star rating with new saved answers. | Added one nullable `rating_at_ask` number per referenced review in Q&A history. New answers save the rating they used, even if the live Review row changes later. Answers predating this field cannot recover their original rating and display **Rating at answer time unavailable** instead of presenting today's rating as historical. The saved answer and cited excerpt remain unchanged. No full review-text snapshots were added. |

## Security and data boundaries

- Owner identity comes from verified authentication. Ingestion uses the owned target's stored source; the client cannot supply another owner or replacement source in the run request.
- Other-owner and missing targets receive the same protected-resource response. Review merges and run finalization are transactionally scoped to the owned target.
- SerpApi and Q&A keys remain server-side. Automated tests inject provider/identity fakes; live provider diagnostics were separately authorized and reported only aggregate outcomes.
- The Q&A warning is an observed-change indicator, not a claim to reconstruct all pre-existing historical review fields. Edits to reviews without a reliable identity may be indistinguishable from new reviews.

## Verification evidence

- `npm run lint`, `npm run typecheck`, and `npm run build` passed after the review-edit and rating changes. The latest full `npm test` passed **670 tests with zero skipped**: 48 shared, 458 API, and 164 web; the PostgreSQL re-ingestion suite ran **30 tests** on isolated `reviewlens_test`.
- The final web suite passed **164 tests**, including Q&A edit warnings updated on ingestion completion, preserved answers on read failure, a concurrent new question, target-switch isolation, and original-rating display. Edited-file formatting passed.
- The test database was stopped after verification. The approved local development migrations were applied without a reset, and the local API health endpoint returned HTTP 200.
- Repository-wide formatting on this Windows checkout previously flagged untouched files; edited-file Prettier checks passed. Automated fixtures do not establish live Clerk or SerpApi behavior. The owner separately observed the refreshed review and edit indicators in the local application.

## Retention note

This file is deliberately **condensed** at the developer's request. The earlier unabridged export is preserved in the S3-009 Git history, but this summary is not itself the complete transcript required by `docs/AI_assisted_development.md` §6. The team must resolve that retention difference before treating this file alone as meeting the PR transcript requirement.
