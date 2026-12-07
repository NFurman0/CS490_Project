import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../src/lib/logger.js';
import { createIngestionRunsRepository } from '../../src/modules/ingestion/ingestion-runs.repository.js';
import {
  createIngestionRouter,
  INGESTION_RUNS_PATH,
} from '../../src/modules/ingestion/ingestion.routes.js';
import { createIngestionService } from '../../src/modules/ingestion/ingestion.service.js';
import type {
  FetchReviewsResult,
  RawReview,
  ReviewSource,
} from '../../src/modules/ingestion/review-source.js';
import { createQaHistoryRepository } from '../../src/modules/qa/qa-history.repository.js';
import { createQaRouter, QA_PATH } from '../../src/modules/qa/qa.routes.js';
import { createQaService } from '../../src/modules/qa/qa.service.js';
import { estimateReviewTokens } from '../../src/modules/qa/qa-context.js';
import { BOM } from '../../src/modules/reviews/review-csv.js';
import { createReviewsRepository } from '../../src/modules/reviews/reviews.repository.js';
import { createReviewsRouter, REVIEWS_PATH } from '../../src/modules/reviews/reviews.routes.js';
import { createReviewsService } from '../../src/modules/reviews/reviews.service.js';
import { createTargetsRepository } from '../../src/modules/targets/targets.repository.js';
import { createUsersRepository } from '../../src/modules/users/users.repository.js';
import { createFakeQaModel } from '../helpers/fake-qa-model.js';
import { createTestApp } from '../helpers/test-app.js';
import { hasTestDatabase, resetDatabase, testPrisma } from '../helpers/test-database.js';

const users = createUsersRepository(testPrisma);
const targets = createTargetsRepository(testPrisma);
const reviews = createReviewsRepository(testPrisma);
const runs = createIngestionRunsRepository(testPrisma);
const history = createQaHistoryRepository(testPrisma);
const sourceUrl = 'https://maps.google.com/?cid=310';

const raw = (
  sourceReviewId: string,
  text: string,
  rating: number,
  publishedAt: string,
): RawReview => ({
  sourceReviewId,
  text,
  rating,
  reviewerName: `Reviewer ${sourceReviewId}`,
  publishedAt,
  reviewUrl: null,
  metadata: {},
});

const batch = (rows: RawReview[], stoppedEarly?: 'PROVIDER_TIMEOUT'): FetchReviewsResult => ({
  ok: true,
  place: { title: null, address: null, totalReviews: null },
  reviews: rows,
  ...(stoppedEarly ? { stoppedEarly } : {}),
});

function appFor(
  as: string | null,
  result: FetchReviewsResult,
  options: { tokenBudget?: number } = {},
) {
  const provider = {
    fetchReviews: vi.fn<ReviewSource['fetchReviews']>(async () => result),
  };
  const model = createFakeQaModel();
  const logger = createLogger('silent');
  const ingestion = createIngestionService({
    targets,
    runs,
    reviews,
    reviewSource: provider,
    maxReviewsPerRun: 50,
    logger,
  });
  const qa = createQaService({
    targets,
    reviews,
    history,
    model: model.model,
    logger,
    contextTokenBudget: options.tokenBudget,
  });
  const app = createTestApp({
    as,
    users,
    extraRouters: [
      { path: INGESTION_RUNS_PATH, router: createIngestionRouter(ingestion) },
      { path: REVIEWS_PATH, router: createReviewsRouter(createReviewsService(targets, reviews)) },
      { path: QA_PATH, router: createQaRouter(qa) },
    ],
  });
  return { app, model, provider };
}

async function createTarget(as = 'clerk_a') {
  const owner = await users.findOrCreate(as);
  const target = await targets.create(owner.id, {
    name: 'Current Dataset Cafe',
    platform: 'GOOGLE_MAPS',
    sourceUrl,
  });
  return { owner, target };
}

const postUrl = (targetId: string) => `/api/analysis-targets/${targetId}/ingestion-runs`;
const reviewsUrl = (targetId: string) => `/api/analysis-targets/${targetId}/reviews`;
const csvRows = (text: string) => text.replace(BOM, '').split('\r\n').slice(1, -1);

/**
 * S3-010 acceptance evidence uses real HTTP handlers and PostgreSQL while the
 * source and model stay deterministic fakes. Each case compares user-facing
 * current-data surfaces rather than retesting the merge helper in isolation.
 */
describe.skipIf(!hasTestDatabase)('promoted current review dataset (PostgreSQL)', () => {
  beforeEach(resetDatabase);
  afterAll(async () => testPrisma.$disconnect());

  it('promotes retained, edited and new reviews consistently across every current-data surface', async () => {
    const { target } = await createTarget();
    await request(
      appFor(
        'clerk_a',
        batch([
          raw('retained', 'Still current', 3, '2026-01-01'),
          raw('edited', 'Old wording', 2, '2026-01-02'),
        ]),
      ).app,
    )
      .post(postUrl(target.id))
      .expect(201);
    const before = await testPrisma.review.findMany({ where: { targetId: target.id } });
    const editedId = before.find((row) => row.sourceReviewId === 'edited')!.id;

    const current = appFor(
      'clerk_a',
      batch([
        raw('edited', 'Current wording', 5, '2026-03-02'),
        raw('new', 'Brand new', 4, '2026-03-03'),
      ]),
    );
    const run = await request(current.app).post(postUrl(target.id)).expect(201);
    expect(run.body.data).toMatchObject({ reviewCount: 1, editedCount: 1, status: 'succeeded' });
    const stored = await testPrisma.review.findMany({
      where: { targetId: target.id },
      orderBy: { sourceReviewId: 'asc' },
    });
    expect(stored).toHaveLength(3);
    expect(stored.find((row) => row.sourceReviewId === 'edited')).toMatchObject({
      id: editedId,
      text: 'Current wording',
      rating: 5,
    });

    const summary = await request(current.app)
      .get(`${reviewsUrl(target.id)}/summary`)
      .expect(200);
    expect(summary.body.data).toMatchObject({ reviewCount: 3, averageRating: 4 });
    const firstPage = await request(current.app)
      .get(`${reviewsUrl(target.id)}/dataset?page=1&pageSize=2`)
      .expect(200);
    const secondPage = await request(current.app)
      .get(`${reviewsUrl(target.id)}/dataset?page=2&pageSize=2`)
      .expect(200);
    expect(firstPage.body.data.reviews.map((row: { text: string }) => row.text)).toEqual([
      'Brand new',
      'Current wording',
    ]);
    expect(secondPage.body.data.reviews.map((row: { text: string }) => row.text)).toEqual([
      'Still current',
    ]);
    expect(firstPage.body.data.unfilteredCount).toBe(summary.body.data.reviewCount);
    const filtered = await request(current.app)
      .get(`${reviewsUrl(target.id)}/dataset?minRating=5&startDate=2026-03-01`)
      .expect(200);
    expect(filtered.body.data).toMatchObject({ totalCount: 1, unfilteredCount: 3 });
    expect(filtered.body.data.reviews[0]).toMatchObject({ id: editedId, text: 'Current wording' });

    const answer = await request(current.app)
      .post(`/api/analysis-targets/${target.id}/qa`)
      .send({ question: 'What is current?' })
      .expect(200);
    expect(answer.body.data.reviewCount).toBe(3);
    expect(current.model.lastRequest().availableReviewCount).toBe(3);
    // Rows created in one transaction can share a timestamp, leaving UUIDs to
    // break the tie. Verify the complete context without requiring random order.
    const contextTexts = current.model.lastRequest().reviews.map((row) => row.text);
    expect(contextTexts).toHaveLength(3);
    expect(contextTexts).toEqual(
      expect.arrayContaining(['Still current', 'Current wording', 'Brand new']),
    );
    const exported = await request(current.app)
      .get(`${reviewsUrl(target.id)}/export`)
      .expect(200);
    expect(csvRows(exported.text)).toEqual([
      '4,Brand new,2026-03-03,Reviewer new,new,',
      '5,Current wording,2026-03-02,Reviewer edited,edited,',
      '3,Still current,2026-01-01,Reviewer retained,retained,',
    ]);
    expect(exported.text).not.toContain('Old wording');
  });

  it('keeps an accumulated dataset current when a successful refresh inserts and edits zero rows', async () => {
    const { target } = await createTarget();
    const unchanged = [raw('one', 'One', 4, '2026-02-01'), raw('two', 'Two', 2, '2026-02-02')];
    await request(appFor('clerk_a', batch(unchanged)).app)
      .post(postUrl(target.id))
      .expect(201);
    const current = appFor('clerk_a', batch([unchanged[0]!]));
    const run = await request(current.app).post(postUrl(target.id)).expect(201);
    expect(run.body.data).toMatchObject({ status: 'succeeded', reviewCount: 0, editedCount: 0 });

    const summary = await request(current.app)
      .get(`${reviewsUrl(target.id)}/summary`)
      .expect(200);
    const dataset = await request(current.app)
      .get(`${reviewsUrl(target.id)}/dataset`)
      .expect(200);
    const exported = await request(current.app)
      .get(`${reviewsUrl(target.id)}/export`)
      .expect(200);
    expect(summary.body.data).toMatchObject({ reviewCount: 2, averageRating: 3 });
    expect(dataset.body.data.reviews.map((row: { text: string }) => row.text)).toEqual([
      'Two',
      'One',
    ]);
    expect(csvRows(exported.text)).toHaveLength(2);
  });

  it('retains omitted rows everywhere and reports the stopped-early attempt truthfully', async () => {
    const { target } = await createTarget();
    await request(
      appFor(
        'clerk_a',
        batch([
          raw('old-a', 'Retained A', 1, '2026-01-01'),
          raw('old-b', 'Retained B', 2, '2026-01-02'),
        ]),
      ).app,
    )
      .post(postUrl(target.id))
      .expect(201);
    const current = appFor(
      'clerk_a',
      batch([raw('new', 'Partial new', 5, '2026-02-01')], 'PROVIDER_TIMEOUT'),
    );
    const run = await request(current.app).post(postUrl(target.id)).expect(201);
    expect(run.body.data).toMatchObject({
      status: 'succeeded',
      errorCode: 'PROVIDER_TIMEOUT',
      reviewCount: 1,
    });

    const dataset = await request(current.app)
      .get(`${reviewsUrl(target.id)}/dataset`)
      .expect(200);
    const exported = await request(current.app)
      .get(`${reviewsUrl(target.id)}/export`)
      .expect(200);
    expect(dataset.body.data.unfilteredCount).toBe(3);
    expect(dataset.body.data.reviews.map((row: { text: string }) => row.text)).toEqual([
      'Partial new',
      'Retained B',
      'Retained A',
    ]);
    expect(exported.text).toContain('Retained A');
    expect(exported.text).toContain('Retained B');
  });

  it('leaves every current-data surface available after the latest attempt fails', async () => {
    const { target } = await createTarget();
    await request(
      appFor('clerk_a', batch([raw('saved', 'Persisted success', 5, '2026-01-01')])).app,
    )
      .post(postUrl(target.id))
      .expect(201);
    const current = appFor('clerk_a', { ok: false, errorCode: 'PROVIDER_QUOTA_EXHAUSTED' });
    const failed = await request(current.app).post(postUrl(target.id)).expect(201);
    expect(failed.body.data).toMatchObject({ status: 'failed', reviewCount: 0 });

    const summary = await request(current.app)
      .get(`${reviewsUrl(target.id)}/summary`)
      .expect(200);
    const dataset = await request(current.app)
      .get(`${reviewsUrl(target.id)}/dataset`)
      .expect(200);
    const answer = await request(current.app)
      .post(`/api/analysis-targets/${target.id}/qa`)
      .send({ question: 'What remains?' })
      .expect(200);
    const exported = await request(current.app)
      .get(`${reviewsUrl(target.id)}/export`)
      .expect(200);
    expect(summary.body.data.reviewCount).toBe(1);
    expect(dataset.body.data.reviews[0].text).toBe('Persisted success');
    expect(answer.body.data.reviewCount).toBe(1);
    expect(current.model.lastRequest().reviews[0]!.text).toBe('Persisted success');
    expect(exported.text).toContain('Persisted success');
  });

  it('reports the accumulated count while a restrictive Q&A budget truthfully uses a subset', async () => {
    const { target } = await createTarget();
    const longText = (id: string) => `${id} ${'x'.repeat(300)}`;
    const initial = [
      raw('one', longText('One'), 1, '2026-01-01'),
      raw('two', longText('Two'), 3, '2026-01-02'),
    ];
    await request(appFor('clerk_a', batch(initial)).app)
      .post(postUrl(target.id))
      .expect(201);
    const sampleTokens = estimateReviewTokens({
      id: randomUUID(),
      text: longText('One'),
      rating: 1,
      reviewerName: 'Reviewer one',
      publishedAt: '2026-01-01',
    });
    const current = appFor('clerk_a', batch([raw('three', longText('Three'), 5, '2026-01-03')]), {
      tokenBudget: sampleTokens,
    });
    await request(current.app).post(postUrl(target.id)).expect(201);

    const summary = await request(current.app)
      .get(`${reviewsUrl(target.id)}/summary`)
      .expect(200);
    const answer = await request(current.app)
      .post(`/api/analysis-targets/${target.id}/qa`)
      .send({ question: 'Summarize the current reviews.' })
      .expect(200);
    expect(summary.body.data.reviewCount).toBe(3);
    expect(answer.body.data).toMatchObject({
      reviewCount: 3,
      context: { reviewsUsed: 1, truncated: true },
    });
    expect(current.model.lastRequest()).toMatchObject({ availableReviewCount: 3 });
    expect(current.model.lastRequest().reviews).toHaveLength(1);
  });
});
