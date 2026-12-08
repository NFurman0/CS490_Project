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
const reviewUrl = (id: string) => `https://www.google.com/maps/reviews/data=!4m8!1s${id}`;
const raw = (id: string | null, text = 'Old', rating = 4): RawReview => ({
  sourceReviewId: id,
  text,
  rating,
  reviewerName: 'Alex',
  publishedAt: '2026-11-08',
  reviewUrl: null,
  metadata: { likes: 1 },
});
const batch = (rows: RawReview[], stoppedEarly?: 'PROVIDER_TIMEOUT'): FetchReviewsResult => ({
  ok: true,
  place: { title: null, address: null, totalReviews: null },
  reviews: rows,
  ...(stoppedEarly ? { stoppedEarly } : {}),
});
function appFor(as: string | null, source: ReviewSource, save = reviews) {
  const service = createIngestionService({
    targets,
    runs: createIngestionRunsRepository(testPrisma),
    reviews: save,
    reviewSource: source,
    maxReviewsPerRun: 50,
    logger: createLogger('silent'),
  });
  return createTestApp({
    as,
    users,
    extraRouters: [
      { path: INGESTION_RUNS_PATH, router: createIngestionRouter(service) },
      { path: REVIEWS_PATH, router: createReviewsRouter(createReviewsService(targets, reviews)) },
    ],
  });
}
const source = (result: FetchReviewsResult) => ({
  fetchReviews: vi.fn<ReviewSource['fetchReviews']>(async () => result),
});
const post = (id: string) => `/api/analysis-targets/${id}/ingestion-runs`;
async function targetFor(as = 'clerk_a') {
  const owner = await users.findOrCreate(as);
  return targets.create(owner.id, { name: 'Existing', platform: 'GOOGLE_MAPS', sourceUrl });
}
async function ingest(id: string, result: FetchReviewsResult, as = 'clerk_a') {
  return request(appFor(as, source(result)))
    .post(post(id))
    .expect(201);
}
async function rows(id: string) {
  return testPrisma.review.findMany({ where: { targetId: id }, orderBy: { createdAt: 'asc' } });
}

describe.skipIf(!hasTestDatabase)('re-ingestion merge (PostgreSQL)', () => {
  beforeEach(resetDatabase);
  afterAll(async () => testPrisma.$disconnect());

  it('uses the stored source and original target ID rather than creating another analysis', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('old')]));
    const provider = source(batch([raw('new', 'New')]));
    const response = await request(appFor('clerk_a', provider)).post(post(target.id)).expect(201);
    expect(provider.fetchReviews).toHaveBeenCalledWith({ sourceUrl, maxReviews: 50 });
    expect(response.body.data.targetId).toBe(target.id);
    expect(await testPrisma.analysisTarget.count()).toBe(1);
    expect((await rows(target.id)).map((row) => row.sourceReviewId)).toEqual(['old', 'new']);
  });

  it('records two independent successful attempt IDs and preserves first-run counts', async () => {
    const target = await targetFor();
    const first = await ingest(target.id, batch([raw('same')]));
    const second = await ingest(target.id, batch([raw('same', 'Edited')]));
    expect(second.body.data.id).not.toBe(first.body.data.id);
    expect(second.body.data.reviewCount).toBe(0);
    expect(
      (await testPrisma.ingestionRun.findMany({ where: { targetId: target.id } }))
        .map((run) => run.reviewCount)
        .sort(),
    ).toEqual([0, 1]);
  });

  it('reports an unknown edited count for a pre-feature run and zero for a new unchanged run', async () => {
    const target = await targetFor();
    await testPrisma.ingestionRun.create({
      data: {
        targetId: target.id,
        status: 'SUCCEEDED',
        reviewCount: 1,
        startedAt: new Date('2026-01-01T00:00:00Z'),
        completedAt: new Date('2026-01-01T00:01:00Z'),
      },
    });
    const app = appFor('clerk_a', source(batch([raw('new')])));
    const historical = await request(app)
      .get(`${post(target.id)}/latest`)
      .expect(200);
    expect(historical.body.data.editedCount).toBeNull();
    const fresh = await request(app).post(post(target.id)).expect(201);
    expect(fresh.body.data).toMatchObject({ reviewCount: 1, editedCount: 0 });
  });

  it('reports the latest attempt without replacing earlier persisted history', async () => {
    const target = await targetFor();
    const first = await ingest(target.id, batch([raw('same')]));
    // Give this attempt an earlier timestamp so millisecond ties cannot make
    // UUID ordering choose a different run in a fast isolated test.
    await testPrisma.ingestionRun.update({
      where: { id: first.body.data.id },
      data: { startedAt: new Date('2026-01-01T00:00:00Z') },
    });
    const second = await ingest(target.id, { ok: false, errorCode: 'PROVIDER_TIMEOUT' });
    const latest = await request(appFor('clerk_a', source(batch([]))))
      .get(`${post(target.id)}/latest`)
      .expect(200);
    expect(latest.body.data).toMatchObject({ id: second.body.data.id, status: 'failed' });
    expect(
      await testPrisma.ingestionRun.findFirst({ where: { id: first.body.data.id } }),
    ).toMatchObject({ status: 'SUCCEEDED', reviewCount: 1 });
  });

  it('inserts new IDs with normalized fields and reads them back from the owner route', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('old')]));
    const next = {
      ...raw('new', '  Fresh  ', 4.5),
      reviewerName: '  Kim  ',
      metadata: { likes: 7 },
    };
    expect((await ingest(target.id, batch([next]))).body.data.reviewCount).toBe(1);
    const stored = (await rows(target.id)).find((row) => row.sourceReviewId === 'new');
    expect(stored).toMatchObject({
      text: 'Fresh',
      rating: 4.5,
      reviewerName: 'Kim',
      metadata: { likes: 7 },
    });
    const read = await request(appFor('clerk_a', source(batch([]))))
      .get(`/api/analysis-targets/${target.id}/reviews`)
      .expect(200);
    expect(read.body.data).toContainEqual(
      expect.objectContaining({ id: stored!.id, text: 'Fresh', rating: 4.5 }),
    );
  });

  it('retains an absent saved review in persisted rows and active summary', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('old'), raw('seen', 'Seen')]));
    const before = await rows(target.id);
    await ingest(target.id, batch([raw('seen', 'Changed')]));
    expect((await rows(target.id)).find((row) => row.sourceReviewId === 'old')).toEqual(before[0]);
    const summary = await request(appFor('clerk_a', source(batch([]))))
      .get(`/api/analysis-targets/${target.id}/reviews/summary`)
      .expect(200);
    expect(summary.body.data.reviewCount).toBe(2);
  });

  it('retains absent rows on an otherwise successful capped batch', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('old'), raw('also-old', 'Other')]));
    await ingest(target.id, batch([raw('new', 'Only one page')]));
    expect((await rows(target.id)).map((row) => row.sourceReviewId)).toEqual([
      'old',
      'also-old',
      'new',
    ]);
  });

  it('filters the merged dataset using updated rating and date while retaining absent reviews', async () => {
    const target = await targetFor();
    await ingest(
      target.id,
      batch([
        { ...raw('old', 'Retained', 3), publishedAt: '2026-01-01' },
        { ...raw('edited', 'Before edit', 2), publishedAt: '2026-01-01' },
      ]),
    );
    const run = await ingest(
      target.id,
      batch([
        { ...raw('edited', 'Now five stars', 5), publishedAt: '2026-02-01' },
        { ...raw('new', 'Brand new', 5), publishedAt: '2026-02-02' },
      ]),
    );
    expect(run.body.data.reviewCount).toBe(1);
    expect((await rows(target.id)).map((row) => row.sourceReviewId)).toEqual([
      'old',
      'edited',
      'new',
    ]);
    const app = appFor('clerk_a', source(batch([])));
    const response = await request(app)
      .get(`/api/analysis-targets/${target.id}/reviews/dataset?minRating=5&startDate=2026-02-01`)
      .expect(200);
    expect(response.body.data).toMatchObject({
      totalCount: 2,
      unfilteredCount: 3,
      filters: { minRating: 5, startDate: '2026-02-01' },
    });
    expect(response.body.data.reviews.map((review: { text: string }) => review.text)).toEqual([
      'Brand new',
      'Now five stars',
    ]);
  });

  it('updates edited text, rating, optional fields and metadata on the original physical row', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('same')]));
    const [original] = await rows(target.id);
    const updated = {
      ...raw('same', 'Edited', 2.5),
      reviewerName: 'Rae',
      publishedAt: '2026-12-01',
      metadata: { likes: 10 },
    };
    expect((await ingest(target.id, batch([updated]))).body.data).toMatchObject({
      reviewCount: 0,
      editedCount: 1,
    });
    expect(await rows(target.id)).toMatchObject([
      {
        id: original!.id,
        text: 'Edited',
        rating: 2.5,
        reviewerName: 'Rae',
        publishedAt: '2026-12-01',
        metadata: { likes: 10 },
        wasEdited: true,
        lastEditedAt: expect.any(Date),
      },
    ]);
  });

  it('counts each edited identity once while keeping new inserts and metadata-only updates separate', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('a', 'First'), raw('b', 'Second'), raw('c', 'Third')]));
    const original = await rows(target.id);
    const refresh = await ingest(
      target.id,
      batch([
        raw('a', 'Reworded'),
        raw('b', 'Second', 2),
        { ...raw('c', 'Third'), metadata: { likes: 42 } },
        raw('d', 'New'),
        raw('a', 'Reworded'),
      ]),
    );
    expect(refresh.body.data).toMatchObject({
      status: 'succeeded',
      reviewCount: 1,
      editedCount: 2,
    });
    const current = await rows(target.id);
    expect(current).toHaveLength(4);
    expect(current.find((r) => r.sourceReviewId === 'a')).toMatchObject({
      id: original[0]!.id,
      wasEdited: true,
      lastEditedAt: expect.any(Date),
    });
    expect(current.find((r) => r.sourceReviewId === 'b')).toMatchObject({
      id: original[1]!.id,
      rating: 2,
      wasEdited: true,
    });
    expect(current.find((r) => r.sourceReviewId === 'c')).toMatchObject({
      id: original[2]!.id,
      wasEdited: false,
      lastEditedAt: null,
      metadata: { likes: 42 },
    });
    expect(current.find((r) => r.sourceReviewId === 'd')).toMatchObject({
      wasEdited: false,
      lastEditedAt: null,
    });
    const dataset = await request(appFor('clerk_a', source(batch([]))))
      .get(`/api/analysis-targets/${target.id}/reviews/dataset`)
      .expect(200);
    expect(dataset.body.data).toMatchObject({ unfilteredCount: 4 });
    expect(
      dataset.body.data.reviews.filter((r: { wasEdited: boolean }) => r.wasEdited),
    ).toHaveLength(2);
  });

  it('keeps the edited badge but counts zero edits when the changed review is fetched again unchanged', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('same', 'Before')]));
    await ingest(target.id, batch([raw('same', 'After')]));
    const [previous] = await rows(target.id);
    const replay = await ingest(target.id, batch([raw('same', 'After')]));
    expect(replay.body.data).toMatchObject({ reviewCount: 0, editedCount: 0 });
    expect(await rows(target.id)).toMatchObject([
      { id: previous!.id, wasEdited: true, lastEditedAt: previous!.lastEditedAt },
    ]);
  });

  it('does not call a changed text-only fingerprint an edit without a stable source identity', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw(null, 'First wording')]));
    const refresh = await ingest(target.id, batch([raw(null, 'Different wording')]));
    expect(refresh.body.data).toMatchObject({ reviewCount: 1, editedCount: 0 });
    expect((await rows(target.id)).map((r) => r.wasEdited)).toEqual([false, false]);
  });

  it('records a single edit on a partial refresh without removing absent reviews', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('old', 'Before'), raw('absent', 'Retained')]));
    const refresh = await ingest(target.id, batch([raw('old', 'After')], 'PROVIDER_TIMEOUT'));
    expect(refresh.body.data).toMatchObject({
      status: 'succeeded',
      errorCode: 'PROVIDER_TIMEOUT',
      reviewCount: 0,
      editedCount: 1,
    });
    expect((await rows(target.id)).map((r) => r.text)).toEqual(['After', 'Retained']);
  });

  it('replaying a stable source ID repeatedly never adds a physical row', async () => {
    const target = await targetFor();
    const first = await ingest(target.id, batch([raw('same')]));
    await ingest(target.id, batch([raw('same')]));
    const third = await ingest(target.id, batch([raw('same')]));
    expect(third.body.data.reviewCount).toBe(0);
    expect(await rows(target.id)).toHaveLength(1);
    expect(await testPrisma.ingestionRun.count({ where: { targetId: target.id } })).toBe(3);
    expect(first.body.data.reviewCount).toBe(1);
  });

  it('promotes a fallback-only review when its source ID appears later', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw(null, 'Same wording')]));
    const [original] = await rows(target.id);

    const promoted = await ingest(target.id, batch([raw('stable-1', 'Same wording')]));

    expect(promoted.body.data).toMatchObject({ reviewCount: 0, editedCount: 0 });
    expect(await rows(target.id)).toMatchObject([
      { id: original!.id, sourceReviewId: 'stable-1', text: 'Same wording' },
    ]);
  });

  it('promotes a verified review URL to a source ID while applying an edit in place', async () => {
    const target = await targetFor();
    const url = reviewUrl('url-to-id');
    await ingest(target.id, batch([{ ...raw(null, 'Before'), reviewUrl: url }]));
    const [original] = await rows(target.id);

    const promoted = await ingest(
      target.id,
      batch([{ ...raw('stable-1', 'After', 2), reviewUrl: url }]),
    );

    expect(promoted.body.data).toMatchObject({ reviewCount: 0, editedCount: 1 });
    expect(await rows(target.id)).toMatchObject([
      { id: original!.id, sourceReviewId: 'stable-1', text: 'After', rating: 2 },
    ]);
  });

  it('keeps a known source ID when a later edited observation temporarily omits it', async () => {
    const target = await targetFor();
    const url = reviewUrl('temporary-omission');
    await ingest(target.id, batch([{ ...raw('stable-1', 'Before'), reviewUrl: url }]));
    const [original] = await rows(target.id);

    const refresh = await ingest(target.id, batch([{ ...raw(null, 'After', 3), reviewUrl: url }]));

    expect(refresh.body.data).toMatchObject({ reviewCount: 0, editedCount: 1 });
    expect(await rows(target.id)).toMatchObject([
      { id: original!.id, sourceReviewId: 'stable-1', text: 'After', rating: 3 },
    ]);
  });

  it('uses a unique fallback when a later unchanged observation temporarily omits its ID', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('stable-1', 'Unchanged')]));
    const [original] = await rows(target.id);

    const refresh = await ingest(target.id, batch([raw(null, ' Unchanged ')]));

    expect(refresh.body.data).toMatchObject({ reviewCount: 0, editedCount: 0 });
    expect(await rows(target.id)).toMatchObject([
      { id: original!.id, sourceReviewId: 'stable-1', text: 'Unchanged' },
    ]);
  });

  it('keeps one promoted row across repeated batches with and without its source ID', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw(null, 'Repeated')]));
    const [original] = await rows(target.id);
    await ingest(target.id, batch([raw('stable-1', 'Repeated')]));
    await ingest(target.id, batch([raw(null, 'Repeated')]));
    const fourth = await ingest(target.id, batch([raw('stable-1', 'Repeated')]));

    expect(fourth.body.data.reviewCount).toBe(0);
    expect(await rows(target.id)).toMatchObject([{ id: original!.id, sourceReviewId: 'stable-1' }]);
    expect(await testPrisma.ingestionRun.count({ where: { targetId: target.id } })).toBe(4);
  });

  it('converges a fallback then source-ID transition within one batch on one insert', async () => {
    const target = await targetFor();

    const run = await ingest(
      target.id,
      batch([raw(null, 'Within batch'), raw('stable-1', 'Within batch')]),
    );

    expect(run.body.data.reviewCount).toBe(1);
    expect(await rows(target.id)).toMatchObject([
      { sourceReviewId: 'stable-1', text: 'Within batch' },
    ]);
  });

  it('does not demote a source ID when the last matching item in one batch omits it', async () => {
    const target = await targetFor();

    const run = await ingest(
      target.id,
      batch([raw('stable-1', 'Within batch'), raw(null, 'Within batch')]),
    );

    expect(run.body.data.reviewCount).toBe(1);
    expect(await rows(target.id)).toMatchObject([
      { sourceReviewId: 'stable-1', text: 'Within batch' },
    ]);
  });

  it('refuses an ambiguous fallback shared by distinct stable source IDs', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('stable-a', 'Identical'), raw('stable-b', 'Identical')]));

    const ambiguous = await ingest(target.id, batch([raw(null, 'Identical')]));
    const stored = await rows(target.id);

    expect(ambiguous.body.data.reviewCount).toBe(1);
    expect(stored).toHaveLength(3);
    expect(stored.filter((row) => row.sourceReviewId !== null)).toHaveLength(2);
    expect(stored.filter((row) => row.sourceReviewId === null)).toHaveLength(1);
  });

  it('keeps distinct stable IDs separate even when their URL and content are identical', async () => {
    const target = await targetFor();
    const url = reviewUrl('conflicting-stable-ids');

    const run = await ingest(
      target.id,
      batch([
        { ...raw('stable-a', 'Identical'), reviewUrl: url },
        { ...raw('stable-b', 'Identical'), reviewUrl: url },
      ]),
    );

    expect(run.body.data.reviewCount).toBe(2);
    expect((await rows(target.id)).map((row) => row.sourceReviewId).sort()).toEqual([
      'stable-a',
      'stable-b',
    ]);
  });

  it('refuses an ambiguous review-URL alias shared by two stable rows', async () => {
    const target = await targetFor();
    const url = reviewUrl('ambiguous-url');
    await ingest(
      target.id,
      batch([
        { ...raw('stable-a', 'First'), reviewUrl: url },
        { ...raw('stable-b', 'Second'), reviewUrl: url },
      ]),
    );

    const ambiguous = await ingest(target.id, batch([{ ...raw(null, 'Third'), reviewUrl: url }]));

    expect(ambiguous.body.data.reviewCount).toBe(1);
    expect(await rows(target.id)).toHaveLength(3);
  });

  it('preserves a Q&A review reference when fallback identity is promoted to a source ID', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw(null, 'Referenced wording')]));
    const [original] = await rows(target.id);
    const exchange = await testPrisma.qaExchange.create({
      data: {
        targetId: target.id,
        question: 'What was mentioned?',
        answer: 'Referenced wording.',
        outcome: 'GROUNDED_ANSWER',
        reviewCount: 1,
        reviewsUsed: 1,
        contextTruncated: false,
      },
    });
    await testPrisma.qaExchangeReview.create({
      data: {
        qaExchangeId: exchange.id,
        targetId: target.id,
        reviewId: original!.id,
        position: 0,
        ratingAtAsk: original!.rating,
      },
    });

    await ingest(target.id, batch([raw('stable-1', 'Referenced wording')]));

    expect(await rows(target.id)).toMatchObject([{ id: original!.id, sourceReviewId: 'stable-1' }]);
    expect(
      await testPrisma.qaExchangeReview.findUnique({
        where: {
          qaExchangeId_reviewId: { qaExchangeId: exchange.id, reviewId: original!.id },
        },
      }),
    ).toMatchObject({ reviewId: original!.id, targetId: target.id });
  });

  it('updates only the newest pre-existing duplicate without deleting legacy rows', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('same', 'First')]));
    const older = (await rows(target.id))[0]!;
    const newer = await testPrisma.review.create({
      data: {
        targetId: target.id,
        sourceReviewId: 'same',
        text: 'Legacy duplicate',
        rating: 3,
        reviewerName: null,
        publishedAt: null,
        reviewUrl: null,
        metadata: {},
        createdAt: new Date('2030-01-01T00:00:00Z'),
      },
    });
    const run = await ingest(target.id, batch([raw('same', 'Latest', 2)]));
    expect(run.body.data.reviewCount).toBe(0);
    expect(await rows(target.id)).toMatchObject([
      { id: older.id, text: 'First', rating: 4 },
      { id: newer.id, text: 'Latest', rating: 2 },
    ]);
    const summary = await request(appFor('clerk_a', source(batch([]))))
      .get(`/api/analysis-targets/${target.id}/reviews/summary`)
      .expect(200);
    expect(summary.body.data).toMatchObject({ reviewCount: 1, averageRating: 2 });
  });

  it('uses the last occurrence of a repeated source ID in one batch', async () => {
    const target = await targetFor();
    const run = await ingest(target.id, batch([raw('same', 'First'), raw('same', 'Last', 2)]));
    expect(run.body.data.reviewCount).toBe(1);
    expect(await rows(target.id)).toMatchObject([
      { sourceReviewId: 'same', text: 'Last', rating: 2 },
    ]);
  });

  it('replays an unchanged no-ID review without inserting another row', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw(null, 'Anonymous')]));
    const [original] = await rows(target.id);
    const run = await ingest(target.id, batch([raw(null, '  Anonymous  ')]));
    expect(run.body.data.reviewCount).toBe(0);
    expect(await rows(target.id)).toMatchObject([{ id: original!.id, text: 'Anonymous' }]);
  });

  it('keeps distinct no-ID reviewers with identical text and rating separate', async () => {
    const target = await targetFor();
    await ingest(
      target.id,
      batch([raw(null, 'Same'), { ...raw(null, 'Same'), reviewerName: 'Bea' }]),
    );
    expect((await rows(target.id)).map((row) => row.reviewerName)).toEqual(['Alex', 'Bea']);
    const summary = await request(appFor('clerk_a', source(batch([]))))
      .get(`/api/analysis-targets/${target.id}/reviews/summary`)
      .expect(200);
    expect(summary.body.data.reviewCount).toBe(2);
  });

  it('uses distinct individual-review Maps links for no-ID reviews by one author', async () => {
    const target = await targetFor();
    const link = 'https://www.google.com/maps/reviews/data=!4m8!1sreviewA';
    await ingest(
      target.id,
      batch([
        { ...raw(null), reviewUrl: link },
        { ...raw(null), reviewUrl: link.replace('reviewA', 'reviewB') },
      ]),
    );
    const replay = await ingest(target.id, batch([{ ...raw(null, 'Edited'), reviewUrl: link }]));
    expect(replay.body.data).toMatchObject({ reviewCount: 0, editedCount: 1 });
    expect((await rows(target.id)).map((row) => row.text)).toEqual(['Edited', 'Old']);
    expect((await rows(target.id)).map((row) => row.wasEdited)).toEqual([true, false]);
  });

  it('does not mistake a shared contributor URL for an individual-review identity', async () => {
    const target = await targetFor();
    const url = 'https://www.google.com/maps/contrib/123/reviews';
    await ingest(
      target.id,
      batch([
        { ...raw(null, 'First'), reviewUrl: url },
        { ...raw(null, 'Second'), reviewUrl: url },
      ]),
    );
    expect((await rows(target.id)).map((row) => row.text)).toEqual(['First', 'Second']);
  });

  it('cannot distinguish two fully identical no-ID reviews and stores one', async () => {
    const target = await targetFor();
    const response = await ingest(target.id, batch([raw(null), raw(null)]));
    expect(response.body.data.reviewCount).toBe(1);
    expect(await rows(target.id)).toHaveLength(1);
  });

  it('records a later-page warning, inserts usable new rows and preserves older rows', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('old')]));
    const run = await ingest(target.id, batch([raw('new', 'Partial')], 'PROVIDER_TIMEOUT'));
    expect(run.body.data).toMatchObject({
      status: 'succeeded',
      errorCode: 'PROVIDER_TIMEOUT',
      reviewCount: 1,
    });
    expect((await rows(target.id)).map((row) => row.sourceReviewId)).toEqual(['old', 'new']);
  });

  it('records provider failure after success without changing previous rows', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('old')]));
    const before = await rows(target.id);
    const run = await ingest(target.id, { ok: false, errorCode: 'PROVIDER_QUOTA_EXHAUSTED' });
    expect(run.body.data).toMatchObject({
      status: 'failed',
      errorCode: 'PROVIDER_QUOTA_EXHAUSTED',
      reviewCount: 0,
    });
    expect(await rows(target.id)).toEqual(before);
  });

  it('does not erase earlier reviews when all returned records are unusable', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('old')]));
    const before = await rows(target.id);
    const run = await ingest(
      target.id,
      batch([
        { ...raw('bad'), text: null },
        { ...raw('bad2'), rating: 9 },
      ]),
    );
    expect(run.body.data).toMatchObject({
      status: 'failed',
      errorCode: 'SOURCE_NO_REVIEWS',
      skippedCount: 2,
      reviewCount: 0,
    });
    expect(await rows(target.id)).toEqual(before);
  });

  it('rolls back both an update and an insert when run finalization fails', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('old')]));
    const before = await rows(target.id);
    const broken: typeof reviews = {
      ...reviews,
      saveBatchAndFinishRun: (owner, targetId, _runId, items, warning, skipped) =>
        reviews.saveBatchAndFinishRun(owner, targetId, randomUUID(), items, warning, skipped),
    };
    const response = await request(
      appFor('clerk_a', source(batch([raw('old', 'Changed'), raw('new', 'New')])), broken),
    )
      .post(post(target.id))
      .expect(500);
    expect(response.body.error.code).toBe('INTERNAL_ERROR');
    expect(await rows(target.id)).toEqual(before);
    expect(
      await testPrisma.ingestionRun.findFirst({
        where: { targetId: target.id, errorCode: 'PERSISTENCE_ERROR' },
      }),
    ).toMatchObject({ status: 'FAILED', reviewCount: 0, editedCount: 0 });
  });

  it('rejects a foreign refresh identically to a missing target without calling provider', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('old')]));
    const before = await rows(target.id);
    const provider = source(batch([raw('new')]));
    const app = appFor('clerk_b', provider);
    const foreign = await request(app).post(post(target.id)).expect(404);
    const missing = await request(app).post(post(randomUUID())).expect(404);
    expect(foreign.body.error.message).toBe(missing.body.error.message);
    expect(JSON.stringify(foreign.body)).not.toContain(before[0]!.text);
    expect(provider.fetchReviews).not.toHaveBeenCalled();
    expect(await rows(target.id)).toEqual(before);
    expect(await testPrisma.ingestionRun.count()).toBe(1);
  });

  it('rejects a signed-out refresh without a provider call or database change', async () => {
    const target = await targetFor();
    await ingest(target.id, batch([raw('old')]));
    const before = await rows(target.id);
    const provider = source(batch([raw('new')]));
    await request(appFor(null, provider)).post(post(target.id)).expect(401);
    expect(provider.fetchReviews).not.toHaveBeenCalled();
    expect(await rows(target.id)).toEqual(before);
    expect(await testPrisma.ingestionRun.count()).toBe(1);
  });

  it('rejects forged source/owner fields and malformed target before creating a run', async () => {
    const target = await targetFor();
    const provider = source(batch([raw('new')]));
    const app = appFor('clerk_a', provider);
    await request(app)
      .post(post(target.id))
      .send({ sourceUrl: 'https://example.com', ownerId: randomUUID() })
      .expect(400);
    await request(app).post(post('invalid-id')).expect(404);
    expect(provider.fetchReviews).not.toHaveBeenCalled();
    expect(await testPrisma.review.count()).toBe(0);
    expect(await testPrisma.ingestionRun.count()).toBe(0);
  });

  it('refreshes one target without touching another owned target', async () => {
    const a = await targetFor();
    const b = await targetFor();
    await ingest(a.id, batch([raw('same', 'A')]));
    await ingest(b.id, batch([raw('same', 'B')]));
    const other = await rows(b.id);
    await ingest(a.id, batch([raw('same', 'Updated A')]));
    expect(await rows(b.id)).toEqual(other);
    expect(await rows(a.id)).toMatchObject([{ text: 'Updated A' }]);
  });

  it('serializes two simultaneous saves for one target without a duplicate physical row', async () => {
    const target = await targetFor();
    // Barrier proves both requests reached the provider before either saves;
    // this exercises the owned-row lock rather than two sequential HTTP calls.
    let entered = 0;
    let release!: () => void;
    const bothEntered = new Promise<void>((resolve) => {
      release = resolve;
    });
    const provider: ReviewSource = {
      fetchReviews: async () => {
        entered += 1;
        if (entered === 2) release();
        await bothEntered;
        return batch([raw('same')]);
      },
    };
    const app = appFor('clerk_a', provider);
    const [first, second] = await Promise.all([
      request(app).post(post(target.id)),
      request(app).post(post(target.id)),
    ]);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect([first.body.data.reviewCount, second.body.data.reviewCount].sort()).toEqual([0, 1]);
    expect(await rows(target.id)).toMatchObject([{ sourceReviewId: 'same' }]);
    expect(
      await testPrisma.ingestionRun.count({ where: { targetId: target.id, status: 'SUCCEEDED' } }),
    ).toBe(2);
  });
});
