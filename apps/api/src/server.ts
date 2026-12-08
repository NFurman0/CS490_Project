import { existsSync } from 'node:fs';
import { createClerkIdentityProvider } from './adapters/clerk/clerk-identity-provider.js';
import { createGeminiQaModel } from './adapters/gemini/gemini-qa-model.js';
import {
  DEFAULT_SOURCE_RESOLUTION_TIMEOUT_MS,
  resolvePlaceRef,
} from './adapters/serpapi/place-url.js';
import { createSerpApiReviewSource } from './adapters/serpapi/serpapi-review-source.js';
import { createApp } from './app.js';
import { ConfigError, loadEnv, type Env } from './config/env.js';
import { createLogger } from './lib/logger.js';
import { createPrismaClient } from './lib/prisma.js';
import { ANALYSIS_EXPORT_PATH, createExportsRouter } from './modules/exports/exports.routes.js';
import { createExportsService } from './modules/exports/exports.service.js';
import { createIngestionRunsRepository } from './modules/ingestion/ingestion-runs.repository.js';
import {
  createIngestionRouter,
  INGESTION_RUNS_PATH,
} from './modules/ingestion/ingestion.routes.js';
import { createIngestionService } from './modules/ingestion/ingestion.service.js';
import { createQaRouter, QA_PATH } from './modules/qa/qa.routes.js';
import { createQaHistoryRepository } from './modules/qa/qa-history.repository.js';
import { createQaService } from './modules/qa/qa.service.js';
import { createQuickQuestionsRepository } from './modules/quick-questions/quick-questions.repository.js';
import {
  createQuickQuestionsRouter,
  QUICK_QUESTIONS_PATH,
} from './modules/quick-questions/quick-questions.routes.js';
import { createQuickQuestionsService } from './modules/quick-questions/quick-questions.service.js';
import { createReviewsRepository } from './modules/reviews/reviews.repository.js';
import { createReviewsRouter, REVIEWS_PATH } from './modules/reviews/reviews.routes.js';
import { createReviewsService } from './modules/reviews/reviews.service.js';
import { createTargetsRouter } from './modules/targets/targets.routes.js';
import { createTargetsRepository } from './modules/targets/targets.repository.js';
import { createTargetsService } from './modules/targets/targets.service.js';
import { createUsersRepository } from './modules/users/users.repository.js';

if (existsSync('.env')) process.loadEnvFile('.env');

function readConfig(): Env {
  try {
    return loadEnv(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`\n${error.message}\n\n`);
      process.exit(1);
    }
    throw error;
  }
}

const env = readConfig();
const logger = createLogger(env.LOG_LEVEL);
const prisma = createPrismaClient(env.DATABASE_URL);
const identity = createClerkIdentityProvider({
  secretKey: env.CLERK_SECRET_KEY,
  publishableKey: env.CLERK_PUBLISHABLE_KEY,
  authorizedParties: [env.WEB_ORIGIN],
  logger,
});
const users = createUsersRepository(prisma);
const reviewSource = createSerpApiReviewSource({ apiKey: env.SERPAPI_API_KEY, logger });
const targetsRepository = createTargetsRepository(prisma);
// Both the ingestion writer and the owned GET reader use this same DB-backed
// repository; no endpoint accepts a review or owner ID from a request body.
const reviewsRepository = createReviewsRepository(prisma);
const targetsService = createTargetsService({
  repository: targetsRepository,
  validateSourceUrl: async (sourceUrl) =>
    (await resolvePlaceRef(sourceUrl, {
      fetchFn: fetch,
      timeoutMs: DEFAULT_SOURCE_RESOLUTION_TIMEOUT_MS,
    })) !== null,
});
const ingestionRunsRepository = createIngestionRunsRepository(prisma);
const qaHistoryRepository = createQaHistoryRepository(prisma);
const ingestionService = createIngestionService({
  targets: targetsRepository,
  runs: ingestionRunsRepository,
  reviews: reviewsRepository,
  reviewSource,
  maxReviewsPerRun: env.MAX_REVIEWS_PER_RUN,
  logger,
});
const qaService = createQaService({
  targets: targetsRepository,
  reviews: reviewsRepository,
  history: qaHistoryRepository,
  model: createGeminiQaModel({
    apiKey: env.GEMINI_API_KEY,
    model: env.LLM_MODEL,
    timeoutMs: env.LLM_TIMEOUT_MS,
    thinkingLevel: env.LLM_THINKING_LEVEL,
    logger,
  }),
  logger,
  contextTokenBudget: env.QA_CONTEXT_TOKEN_BUDGET,
});
const app = createApp({
  logger,
  webOrigin: env.WEB_ORIGIN,
  identity,
  users,
  extraRouters: [
    { path: '/analysis-targets', router: createTargetsRouter(targetsService) },
    { path: INGESTION_RUNS_PATH, router: createIngestionRouter(ingestionService) },
    // createApp mounts extraRouters after authentication on /api; the GET
    // service also checks that the session's user owns the selected target.
    {
      path: REVIEWS_PATH,
      router: createReviewsRouter(createReviewsService(targetsRepository, reviewsRepository)),
    },
    { path: QA_PATH, router: createQaRouter(qaService) },
    {
      path: ANALYSIS_EXPORT_PATH,
      router: createExportsRouter(
        createExportsService({
          targets: targetsRepository,
          reviews: reviewsRepository,
          runs: ingestionRunsRepository,
          history: qaHistoryRepository,
        }),
      ),
    },
    {
      path: QUICK_QUESTIONS_PATH,
      router: createQuickQuestionsRouter(
        createQuickQuestionsService(createQuickQuestionsRepository(prisma)),
      ),
    },
  ],
});

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, 'ReviewLens API listening');
});

// Close the HTTP server and database connections cleanly on Ctrl+C or a restart.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => {
      void prisma.$disconnect().finally(() => process.exit(0));
    });
  });
}
