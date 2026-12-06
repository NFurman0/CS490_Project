import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { apiErrorResponseSchema } from '@reviewlens/shared';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOM } from '../../src/modules/reviews/review-csv.js';
import { createReviewsRepository } from '../../src/modules/reviews/reviews.repository.js';
import { createReviewsRouter, REVIEWS_PATH } from '../../src/modules/reviews/reviews.routes.js';
import { createReviewsService } from '../../src/modules/reviews/reviews.service.js';
import { createTargetsRepository } from '../../src/modules/targets/targets.repository.js';
import { createUsersRepository } from '../../src/modules/users/users.repository.js';
import { createTestApp } from '../helpers/test-app.js';
import { hasTestDatabase, resetDatabase, testPrisma } from '../helpers/test-database.js';

const users = createUsersRepository(testPrisma);
const targets = createTargetsRepository(testPrisma);
const reviews = createReviewsRepository(testPrisma);
const sourceUrl = 'https://maps.google.com/?cid=123456';
const exportUrl = (targetId: string) => `/api/analysis-targets/${targetId}/reviews/export`;
const EXPORTED_AT = '2026-12-06T15:30:00.000Z';
const HEADER = 'rating,review_text,published_at,reviewer_name,source_review_id,review_url';

function appFor(clerkUserId: string | null) {
  return createTestApp({
    as: clerkUserId,
    users,
    extraRouters: [
      { path: REVIEWS_PATH, router: createReviewsRouter(createReviewsService(targets, reviews)) },
    ],
  });
}

async function createTarget(clerkUserId: string, name: string) {
  const owner = await users.findOrCreate(clerkUserId);
  return targets.create(owner.id, { name, platform: 'GOOGLE_MAPS', sourceUrl });
}

async function seedReviews(targetId: string, count: number, prefix: string) {
  for (let i = 1; i <= count; i += 1) {
    await testPrisma.review.create({
      data: {
        targetId,
        sourceReviewId: `${prefix}-${i}`,
        text: `${prefix} review ${i}`,
        rating: (i % 5) + 1,
        reviewerName: `Reviewer ${i}`,
        publishedAt: `2026-01-0${i}`,
        reviewUrl: `https://www.google.com/maps/reviews/${prefix}-${i}`,
        metadata: { private: 'not for export' },
      },
    });
  }
}

/** CSV lines of a response, without the byte-order mark or the final empty line. */
function csvLines(text: string): string[] {
  return text.replace(BOM, '').split('\r\n').slice(0, -1);
}

describe.skipIf(!hasTestDatabase)('review CSV export (PostgreSQL)', () => {
  beforeEach(resetDatabase);
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it("downloads the owner's whole dataset, newest first, as a named CSV attachment", async () => {
    const target = await createTarget('clerk_a', 'Blue Bottle Mint Plaza');
    await seedReviews(target.id, 3, 'a');
    // Only Date is faked: Prisma and supertest still need real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(EXPORTED_AT));

    const response = await request(appFor('clerk_a')).get(exportUrl(target.id)).expect(200);

    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(response.headers['content-disposition']).toBe(
      'attachment; filename=blue-bottle-mint-plaza-reviews-2026-12-06.csv',
    );
    expect(response.headers['cache-control']).toBe('no-store');
    expect(csvLines(response.text)).toEqual([
      HEADER,
      '4,a review 3,2026-01-03,Reviewer 3,a-3,https://www.google.com/maps/reviews/a-3',
      '3,a review 2,2026-01-02,Reviewer 2,a-2,https://www.google.com/maps/reviews/a-2',
      '2,a review 1,2026-01-01,Reviewer 1,a-1,https://www.google.com/maps/reviews/a-1',
    ]);
    expect(response.text).not.toContain('not for export');
  });

  it('exports the latest copy of a re-ingested review once, matching the summary count', async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    // Explicit, increasing save times: rows inserted within one millisecond would
    // otherwise be ordered by their random UUIDs, and this test would flake on fast CI.
    const savedAt = (second: number) => new Date(`2026-12-01T10:00:0${second}.000Z`);
    await testPrisma.review.create({
      data: {
        targetId: target.id,
        sourceReviewId: 'one',
        text: 'Old opinion.',
        rating: 2,
        createdAt: savedAt(1),
      },
    });
    await testPrisma.review.create({
      data: {
        targetId: target.id,
        sourceReviewId: 'two',
        text: 'Fine.',
        rating: 3,
        createdAt: savedAt(2),
      },
    });
    await testPrisma.review.create({
      data: {
        targetId: target.id,
        sourceReviewId: 'one',
        text: 'Updated opinion.',
        rating: 5,
        createdAt: savedAt(3),
      },
    });
    const app = appFor('clerk_a');

    const response = await request(app).get(exportUrl(target.id)).expect(200);
    const summary = await request(app)
      .get(`/api/analysis-targets/${target.id}/reviews/summary`)
      .expect(200);

    const rows = csvLines(response.text).slice(1);
    expect(rows).toEqual(['5,Updated opinion.,,,one,', '3,Fine.,,,two,']);
    expect(rows).toHaveLength(summary.body.data.reviewCount);
  });

  it('exports just the header for a target with no saved reviews', async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    const response = await request(appFor('clerk_a')).get(exportUrl(target.id)).expect(200);
    expect(csvLines(response.text)).toEqual([HEADER]);
  });

  it("exports only the requested target's reviews when an owner has several", async () => {
    const first = await createTarget('clerk_a', 'Cafe A');
    const second = await createTarget('clerk_a', 'Cafe B');
    await seedReviews(first.id, 2, 'first');
    await seedReviews(second.id, 3, 'second');

    const response = await request(appFor('clerk_a')).get(exportUrl(first.id)).expect(200);

    expect(csvLines(response.text)).toHaveLength(3);
    expect(response.text).not.toContain('second review');
  });

  it("returns the same 404 for another user's, a missing and a malformed target ID", async () => {
    const foreign = await createTarget('clerk_b', 'Cafe B');
    await seedReviews(foreign.id, 2, 'secret');
    await createTarget('clerk_a', 'Cafe A');
    const app = appFor('clerk_a');

    for (const id of [foreign.id, randomUUID(), 'not-a-uuid']) {
      const response = await request(app).get(exportUrl(id)).expect(404);
      expect(apiErrorResponseSchema.parse(response.body).error).toMatchObject({
        code: 'NOT_FOUND',
        message: 'Analysis target not found.',
      });
      expect(response.headers['content-disposition']).toBeUndefined();
      expect(JSON.stringify(response.body)).not.toContain('secret review');
    }
  });

  it('rejects anonymous requests', async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    await seedReviews(target.id, 1, 'a');

    const response = await request(appFor(null)).get(exportUrl(target.id)).expect(401);
    expect(response.text).not.toContain('a review 1');
  });

  it('does not change any stored review', async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    await seedReviews(target.id, 3, 'a');
    const before = await testPrisma.review.findMany({ orderBy: { id: 'asc' } });

    await request(appFor('clerk_a')).get(exportUrl(target.id)).expect(200);

    expect(await testPrisma.review.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
  });
});
