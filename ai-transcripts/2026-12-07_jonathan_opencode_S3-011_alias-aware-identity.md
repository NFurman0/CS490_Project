# S3-011 - OpenCode transcript

**Date:** 2026-12-07  
**Member:** Jonathan  
**Tool:** OpenCode  
**Story:** S3-011 - Prevent Duplicate Reviews During Re-Ingestion (#105)

This transcript contains the complete user-visible conversation and tool-supported work record for this S3-011 session. Hidden model reasoning is not part of the user-visible transcript. No live provider calls were made, and no environment-file contents, credentials, session tokens, key-bearing URLs, or real review data were supplied.

## Conversation

### Jonathan

Review the General Workflow.txt file to understand how we are working on resolving our issues and then review S3-011 Worker Agent Handoff.txt to understand the issue we are currently resolving.

Treat the handoff's "actual remaining gap" as a planning hypothesis, not a required conclusion. First independently verify all existing S3-009 duplicate-prevention behavior, tests, schema constraints, write paths, concurrency handling, Save As behavior, and Q&A references. Report what is already satisfied and what remains missing before proposing changes. Do not add a migration or identity column merely because the handoff mentions those options; implement only the smallest gap supported by current evidence, and ask me before any schema or legacy-data decision.

### OpenCode

I'll independently audit the live issue, current Git/PR state, documentation, schema, all production review write/read paths, and relevant tests. I'll report established coverage versus evidence-backed gaps before recommending anything, and I will not edit files or make schema/data decisions.

### OpenCode

The live issue is unchanged and contains only the outcome, technical guidance, and rules quoted in the handoff. The checkout is clean on `jonathan/S3-011`; S3-009 is merged, S3-010 remains open, and the S3-011 branch currently combines both histories, so I'm separating S3-009 behavior from S3-010-dependent behavior during the audit.

### OpenCode

The handoff's schema framing is not yet established as the actual gap. Current production ingestion already has one canonical in-memory identity function, target-row locking, same-row updates, and honest insert counts; the schema lacks a duplicate identity constraint, but I am now checking whether any reachable production path can violate the invariant and whether Save As or Q&A makes a narrower application fix necessary.

### OpenCode

The production write-path audit found only two Review writers: ingestion merge and Save As. Ingestion cannot create a repeated identity through the normal API because the owned target lock serializes saves; Save As copies a snapshot with fresh row IDs and is tested for subsequent stable-ID replay, but it intentionally copies every physical legacy row rather than the active deduplicated dataset. Q&A references are preserved on ingestion edits because the existing Review row ID is updated, and a database-backed Q&A test verifies that behavior and its saved citation/rating history.

### OpenCode

Targeted verification exposed one pre-existing flaky assertion, not a duplicate-prevention failure: the partial-refresh test assumes two rows retain provider insertion order, but repository reads explicitly break equal-timestamp ties by random UUID. All duplicate identity, concurrency, Save As, and Q&A-reference cases in the selected suites passed; I'm rerunning the isolated case to confirm the ordering diagnosis, then I'll stop the test database.

### OpenCode

**Independent Conclusion**

S3-009 already satisfies most of S3-011 without a migration or identity column. The handoff's proposed "durable database enforcement" is defense-in-depth, not the smallest demonstrated acceptance gap.

The concrete remaining application gap is **identity transitions between refreshes**:

- A review first arrives without `sourceReviewId`, so it is stored using its review URL or fallback fingerprint.
- The same review later arrives with a stable `sourceReviewId`.
- Because the primary identity changes from `url:`/`fallback:` to `source:`, the current merge inserts a second physical row.

The reverse transition, where a provider temporarily omits an existing ID, can also insert a duplicate. No existing test covers these transitions.

**Already Satisfied**

- Stable IDs are normalized and preferred: `review-normalizer.ts:43-49`, `active-review-dataset.ts:4-28`.
- Individual Google review URLs are accepted while contributor/place URLs are rejected as identity: `active-review-dataset.ts:9-23`.
- Deterministic no-ID fallback uses reviewer, date, rating, and normalized text: `active-review-dataset.ts:25-27`.
- Repeated identities within one batch use the last occurrence: `reviews.repository.ts:49-54`.
- Repeated identities across refreshes update the existing physical row: `reviews.repository.ts:64-81`.
- Updates preserve the Review ID and therefore existing Q&A foreign references: `reviews.repository.ts:69-77`.
- Target-scoped locking serializes simultaneous refresh saves: `reviews.repository.ts:34-47`.
- Run finalization and Review changes share one transaction, with rollback on failure: `reviews.repository.ts:34-105`.
- `reviewCount` reports new physical inserts, not updates: `reviews.repository.ts:52-53`, `reviews.repository.ts:93`.
- Same source IDs remain independent across targets.
- Summary, browser, current Q&A context, and export all use the shared active-row selector.
- The identity priority, ambiguity, target scope, and no-ID limitations are documented in `docs/ingestion-approach.md:104-111`.
- The raw Review endpoint intentionally returns physical rows; active user-facing dataset surfaces collapse recognized legacy duplicates.

**Existing Test Coverage**

The PostgreSQL suite already covers:

- Stable-ID replay over three runs.
- Repeated IDs within one provider batch.
- No-ID replay with normalized text.
- Individual-review URL matching and edits.
- Contributor URLs not being treated as identities.
- Identical no-ID records collapsing deterministically.
- Distinct reviewers remaining separate.
- Cross-target separation.
- Concurrent refreshes producing one physical row.
- Legacy stable-ID duplicates using the newest row without cleanup.
- Same-row stable-ID edits.
- Save As followed by stable-ID replay.
- Q&A references and saved historical citation/rating behavior after an in-place edit.
- Transaction rollback, provider failure, ownership, and cross-user isolation.

This substantially overlaps the handoff's proposed 10-test list. The live issue does not require ten new tests; project standards require meaningful story coverage.

**Remaining Gaps**

1. **Identity-strength transition**

   `reviewIdentity()` returns only the strongest current identity. It does not expose weaker aliases for matching, so these pairs do not match:

   ```text
   fallback:x -> source:123
   url:x      -> source:123
   source:123 -> url:x or fallback:x
   ```

2. **Save As propagates legacy physical duplicates**

   `targets.repository.ts:48-59` copies every Review row rather than the active dataset. It does not copy Q&A history, so the new target has no Q&A references to those copied rows. This is legacy-data propagation, but it is not evidence that ordinary re-ingestion currently creates duplicates.

3. **No database uniqueness constraint**

   The only Review uniqueness is `(id, targetId)` at `schema.prisma:119`. Direct database writes or future uncoordinated production writers could bypass the merge. There is presently no such reachable production ingestion writer.

4. **One flaky pre-existing assertion**

   Targeted verification initially passed 64 of 65 selected tests. The failure assumed provider insertion order for rows sharing a timestamp, while reads deliberately break ties by random UUID. The isolated rerun passed, confirming order sensitivity rather than a persistence defect.

**Recommended Smallest Change**

Implement prospective alias-aware matching without changing the schema or existing data:

1. Keep stable source ID as the preferred primary identity.
2. Expose verified URL and fallback identities as matching aliases.
3. Match by exact source ID first.
4. If no source match exists, permit a unique verified-URL or fallback match.
5. Refuse ambiguous weaker matches, especially where distinct stable IDs share identical content.
6. Update the matched row in place and promote its stored `sourceReviewId`, preserving its ID and Q&A references.
7. Apply the same rules within one incoming batch.
8. Add focused PostgreSQL tests for source-ID appearance, temporary disappearance, URL-to-ID promotion, batch transitions, ambiguity, and Q&A-reference preservation.
9. Clarify identity promotion and ambiguity in `docs/ingestion-approach.md`.

This needs no migration, identity column, cleanup, dependency, or legacy-row rewrite.

I did not inspect or modify development data, and the working tree remains clean. The isolated test database was stopped.

Before implementation, please confirm whether you approve this application-only identity-transition fix. Any schema constraint, legacy cleanup, or change to Save As legacy-row behavior remains a separate decision requiring your approval.

### Jonathan

I approve the proposed application-only, alias-aware identity-transition fix as the smallest S3-011 change. Do not add a schema migration, identity column, database constraint, legacy-data cleanup, or Save As behavior change as part of this implementation.

I recently merged the flaky assertion fix into main and pulled current main into jonathan/S3-011. Recheck the branch and confirm that fix is present before editing. Treat that assertion as resolved unless it still fails on the updated branch; do not modify it merely because it failed on the earlier revision.

Implement source-ID-first matching with verified URL and fallback identities as weaker aliases. Only use a weaker alias when it identifies exactly one safe candidate. Refuse ambiguous weaker matches, especially when distinct stable source IDs share the same content. When a unique weaker match later gains a source ID, update that existing row in place and promote its stored sourceReviewId, preserving its Review ID and Q&A references. Apply equivalent transition rules within one incoming batch.

Add at least 10 new meaningful tests covering source-ID appearance, temporary ID disappearance, URL-to-ID promotion, fallback-to-ID promotion, repeated batches, within-batch transitions, ambiguous weaker matches, distinct stable IDs with identical content, physical row count, and Q&A-reference preservation. Document the identity priority, promotion behavior, and ambiguity limitation.

You may run targeted tests and targeted type checks during implementation. Do not run the full final sequence until implementation is complete and you are confident in it. Before final verification, run npx prettier --write [filepath] only on edited files. Then run the required full checks sequentially and report exact results and skipped database-suite counts.

Explain the implementation and each important identity decision in technical terms and plain English. Add concise comments to changed code explaining what it does and why. Do not commit, push, or open a PR without asking me first.

### OpenCode

I'll first verify the updated branch, locate the merged ordering assertion fix, and re-read the current identity code and tests before editing. I'll then implement only alias-aware prospective matching, add the approved coverage and documentation, and preserve the explicit schema, legacy-data, and Save As exclusions.

### OpenCode

The branch is clean at `d0a0f6d`, contains current `origin/main` (`358c079`), and has no S3-011 diff yet. The recently merged ordering fix is present in `current-review-dataset.test.ts` as an order-insensitive assertion; the earlier `reingestion.test.ts` assertion is unchanged, so I will leave it untouched and judge it only by the updated verification run.

The implementation will index each review by source ID, verified review URL, and fallback fingerprint while retaining source ID as primary. Exact primary matches keep the existing newest-row behavior; weaker matching stops unless exactly one candidate exists and rejects conflicting stable IDs. Once a source ID is known, later ID-less observations retain it rather than demoting the persisted identity.

### OpenCode

I'm editing the shared identity helper and ingestion repository now. The repository will plan the batch in memory before writing, allowing transitions within one provider response to converge on one final insert/update while preserving transaction counts and existing row IDs.

### OpenCode

The production change and 11 new PostgreSQL cases are in place, with no schema, migration, Save As, or legacy cleanup changes. The new cases exercise both transition directions, repeated and within-batch transitions, URL/fallback promotion, stable-ID conflicts, ambiguous aliases, exact physical counts, and Q&A foreign-key preservation; I'm moving to targeted compilation and database verification now.

### OpenCode

Targeted type checking passed. The first database run found a real safety bug in the initial matcher: two no-ID reviews with different verified review URLs but identical fallback content were being combined through the weaker fallback. I'm tightening "safe candidate" so two present stronger identities must agree before a weaker alias can match; an omitted stronger identity may still transition through a unique weaker alias.

### OpenCode

The corrected matcher now passes all 41 re-ingestion database tests plus 13 identity/Q&A context unit tests, including the previously failing distinct-URL case and the updated branch's ordering assertion. Targeted API type checking and ESLint also pass. I'm reviewing the final diff for unnecessary complexity or scope drift before formatting and the one full verification sequence.

### OpenCode

All four edited files pass explicit Prettier checking. An API process is currently listening on port 3000 (`PID 90020`); the required root `typecheck`, `test`, and `build` regenerate Prisma and may fail on Windows while that process holds the engine DLL, so I need authorization before stopping it for final verification.

### OpenCode

May I stop the API process tree on port 3000 for the full verification sequence, then restart it with its current launch command and verify `/api/health`?

Options:

- Stop and restart (Recommended): Avoid Prisma DLL locking, then restore the running API.
- Run without stopping: Attempt checks first and handle a lock if it occurs.
- Stop only: Run checks and leave the API stopped.

### Jonathan

Stop and restart (Recommended)

### OpenCode

I'll capture the listener's process ancestry without exposing environment values, stop only that API launch tree, run the required commands in order, then restore the same launch command and verify health.

### OpenCode

Final lint passed. Repository-wide `format:check` reported the known Windows line-ending issue in 177 untouched files; none of the four edited files were listed, and their explicit Prettier check passed. I'm continuing the required sequence without modifying unrelated files.

### OpenCode

The full test run passed 742 tests with zero skipped, including all PostgreSQL integration suites and all 41 re-ingestion cases. Build passed with only the existing Vite chunk-size advisory, and the isolated test database is stopped; I'm restoring the previously running API and then performing final status/diff checks.

### OpenCode

Implemented the application-only S3-011 identity-transition fix. No schema, migration, database constraint, legacy cleanup, identity column, or Save As behavior changed.

**Implementation**

- Added ordered identity aliases in `active-review-dataset.ts:35`:
  - Stable source ID
  - Verified individual-review URL
  - Deterministic fallback fingerprint
- Added safe candidate selection in `reviews.repository.ts:15`.
- Exact source IDs remain authoritative.
- Weaker aliases match only one safe candidate.
- Conflicting known source IDs or review URLs prevent weaker matching.
- Temporary missing IDs retain the previously stored source ID.
- Source-ID promotion updates the existing Review row, preserving its ID and Q&A references.
- Incoming batches are planned before database writes, so transitions within one batch produce one final insert or update.
- Existing target locking, transaction rollback, edit counts, and inserted counts remain intact.
- Documented priority, promotion, temporary omission, and ambiguity behavior in `docs/ingestion-approach.md:111`.

Plain English: if a review initially arrives without an ID and receives one later, ReviewLens now upgrades the existing row instead of adding another. If the evidence could refer to multiple reviews, ReviewLens keeps them separate rather than guessing.

**New Tests**

Added 11 PostgreSQL cases in `reingestion.test.ts`:

1. Fallback-to-source-ID promotion.
2. URL-to-source-ID promotion with an edit.
3. Temporary ID omission matched by review URL.
4. Temporary ID omission matched by unique fallback.
5. Repeated batches alternating between present and missing IDs.
6. Fallback-to-ID transition within one batch.
7. ID-to-missing-ID transition within one batch without demotion.
8. Ambiguous fallback shared by distinct stable IDs.
9. Distinct stable IDs with identical URL and content.
10. Ambiguous review URL shared by stable rows.
11. Q&A foreign-reference preservation after promotion.

The updated branch's ordering assertion passed and was not modified.

**Verification**

- `npm run lint`: passed.
- `npm run format:check`: reported the known Windows line-ending issue in 177 untouched files.
- Explicit Prettier check for all four edited files: passed.
- `npm run typecheck`: passed for shared, API, and web.
- `npm run db:test:up`: passed; connected to `reviewlens_test`, all 8 migrations applied.
- `npm test`: 742 passed, 0 failed, 0 skipped across 61 files.
- Shared: 48 passed.
- API: 501 passed, including all PostgreSQL suites and 41 re-ingestion tests.
- Web: 193 passed.
- `npm run build`: passed; existing Vite chunk-size advisory remains.
- `npm run db:test:down`: passed.
- API restarted successfully; `/api/health` returned HTTP 200.

Changed files:

- `apps/api/src/modules/reviews/active-review-dataset.ts`
- `apps/api/src/modules/reviews/reviews.repository.ts`
- `apps/api/test/integration/reingestion.test.ts`
- `docs/ingestion-approach.md`

No commit, push, or PR was created.

### Jonathan

Add the ai transcript with the proper naming format for this session

### OpenCode

I'll add a Markdown transcript under `ai-transcripts/` using the documented date/member/tool/story naming convention. It will include the complete user-visible conversation and tool-supported implementation/verification record from this S3-011 session, excluding hidden reasoning and secrets.

## Tool-Supported Work Record

1. Read `Context/general Workflow.txt` and `Context/S3-011 Worker Agent Hand Off.txt`.
2. Queried live issue #105 and PRs #137 and #138 with GitHub CLI.
3. Verified the initial clean `jonathan/S3-011` checkout at `c5f557a`, then later rechecked the updated clean branch at `d0a0f6d` with current `origin/main` (`358c079`) included.
4. Read `README.md`, engineering standards, security guardrails, ingestion documentation, AI-assisted-development policy, demo documentation, and the S3-009/S3-010 transcripts.
5. Traced the Prisma Review and Q&A schema, migrations, identity selector, ingestion merge, all production Review writers, active reads, Save As, concurrency locking, and Q&A reference handling.
6. Confirmed the only production Review writers were ingestion merge and Save As. No schema or development-data change was made.
7. Audited existing tests for stable IDs, no-ID fallback, individual-review URLs, contributor URLs, legacy duplicates, target separation, concurrent saves, Save As, rollback, authorization, active reads, and Q&A history.
8. Started the isolated test database and confirmed it connected to `reviewlens_test` before database resets. The initial selected run passed 64 of 65 tests; one ordering-sensitive assertion passed on isolated rerun. The test database was then stopped.
9. Identified the smallest uncovered behavior as identity-strength transitions between fallback/URL and source ID.
10. After approval, verified the branch update and recent order-insensitive assertion fix before editing. The earlier ordering assertion was not changed.
11. Added `reviewIdentityAliases()` while preserving `reviewIdentity()` as the strongest current identity used by active reads.
12. Added source-ID-first candidate matching. Weaker URL/fallback aliases require exactly one safe candidate, and two present stronger identities must agree.
13. Added in-memory batch planning so equivalent transitions within one provider batch resolve to one final persistence action.
14. Retained an existing stable source ID when a later provider observation omitted it, preventing identity demotion.
15. Preserved the existing Review row during promotion so composite Q&A references remain valid.
16. Added 11 PostgreSQL integration tests. The first targeted run exposed that different verified URLs could collapse through an identical fallback; the matcher was corrected to reject conflicting stronger identities.
17. Reran targeted verification: 41 re-ingestion tests and 13 identity/Q&A context tests passed. Targeted API type checking and ESLint passed.
18. Updated `docs/ingestion-approach.md` with identity priority, promotion, temporary omission, ambiguity, and conflicting-stable-ID behavior.
19. Ran Prettier only on the four edited implementation/test/documentation files, then explicitly checked those files.
20. With Jonathan's authorization, recorded the API process ancestry, stopped only its npm/API process tree, and ran final verification sequentially.
21. Final `npm run lint` passed.
22. Final `npm run format:check` reported 177 untouched files with the checkout's known Windows line-ending differences. None of the four edited files was listed; their explicit Prettier check passed.
23. Final `npm run typecheck` passed for shared, API, and web workspaces.
24. Final `npm run db:test:up` connected to `reviewlens_test`; all eight existing migrations were applied with no pending migration.
25. Final `npm test` passed 742 tests with zero failed and zero skipped across 61 files: 48 shared, 501 API, and 193 web. All PostgreSQL integration suites ran, including all 41 re-ingestion cases.
26. Final `npm run build` passed for all workspaces. Vite emitted the existing advisory for a minified chunk larger than 500 kB.
27. Final `npm run db:test:down` stopped the isolated test database.
28. Restarted the API with its prior `npm run dev -w apps/api` command and verified `GET /api/health` returned HTTP 200.
29. Final working-tree review showed only the four approved implementation/test/documentation files before this transcript was added. No commit, push, merge, rebase, schema change, legacy cleanup, Save As change, or PR operation occurred.

## Files Produced or Changed

- `apps/api/src/modules/reviews/active-review-dataset.ts`
- `apps/api/src/modules/reviews/reviews.repository.ts`
- `apps/api/test/integration/reingestion.test.ts`
- `docs/ingestion-approach.md`
- `ai-transcripts/2026-12-07_jonathan_opencode_S3-011_alias-aware-identity.md`
