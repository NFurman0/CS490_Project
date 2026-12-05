import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../src/lib/logger.js';
import { createTargetsRepository } from '../../src/modules/targets/targets.repository.js';
import { createTargetsService } from '../../src/modules/targets/targets.service.js';
import { createTargetsRouter } from '../../src/modules/targets/targets.routes.js';
import { createUsersRepository } from '../../src/modules/users/users.repository.js';
import { createReviewsRepository } from '../../src/modules/reviews/reviews.repository.js';
import { createReviewsService } from '../../src/modules/reviews/reviews.service.js';
import { createReviewsRouter, REVIEWS_PATH } from '../../src/modules/reviews/reviews.routes.js';
import { createIngestionRunsRepository } from '../../src/modules/ingestion/ingestion-runs.repository.js';
import { createIngestionService } from '../../src/modules/ingestion/ingestion.service.js';
import {
  createIngestionRouter,
  INGESTION_RUNS_PATH,
} from '../../src/modules/ingestion/ingestion.routes.js';
import { createTestApp } from '../helpers/test-app.js';
import { hasTestDatabase, resetDatabase, testPrisma } from '../helpers/test-database.js';

function session(as: string) {
  const targets = createTargetsRepository(testPrisma);
  const reviews = createReviewsRepository(testPrisma);
  const fetchReviews = vi.fn(async () => ({
    ok: true as const,
    place: { title: 'Cafe', address: null, totalReviews: 1 },
    reviews: [
      {
        sourceReviewId: 'coffee-1',
        text: 'Strong coffee',
        rating: 4,
        reviewerName: null,
        publishedAt: null,
        reviewUrl: null,
        metadata: {},
      },
    ],
  }));
  const ingestion = createIngestionService({
    targets,
    reviews,
    runs: createIngestionRunsRepository(testPrisma),
    reviewSource: { fetchReviews },
    maxReviewsPerRun: 50,
    logger: createLogger('silent'),
  });
  const app = createTestApp({
    as,
    users: createUsersRepository(testPrisma),
    extraRouters: [
      {
        path: '/analysis-targets',
        router: createTargetsRouter(
          createTargetsService({ repository: targets, validateSourceUrl: async () => true }),
        ),
      },
      { path: REVIEWS_PATH, router: createReviewsRouter(createReviewsService(targets, reviews)) },
      { path: INGESTION_RUNS_PATH, router: createIngestionRouter(ingestion) },
    ],
  });
  return { app, fetchReviews };
}

describe.skipIf(!hasTestDatabase)('reopening a saved analysis in a later session', () => {
  beforeEach(resetDatabase);
  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('restores the saved target, run, dataset and summary without collecting reviews again', async () => {
    const first = session('owner');
    const input = { name: 'Lunch spot', sourceUrl: 'https://maps.google.com/?cid=123' };
    const created = await request(first.app).post('/api/analysis-targets').send(input).expect(201);
    const path = `/api/analysis-targets/${created.body.data.id}`;
    const ingested = await request(first.app)
      .post(path + '/ingestion-runs')
      .send({})
      .expect(201);
    const savedReviews = await request(first.app)
      .get(path + '/reviews')
      .expect(200);
    expect(savedReviews.body.data).toEqual([
      expect.objectContaining({ text: 'Strong coffee', rating: 4 }),
    ]);

    const next = session('owner');
    const list = await request(next.app).get('/api/analysis-targets').expect(200);
    expect(list.body.data).toEqual([created.body.data]);
    const reopened = await request(next.app).get(path).expect(200);
    expect(reopened.body.data).toEqual(created.body.data);
    expect(
      (
        await request(next.app)
          .get(path + '/ingestion-runs/latest')
          .expect(200)
      ).body.data,
    ).toEqual(ingested.body.data);
    expect(
      (
        await request(next.app)
          .get(path + '/reviews')
          .expect(200)
      ).body.data,
    ).toEqual(savedReviews.body.data);
    expect(
      (
        await request(next.app)
          .get(path + '/reviews/summary')
          .expect(200)
      ).body.data,
    ).toMatchObject({
      target: { id: created.body.data.id, name: input.name },
      reviewCount: 1,
      averageRating: 4,
    });
    expect(next.fetchReviews).not.toHaveBeenCalled();
    const other = session('another-owner');
    expect((await request(other.app).get('/api/analysis-targets').expect(200)).body.data).toEqual(
      [],
    );
    await request(other.app).get(path).expect(404);
  });
});
