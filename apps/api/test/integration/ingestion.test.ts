import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../src/lib/logger.js';
import type {
  FetchReviewsResult,
  ReviewSource,
} from '../../src/modules/ingestion/review-source.js';
import { createIngestionRunsRepository } from '../../src/modules/ingestion/ingestion-runs.repository.js';
import {
  createIngestionRouter,
  INGESTION_RUNS_PATH,
} from '../../src/modules/ingestion/ingestion.routes.js';
import { createIngestionService } from '../../src/modules/ingestion/ingestion.service.js';
import { createReviewsRepository } from '../../src/modules/reviews/reviews.repository.js';
import { createTargetsRepository } from '../../src/modules/targets/targets.repository.js';
import { createTargetsRouter } from '../../src/modules/targets/targets.routes.js';
import { createTargetsService } from '../../src/modules/targets/targets.service.js';
import { summarizeReviews } from '../../src/modules/reviews/review-summary.js';
import { createUsersRepository } from '../../src/modules/users/users.repository.js';
import { createTestApp } from '../helpers/test-app.js';
import { hasTestDatabase, resetDatabase, testPrisma } from '../helpers/test-database.js';

const users = createUsersRepository(testPrisma);
const targets = createTargetsRepository(testPrisma);
const SOURCE_URL = 'https://maps.google.com/?cid=123456';

const succeeded: FetchReviewsResult = {
  ok: true,
  place: { title: "Joe's Pizza", address: null, totalReviews: 2 },
  reviews: [1, 2].map((n) => ({
    sourceReviewId: `r${n}`,
    text: `Review ${n}`,
    rating: 4,
    reviewerName: null,
    publishedAt: null,
    reviewUrl: null,
    metadata: {},
  })),
};

/** The app as one Clerk user sees it, with a fake review source (never SerpApi). */
function appFor(clerkUserId: string | null, result: FetchReviewsResult = succeeded) {
  const fetchReviews = vi.fn<ReviewSource['fetchReviews']>(async () => result);
  const service = createIngestionService({
    targets,
    runs: createIngestionRunsRepository(testPrisma),
    // Unlike the unit-test fake, this writes real rows to the isolated test DB.
    reviews: createReviewsRepository(testPrisma),
    reviewSource: { fetchReviews },
    maxReviewsPerRun: 50,
    logger: createLogger('silent'),
  });
  const app = createTestApp({
    as: clerkUserId,
    users,
    extraRouters: [
      { path: INGESTION_RUNS_PATH, router: createIngestionRouter(service) },
      {
        path: '/analysis-targets',
        router: createTargetsRouter(
          createTargetsService({ repository: targets, validateSourceUrl: async () => true }),
        ),
      },
    ],
  });
  return { app, fetchReviews };
}

const runsUrl = (targetId: string) => `/api/analysis-targets/${targetId}/ingestion-runs`;

async function targetOwnedBy(clerkUserId: string) {
  const owner = await users.findOrCreate(clerkUserId);
  return targets.create(owner.id, {
    name: "Joe's Pizza",
    platform: 'GOOGLE_MAPS',
    sourceUrl: SOURCE_URL,
  });
}

describe.skipIf(!hasTestDatabase)('analysis target ingestion run routes', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('rejects a signed-out request with 401, no run, and no source call', async () => {
    const target = await targetOwnedBy('clerk_a');
    const { app, fetchReviews } = appFor(null);

    const res = await request(app).post(runsUrl(target.id)).expect(401);

    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    expect(await testPrisma.ingestionRun.count()).toBe(0);
    expect(fetchReviews).not.toHaveBeenCalled();
  });

  it('copies a snapshot and isolates renaming, re-ingestion, and deletion from the original', async () => {
    const source = await targetOwnedBy('clerk_a');
    const { app, fetchReviews } = appFor('clerk_a');
    await request(app).post(runsUrl(source.id)).expect(201);
    const runs = createIngestionRunsRepository(testPrisma);
    const previous = await runs.findLatest(source.id);
    await runs.start(source.id);
    const reviews = createReviewsRepository(testPrisma);
    const original = await reviews.findByTarget(source.ownerId, source.id);
    const copied = await request(app)
      .post(`/api/analysis-targets/${source.id}/copies`)
      .send({ name: '  Lunch comparison  ' })
      .expect(201);
    const copyId = copied.body.data.id;
    expect(copyId).not.toBe(source.id);
    expect(copied.body.data).toMatchObject({
      name: 'Lunch comparison',
      sourceUrl: source.sourceUrl,
    });
    const rows = await reviews.findByTarget(source.ownerId, copyId);
    expect(rows).toHaveLength(original.length);
    for (const [i, row] of original.entries()) {
      expect(rows[i]).toEqual({ ...row, id: expect.any(String), targetId: copyId });
      expect(rows[i]?.id).not.toBe(row.id);
    }
    expect(summarizeReviews(rows)).toEqual(summarizeReviews(original));
    expect(await runs.findLatest(copyId)).toMatchObject({
      ...previous,
      id: expect.any(String),
      targetId: copyId,
    });
    expect(fetchReviews).toHaveBeenCalledTimes(1);
    const copyPath = `/api/analysis-targets/${copyId}`;
    await request(app).patch(copyPath).send({ name: 'Changed copy' }).expect(200);
    await request(app).post(runsUrl(copyId)).expect(201);
    // The copied target has its own dataset; replaying the same source IDs updates
    // its copied rows rather than appending duplicate physical records.
    expect(await reviews.findByTarget(source.ownerId, copyId)).toHaveLength(rows.length);
    expect(await reviews.findByTarget(source.ownerId, source.id)).toEqual(original);
    await request(app).delete(copyPath).expect(204);
    expect(await targets.findById(source.ownerId, source.id)).toEqual(source);
    expect(await reviews.findByTarget(source.ownerId, source.id)).toEqual(original);
  });

  it('copies an empty analysis and rejects unowned sources and unusable copy names', async () => {
    const source = await targetOwnedBy('clerk_a');
    const url = `/api/analysis-targets/${source.id}/copies`;
    const { app } = appFor('clerk_a');
    await request(appFor(null).app).post(url).send({ name: 'Copy' }).expect(401);
    await request(appFor('clerk_b').app).post(url).send({ name: 'Copy' }).expect(404);
    await request(app).post(url).send({ name: ' ' }).expect(400);
    expect(await testPrisma.analysisTarget.count()).toBe(1);
    const copy = await request(app).post(url).send({ name: 'Empty copy' }).expect(201);
    expect(
      await createIngestionRunsRepository(testPrisma).findLatest(copy.body.data.id),
    ).toBeNull();
    expect(await testPrisma.review.count()).toBe(0);
  });

  it("starts a run for the owner's target and records the outcome", async () => {
    const target = await targetOwnedBy('clerk_a');
    const { app, fetchReviews } = appFor('clerk_a');

    const res = await request(app).post(runsUrl(target.id)).expect(201);

    expect(fetchReviews).toHaveBeenCalledWith({ sourceUrl: SOURCE_URL, maxReviews: 50 });
    expect(res.body.data).toMatchObject({
      targetId: target.id,
      status: 'succeeded',
      errorCode: null,
      reviewCount: 2,
      skippedCount: 0,
      startedAt: expect.any(String),
      completedAt: expect.any(String),
    });
    const saved = await testPrisma.ingestionRun.findUniqueOrThrow({
      where: { id: res.body.data.id },
    });
    expect(saved).toMatchObject({
      targetId: target.id,
      status: 'SUCCEEDED',
      reviewCount: 2,
      skippedCount: 0,
    });
  });

  it('counts only normalized reviews in the recorded run', async () => {
    // The count must match rows that made it through normalization and insertion.
    const target = await targetOwnedBy('clerk_a');
    if (!succeeded.ok) throw new Error('expected fixture reviews');
    const { app } = appFor('clerk_a', {
      ...succeeded,
      reviews: [succeeded.reviews[0]!, { ...succeeded.reviews[1]!, text: null }],
    });

    const res = await request(app).post(runsUrl(target.id)).expect(201);

    expect(res.body.data).toMatchObject({
      status: 'succeeded',
      errorCode: null,
      reviewCount: 1,
      skippedCount: 1,
    });
    const saved = await testPrisma.ingestionRun.findUniqueOrThrow({
      where: { id: res.body.data.id },
    });
    expect(saved).toMatchObject({ status: 'SUCCEEDED', reviewCount: 1, skippedCount: 1 });
    const latest = await request(app)
      .get(`${runsUrl(target.id)}/latest`)
      .expect(200);
    expect(latest.body.data).toMatchObject({ id: saved.id, reviewCount: 1, skippedCount: 1 });
  });

  it('records SOURCE_NO_REVIEWS when all fetched reviews fail normalization', async () => {
    // A valid request still creates a run (HTTP 201), but the run must fail
    // instead of claiming success merely because the source returned records.
    const target = await targetOwnedBy('clerk_a');
    if (!succeeded.ok) throw new Error('expected fixture reviews');
    const { app } = appFor('clerk_a', {
      ...succeeded,
      reviews: succeeded.reviews.map((review) => ({ ...review, text: null })),
    });

    const res = await request(app).post(runsUrl(target.id)).expect(201);

    expect(res.body.data).toMatchObject({
      status: 'failed',
      errorCode: 'SOURCE_NO_REVIEWS',
      reviewCount: 0,
      skippedCount: 2,
    });
    const saved = await testPrisma.ingestionRun.findUniqueOrThrow({
      where: { id: res.body.data.id },
    });
    expect(saved).toMatchObject({
      status: 'FAILED',
      errorCode: 'SOURCE_NO_REVIEWS',
      reviewCount: 0,
      skippedCount: 2,
    });
  });

  it("returns 404 for another user's target before creating a run or calling the source", async () => {
    const target = await targetOwnedBy('clerk_a');
    const { app, fetchReviews } = appFor('clerk_b');

    const res = await request(app).post(runsUrl(target.id)).expect(404);

    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(JSON.stringify(res.body)).not.toContain(SOURCE_URL);
    expect(JSON.stringify(res.body)).not.toContain("Joe's Pizza");
    expect(await testPrisma.ingestionRun.count()).toBe(0);
    expect(fetchReviews).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown target ID', () => randomUUID()],
    ['a target ID that is not a UUID', () => 'not-a-uuid'],
  ])('returns 404 for %s', async (_label, targetId) => {
    await targetOwnedBy('clerk_a');
    const { app, fetchReviews } = appFor('clerk_a');

    const res = await request(app).post(runsUrl(targetId())).expect(404);

    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(await testPrisma.ingestionRun.count()).toBe(0);
    expect(fetchReviews).not.toHaveBeenCalled();
  });

  it('rejects a body with ownership fields and creates no run', async () => {
    const target = await targetOwnedBy('clerk_a');
    const { app, fetchReviews } = appFor('clerk_a');

    const res = await request(app)
      .post(runsUrl(target.id))
      .send({ ownerId: randomUUID() })
      .expect(400);

    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(await testPrisma.ingestionRun.count()).toBe(0);
    expect(fetchReviews).not.toHaveBeenCalled();
  });

  it('records a provider failure as a failed run, not an HTTP error', async () => {
    const target = await targetOwnedBy('clerk_a');
    const { app } = appFor('clerk_a', { ok: false, errorCode: 'PROVIDER_QUOTA_EXHAUSTED' });

    const res = await request(app).post(runsUrl(target.id)).expect(201);

    expect(res.body.data).toMatchObject({
      status: 'failed',
      errorCode: 'PROVIDER_QUOTA_EXHAUSTED',
      reviewCount: 0,
      skippedCount: 0,
    });
    const saved = await testPrisma.ingestionRun.findUniqueOrThrow({
      where: { id: res.body.data.id },
    });
    expect(saved).toMatchObject({ status: 'FAILED', errorCode: 'PROVIDER_QUOTA_EXHAUSTED' });
  });

  it('returns no current run for an owned target that has not started ingestion', async () => {
    const target = await targetOwnedBy('clerk_a');
    const { app } = appFor('clerk_a');

    const response = await request(app)
      .get(`${runsUrl(target.id)}/latest`)
      .expect(200);

    expect(response.body).toEqual({ data: null });
  });

  it('returns the latest persisted ingestion state for the owner', async () => {
    const target = await targetOwnedBy('clerk_a');
    await testPrisma.ingestionRun.create({
      data: {
        targetId: target.id,
        status: 'SUCCEEDED',
        reviewCount: 2,
        startedAt: new Date('2026-11-01T00:00:00Z'),
        completedAt: new Date('2026-11-01T00:01:00Z'),
      },
    });
    const latest = await testPrisma.ingestionRun.create({
      data: {
        targetId: target.id,
        status: 'FAILED',
        errorCode: 'PROVIDER_QUOTA_EXHAUSTED',
        startedAt: new Date('2026-11-02T00:00:00Z'),
        completedAt: new Date('2026-11-02T00:01:00Z'),
      },
    });

    const response = await request(appFor('clerk_a').app)
      .get(`${runsUrl(target.id)}/latest`)
      .expect(200);

    expect(response.body.data).toMatchObject({
      id: latest.id,
      targetId: target.id,
      status: 'failed',
      errorCode: 'PROVIDER_QUOTA_EXHAUSTED',
      reviewCount: 0,
    });
  });

  it('does not expose an ingestion run to another user or a signed-out visitor', async () => {
    const target = await targetOwnedBy('clerk_a');
    await testPrisma.ingestionRun.create({ data: { targetId: target.id, status: 'RUNNING' } });

    const denied = await request(appFor('clerk_b').app)
      .get(`${runsUrl(target.id)}/latest`)
      .expect(404);
    const missing = await request(appFor('clerk_b').app)
      .get(`${runsUrl(randomUUID())}/latest`)
      .expect(404);
    await request(appFor(null).app)
      .get(`${runsUrl(target.id)}/latest`)
      .expect(401);

    expect(denied.body.error.message).toBe(missing.body.error.message);
    expect(denied.body).not.toHaveProperty('data');
  });

  it('treats a malformed target ID as missing before querying ingestion runs', async () => {
    const response = await request(appFor('clerk_a').app)
      .get(`${runsUrl('not-a-uuid')}/latest`)
      .expect(404);

    expect(response.body.error.code).toBe('NOT_FOUND');
  });
});
