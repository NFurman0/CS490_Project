import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { apiErrorResponseSchema } from '@reviewlens/shared';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANALYSIS_EXPORT_PATH,
  createExportsRouter,
} from '../../src/modules/exports/exports.routes.js';
import { createExportsService } from '../../src/modules/exports/exports.service.js';
import { createIngestionRunsRepository } from '../../src/modules/ingestion/ingestion-runs.repository.js';
import { createQaHistoryRepository } from '../../src/modules/qa/qa-history.repository.js';
import { createReviewsRepository } from '../../src/modules/reviews/reviews.repository.js';
import { createTargetsRepository } from '../../src/modules/targets/targets.repository.js';
import { createUsersRepository } from '../../src/modules/users/users.repository.js';
import { createTestApp } from '../helpers/test-app.js';
import { hasTestDatabase, resetDatabase, testPrisma } from '../helpers/test-database.js';

const users = createUsersRepository(testPrisma);
const targets = createTargetsRepository(testPrisma);
const reviews = createReviewsRepository(testPrisma);
const runs = createIngestionRunsRepository(testPrisma);
const history = createQaHistoryRepository(testPrisma);
const exportUrl = (targetId: string) => `/api/analysis-targets/${targetId}/export`;
const EXPORTED_AT = '2026-12-06T15:30:00.000Z';

function appFor(clerkUserId: string | null) {
  const service = createExportsService({ targets, reviews, runs, history });
  return createTestApp({
    as: clerkUserId,
    users,
    extraRouters: [{ path: ANALYSIS_EXPORT_PATH, router: createExportsRouter(service) }],
  });
}

async function createTarget(clerkUserId: string, name: string) {
  const owner = await users.findOrCreate(clerkUserId);
  return targets.create(owner.id, {
    name,
    platform: 'GOOGLE_MAPS',
    sourceUrl: 'https://maps.google.com/?cid=123456',
  });
}

/** One review, a finished run and a grounded Q&A that cites the review. */
async function seedAnalysis(targetId: string, prefix: string) {
  const review = await testPrisma.review.create({
    data: {
      targetId,
      sourceReviewId: `${prefix}-1`,
      text: `${prefix} espresso was excellent`,
      rating: 5,
      reviewerName: `${prefix} reviewer`,
      publishedAt: '2026-01-15',
      reviewUrl: `https://www.google.com/maps/reviews/${prefix}-1`,
      metadata: { private: 'not for export' },
    },
  });
  const run = await runs.start(targetId);
  await runs.finish(run.id, {
    status: 'SUCCEEDED',
    errorCode: null,
    reviewCount: 1,
    skippedCount: 0,
  });
  const citation = {
    reviewId: review.id,
    excerpt: `${prefix} espresso was excellent`,
    excerptTruncated: false,
    quoteVerified: true,
    rating: 5,
    reviewerName: review.reviewerName,
    publishedAt: review.publishedAt,
    reviewUrl: review.reviewUrl,
  };
  await history.create({
    targetId,
    askOrder: await history.reserveAskOrder(),
    question: `${prefix} question: how is the coffee?`,
    answer: `${prefix} answer: reviewers love the espresso.`,
    outcome: 'grounded_answer',
    reviewCount: 1,
    reviewsUsed: 1,
    contextTruncated: false,
    createdAt: new Date('2026-12-05T16:00:00Z'),
    evidence: [citation],
    relevantReviews: [{ ...citation, text: review.text, cited: true }],
  });
}

describe.skipIf(!hasTestDatabase)('analysis Markdown export (PostgreSQL)', () => {
  beforeEach(resetDatabase);
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it("downloads the owner's analysis, Q&A and evidence as a named Markdown attachment", async () => {
    const target = await createTarget('clerk_a', 'Blue Bottle Mint Plaza');
    await seedAnalysis(target.id, 'mine');
    // Only Date is faked: Prisma and supertest still need real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(EXPORTED_AT));

    const response = await request(appFor('clerk_a')).get(exportUrl(target.id)).expect(200);

    expect(response.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(response.headers['content-disposition']).toBe(
      'attachment; filename=blue-bottle-mint-plaza-analysis-2026-12-06.md',
    );
    expect(response.headers['cache-control']).toBe('no-store');
    const markdown = response.text;
    expect(markdown).toMatch(/^# Blue Bottle Mint Plaza\n/);
    expect(markdown).toContain('- **Exported:** 2026-12-06 15:30 UTC');
    expect(markdown).toContain('- **Reviews:** 1 ');
    expect(markdown).toContain('- **Latest ingestion:** Succeeded on ');
    expect(markdown).toContain('### 1. mine question: how is the coffee?');
    expect(markdown).toContain('mine answer: reviewers love the espresso.');
    expect(markdown).toContain('> mine espresso was excellent');
    expect(markdown).toContain('[View review](<https://www.google.com/maps/reviews/mine-1>)');
    expect(markdown).not.toContain('not for export');
    expect(markdown).not.toContain(target.id);
    expect(markdown).not.toContain(target.ownerId);
  });

  it('exports an analysis that has no reviews, runs or questions yet', async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    const response = await request(appFor('clerk_a')).get(exportUrl(target.id)).expect(200);
    expect(response.text).toContain('- **Latest ingestion:** No ingestion has been run yet.');
    expect(response.text).toContain('_No questions have been asked about this analysis yet._');
  });

  it("includes only the requested analysis's Q&A when the owner has several", async () => {
    const first = await createTarget('clerk_a', 'Cafe A');
    const second = await createTarget('clerk_a', 'Cafe B');
    await seedAnalysis(first.id, 'first');
    await seedAnalysis(second.id, 'second');

    const response = await request(appFor('clerk_a')).get(exportUrl(first.id)).expect(200);

    expect(response.text).toContain('first question');
    expect(response.text).not.toContain('second');
  });

  it("returns the same 404 for another user's, a missing and a malformed target ID", async () => {
    const foreign = await createTarget('clerk_b', 'Cafe B');
    await seedAnalysis(foreign.id, 'secret');
    await createTarget('clerk_a', 'Cafe A');
    const app = appFor('clerk_a');

    for (const id of [foreign.id, randomUUID(), 'not-a-uuid']) {
      const response = await request(app).get(exportUrl(id)).expect(404);
      expect(apiErrorResponseSchema.parse(response.body).error).toMatchObject({
        code: 'NOT_FOUND',
        message: 'Analysis target not found.',
      });
      expect(response.headers['content-disposition']).toBeUndefined();
      expect(response.text).not.toContain('secret');
    }
  });

  it('rejects anonymous requests', async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    await seedAnalysis(target.id, 'mine');
    const response = await request(appFor(null)).get(exportUrl(target.id)).expect(401);
    expect(response.text).not.toContain('mine question');
  });

  it("reads Q&A history only for the target's owner, even without the service check", async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    await seedAnalysis(target.id, 'mine');
    const otherUser = await users.findOrCreate('clerk_b');

    expect(await history.findByTarget(target.ownerId, target.id)).toHaveLength(1);
    expect(await history.findByTarget(otherUser.id, target.id)).toEqual([]);
  });
});
