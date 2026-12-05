# S3-003 — Save As

Condensed AI-assisted work summary.

- Checked the issue against main and the open Q&A history work. A copy starts a fresh Q&A session and can ship independently of the history feature.
- Added a named copy action to the workspace. A single PostgreSQL transaction creates an owned target, copies persisted reviews with fresh IDs, and restores the latest settled ingestion outcome. An active provider request stays with the original.
- Exercised the normal save flow and checked that renaming, ingesting into, and deleting the copy leave the original target and reviews intact.

This is the author's requested summary. The repository describes its full-transcript requirement in `docs/AI_assisted_development.md`.
