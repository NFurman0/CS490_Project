# ReviewLens hosted demo

- Public app: https://reviewlens-cs490-web.onrender.com/
- API health: https://reviewlens-cs490-api.onrender.com/api/health
- Deployment PR: https://github.com/NFurman0/CS490_Project/pull/130
- Render Blueprint: https://dashboard.render.com/blueprint/exs-dcau1a7lk1mc73bj7pe0
- Deployment configuration: `render.yaml`

## Access

Open the public app and sign up with your own account. The demo uses a dedicated Clerk development instance. Render and Clerk dashboard administration require separate workspace invites from Victor. App users need no provider keys.

## Smoke test

1. Sign in, save an analysis with a public Google Maps place URL, and reopen it from Saved analyses.
2. Start ingestion and check that the saved review count is positive.
3. Ask what reviewers liked and verify citations. Reload and check that the answer persists.
4. Select Export all reviews (CSV). Open the downloaded file and compare its data row count with the saved review count.
5. Once the Markdown export lands, redeploy and check that export on the same URL.

## Deployment and troubleshooting

The Render API runs Prisma migrations before starting. Postgres is private. The free database expires 30 days after creation. The frontend uses the API URL and Clerk publishable key. The API uses Gemini 3.5 Flash Lite, thinking off, and a 60-second timeout. Check Render API logs if the app loads and imports or Q&A fail. For a startup failure, check the migration and health-check logs first.

Store server credentials only in Render. The API uses `DATABASE_URL`, `CLERK_SECRET_KEY`, `SERPAPI_API_KEY`, and `GEMINI_API_KEY`. `WEB_ORIGIN` must match the public frontend origin. Keep credentials and private conversations out of commits and shared docs.
