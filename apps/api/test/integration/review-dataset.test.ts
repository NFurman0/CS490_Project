import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  apiErrorResponseSchema,
  reviewDatasetResponseSchema,
  reviewSummaryResponseSchema,
} from '@reviewlens/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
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
const datasetUrl = (targetId: string, query = '') =>
  `/api/analysis-targets/${targetId}/reviews/dataset${query}`;
const summaryUrl = (targetId: string) => `/api/analysis-targets/${targetId}/reviews/summary`;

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

/** Inserts reviews dated 2026-01-01, 2026-01-02, … so newest-first order is predictable. */
async function seedReviews(targetId: string, count: number, prefix: string) {
  for (let i = 1; i <= count; i += 1) {
    await testPrisma.review.create({
      data: {
        targetId,
        sourceReviewId: `${prefix}-${i}`,
        text: `${prefix} review ${i}`,
        rating: (i % 5) + 1,
        reviewerName: `Reviewer ${i}`,
        publishedAt: `2026-01-${String(i).padStart(2, '0')}`,
        reviewUrl: `https://www.google.com/maps/reviews/${prefix}-${i}`,
        metadata: { private: 'not for the browser' },
      },
    });
  }
}

describe.skipIf(!hasTestDatabase)('review dataset browser (PostgreSQL)', () => {
  beforeEach(resetDatabase);
  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('pages through every saved review of the target, newest first, with only display fields', async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    await seedReviews(target.id, 5, 'a');
    const app = appFor('clerk_a');

    const pages = [];
    const rawBodies: unknown[] = [];
    for (const page of [1, 2, 3]) {
      const response = await request(app)
        .get(datasetUrl(target.id, `?page=${page}&pageSize=2`))
        .expect(200);
      rawBodies.push(response.body);
      pages.push(reviewDatasetResponseSchema.parse(response.body).data);
    }

    expect(pages.map((p) => p.reviews.map((r) => r.text))).toEqual([
      ['a review 5', 'a review 4'],
      ['a review 3', 'a review 2'],
      ['a review 1'],
    ]);
    for (const page of pages) {
      expect(page).toMatchObject({
        target: { id: target.id, name: 'Cafe A', platform: 'google_maps' },
        pageSize: 2,
        totalCount: 5,
        totalPages: 3,
      });
    }

    // Every field shown comes from the stored row; metadata and IDs of other
    // records never leave the API.
    const stored = await testPrisma.review.findFirstOrThrow({
      where: { targetId: target.id, sourceReviewId: 'a-5' },
    });
    // Check the raw body: parsing with the shared schema would drop extra fields.
    const rawFirst = (rawBodies[0] as { data: { reviews: unknown[] } }).data.reviews[0];
    expect(rawFirst).toEqual({
      id: stored.id,
      text: stored.text,
      rating: stored.rating,
      wasEdited: false,
      reviewerName: stored.reviewerName,
      publishedAt: stored.publishedAt,
      reviewUrl: stored.reviewUrl,
    });
    expect(JSON.stringify(rawBodies)).not.toContain('not for the browser');
    expect(JSON.stringify(rawBodies)).not.toContain('ownerId');
  });

  it('uses the default page size and returns an empty page past the end', async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    await seedReviews(target.id, 3, 'a');
    const app = appFor('clerk_a');

    const first = reviewDatasetResponseSchema.parse(
      (await request(app).get(datasetUrl(target.id)).expect(200)).body,
    ).data;
    expect(first).toMatchObject({ page: 1, pageSize: 20, totalCount: 3, totalPages: 1 });
    expect(first.reviews).toHaveLength(3);

    const pastEnd = reviewDatasetResponseSchema.parse(
      (await request(app).get(datasetUrl(target.id, '?page=5')).expect(200)).body,
    ).data;
    expect(pastEnd).toMatchObject({ page: 5, reviews: [], totalCount: 3, totalPages: 1 });
  });

  it('shows the latest copy of a re-ingested review once, matching the summary count', async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    // Explicit save times: copies saved in the same millisecond would be ordered
    // by random UUID, so "latest" could flake on fast CI.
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

    const dataset = reviewDatasetResponseSchema.parse(
      (await request(app).get(datasetUrl(target.id)).expect(200)).body,
    ).data;
    const summary = reviewSummaryResponseSchema.parse(
      (await request(app).get(summaryUrl(target.id)).expect(200)).body,
    ).data;

    expect(dataset.reviews.map((r) => r.text).sort()).toEqual(['Fine.', 'Updated opinion.']);
    expect(dataset.totalCount).toBe(2);
    expect(dataset.totalCount).toBe(summary.reviewCount);
  });

  it('returns an empty dataset for a target with no saved reviews', async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    const response = await request(appFor('clerk_a')).get(datasetUrl(target.id)).expect(200);

    expect(reviewDatasetResponseSchema.parse(response.body).data).toMatchObject({
      reviews: [],
      totalCount: 0,
      totalPages: 0,
    });
  });

  it("shows only the requested target's reviews when an owner has several targets", async () => {
    const first = await createTarget('clerk_a', 'Cafe A');
    const second = await createTarget('clerk_a', 'Cafe B');
    await seedReviews(first.id, 2, 'first');
    await seedReviews(second.id, 3, 'second');

    const response = await request(appFor('clerk_a')).get(datasetUrl(first.id)).expect(200);
    const data = reviewDatasetResponseSchema.parse(response.body).data;

    expect(data.totalCount).toBe(2);
    expect(data.reviews.every((r) => r.text.startsWith('first review'))).toBe(true);
  });

  it("returns the same 404 for another user's, a missing and a malformed target ID", async () => {
    const foreign = await createTarget('clerk_b', 'Cafe B');
    await seedReviews(foreign.id, 2, 'secret');
    await createTarget('clerk_a', 'Cafe A');
    const app = appFor('clerk_a');

    const bodies = [];
    for (const id of [foreign.id, randomUUID(), 'not-a-uuid']) {
      const response = await request(app).get(datasetUrl(id)).expect(404);
      const { error } = apiErrorResponseSchema.parse(response.body);
      bodies.push({ code: error.code, message: error.message });
      expect(JSON.stringify(response.body)).not.toContain('secret review');
    }
    expect(bodies).toEqual(Array(3).fill(bodies[0]));
    expect(bodies[0]).toEqual({ code: 'NOT_FOUND', message: 'Analysis target not found.' });
  });

  it('rejects anonymous requests', async () => {
    const target = await createTarget('clerk_a', 'Cafe A');
    await seedReviews(target.id, 1, 'a');

    const response = await request(appFor(null)).get(datasetUrl(target.id)).expect(401);
    expect(JSON.stringify(response.body)).not.toContain('a review 1');
  });

  describe('filters', () => {
    // seedReviews(…, 5): review i is dated 2026-01-0i and rated (i % 5) + 1,
    // so ratings by day are 2, 3, 4, 5, 1.
    async function filtered(clerkUserId: string, targetId: string, query: string) {
      const response = await request(appFor(clerkUserId))
        .get(datasetUrl(targetId, query))
        .expect(200);
      return reviewDatasetResponseSchema.parse(response.body).data;
    }

    it('combines rating and date filters, echoes them, and counts only matches', async () => {
      const target = await createTarget('clerk_a', 'Cafe A');
      await seedReviews(target.id, 5, 'a');

      const data = await filtered(
        'clerk_a',
        target.id,
        '?minRating=3&maxRating=5&startDate=2026-01-03&endDate=2026-01-05',
      );

      expect(data.reviews.map((r) => r.text)).toEqual(['a review 4', 'a review 3']);
      expect(data).toMatchObject({
        filters: { minRating: 3, maxRating: 5, startDate: '2026-01-03', endDate: '2026-01-05' },
        totalCount: 2,
        totalPages: 1,
        unfilteredCount: 5,
      });
    });

    it('returns the complete dataset again once the filters are cleared', async () => {
      const target = await createTarget('clerk_a', 'Cafe A');
      await seedReviews(target.id, 5, 'a');

      expect((await filtered('clerk_a', target.id, '?minRating=5')).totalCount).toBe(1);
      const cleared = await filtered('clerk_a', target.id, '');
      expect(cleared).toMatchObject({ filters: {}, totalCount: 5, unfilteredCount: 5 });
    });

    it('returns an empty, successful page when nothing matches', async () => {
      const target = await createTarget('clerk_a', 'Cafe A');
      await seedReviews(target.id, 5, 'a');

      const data = await filtered('clerk_a', target.id, '?startDate=2027-01-01');
      expect(data).toMatchObject({ reviews: [], totalCount: 0, totalPages: 0, unfilteredCount: 5 });
    });

    it('does not change any stored review', async () => {
      const target = await createTarget('clerk_a', 'Cafe A');
      await seedReviews(target.id, 5, 'a');
      const before = await testPrisma.review.findMany({ orderBy: { id: 'asc' } });

      await filtered('clerk_a', target.id, '?minRating=4&endDate=2026-01-03');

      expect(await testPrisma.review.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
    });

    it("filters only the requested target's reviews", async () => {
      const first = await createTarget('clerk_a', 'Cafe A');
      const second = await createTarget('clerk_a', 'Cafe B');
      await seedReviews(first.id, 5, 'first');
      await seedReviews(second.id, 5, 'second');

      const data = await filtered('clerk_a', first.id, '?minRating=4');
      expect(data.reviews.map((r) => r.text).sort()).toEqual(['first review 3', 'first review 4']);
      expect(data.unfilteredCount).toBe(5);
    });

    it("returns 404 for another user's target whatever the filters", async () => {
      const foreign = await createTarget('clerk_b', 'Cafe B');
      await seedReviews(foreign.id, 5, 'secret');
      await createTarget('clerk_a', 'Cafe A');

      const response = await request(appFor('clerk_a'))
        .get(datasetUrl(foreign.id, '?minRating=1&maxRating=5'))
        .expect(404);
      expect(apiErrorResponseSchema.parse(response.body).error.code).toBe('NOT_FOUND');
      expect(JSON.stringify(response.body)).not.toContain('secret review');
    });
  });

  it.each([
    ['page 0', '?page=0'],
    ['a page size over the maximum', '?pageSize=101'],
    ['a non-numeric page', '?page=abc'],
    ['an unknown parameter', '?ownerId=someone-else'],
    ['a rating over 5', '?minRating=6'],
    ['a backwards rating range', '?minRating=4&maxRating=2'],
    ['a backwards date range', '?startDate=2026-02-01&endDate=2026-01-01'],
    ['a mistyped filter name', '?min_rating=4'],
  ])('rejects %s with VALIDATION_FAILED', async (_label, query) => {
    const target = await createTarget('clerk_a', 'Cafe A');
    const response = await request(appFor('clerk_a')).get(datasetUrl(target.id, query)).expect(400);

    expect(apiErrorResponseSchema.parse(response.body).error.code).toBe('VALIDATION_FAILED');
  });
});
