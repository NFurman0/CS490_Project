import { qaAnswerResponseSchema, qaHistoryResponseSchema } from '@reviewlens/shared';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../src/lib/logger.js';
import { createFakeQaModel } from '../../test/helpers/fake-qa-model.js';
import type { QaModelResponse } from '../../src/modules/qa/qa-model.js';
import { createQaHistoryRepository } from '../../src/modules/qa/qa-history.repository.js';
import { createIngestionRunsRepository } from '../../src/modules/ingestion/ingestion-runs.repository.js';
import { createQaRouter, QA_PATH } from '../../src/modules/qa/qa.routes.js';
import { createQaService } from '../../src/modules/qa/qa.service.js';
import { createReviewsRepository } from '../../src/modules/reviews/reviews.repository.js';
import { createTargetsRepository } from '../../src/modules/targets/targets.repository.js';
import { createUsersRepository } from '../../src/modules/users/users.repository.js';
import { seedTargetWithReviews } from '../helpers/qa-fixtures.js';
import { createTestApp } from '../helpers/test-app.js';
import { hasTestDatabase, resetDatabase, testPrisma } from '../helpers/test-database.js';

const qaUrl = (targetId: string) => `/api/analysis-targets/${targetId}/qa`;

function appAs(clerkUserId: string | null, fake = createFakeQaModel()) {
  const targets = createTargetsRepository(testPrisma);
  const service = createQaService({
    targets,
    reviews: createReviewsRepository(testPrisma),
    history: createQaHistoryRepository(testPrisma),
    model: fake.model,
    logger: createLogger('silent'),
  });
  return {
    app: createTestApp({
      as: clerkUserId,
      users: createUsersRepository(testPrisma),
      extraRouters: [{ path: QA_PATH, router: createQaRouter(service) }],
    }),
    fake,
  };
}

describe.skipIf(!hasTestDatabase)('Q&A history API (database)', () => {
  beforeEach(resetDatabase);

  it('reopens quick questions in saved-list order and refuses a different owner', async () => {
    const { target } = await seedTargetWithReviews('clerk_a', 'Cafe', [
      { text: 'Good coffee and service.', rating: 5 },
    ]);
    const questions = ['How is the coffee?', 'How is the service?'];
    const { app } = appAs('clerk_a');
    for (const question of questions) {
      await request(app).post(qaUrl(target.id)).send({ question }).expect(200);
    }
    const { app: otherUser, fake } = appAs('clerk_b');
    await request(otherUser).post(qaUrl(target.id)).send({ question: questions[0] }).expect(404);
    expect(fake.requests).toHaveLength(0);
    const reopened = await request(appAs('clerk_a').app).get(qaUrl(target.id)).expect(200);
    expect(
      qaHistoryResponseSchema.parse(reopened.body).data.map((entry) => entry.question),
    ).toEqual(questions);
  });

  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('clears only the owned target history and citation links, preserves analysis data, and allows new questions', async () => {
    const first = await seedTargetWithReviews('clerk_a', 'First analysis', [
      { text: 'Excellent coffee.', rating: 5 },
    ]);
    const second = await seedTargetWithReviews('clerk_a', 'Second analysis', [
      { text: 'Friendly staff.', rating: 4 },
    ]);
    await testPrisma.ingestionRun.create({
      data: {
        targetId: first.target.id,
        status: 'SUCCEEDED',
        reviewCount: 1,
        completedAt: new Date(),
      },
    });
    const fake = createFakeQaModel(({ reviews }) => ({
      outcome: 'grounded_answer',
      answer: 'Customers praise the coffee.',
      evidence: [{ reviewId: reviews[0]!.id, quote: reviews[0]!.text }],
      relevantReviewIds: [reviews[0]!.id],
    }));
    const { app } = appAs('clerk_a', fake);
    for (const target of [first.target, second.target]) {
      await request(app)
        .post(qaUrl(target.id))
        .send({ question: 'What do customers like?' })
        .expect(200);
    }
    expect(
      await testPrisma.qaExchangeReview.count({ where: { targetId: first.target.id } }),
    ).toBeGreaterThan(0);
    const snapshot = async () => ({
      target: await testPrisma.analysisTarget.findUnique({ where: { id: first.target.id } }),
      reviews: await testPrisma.review.findMany({ where: { targetId: first.target.id } }),
      runs: await testPrisma.ingestionRun.findMany({ where: { targetId: first.target.id } }),
    });
    const before = await snapshot();
    await request(app)
      .post(`${qaUrl(first.target.id)}/clear`)
      .send({})
      .expect(200, { data: null });
    expect(await snapshot()).toEqual(before);
    expect(await testPrisma.qaExchangeReview.count({ where: { targetId: first.target.id } })).toBe(
      0,
    );
    expect(await testPrisma.qaExchange.count({ where: { targetId: first.target.id } })).toBe(0);
    expect(await testPrisma.qaExchange.count({ where: { targetId: second.target.id } })).toBe(1);
    // A fresh app instance observes the durable clear, and repeating it is safe.
    await request(appAs('clerk_a').app).get(qaUrl(first.target.id)).expect(200, { data: [] });
    await request(app)
      .post(`${qaUrl(first.target.id)}/clear`)
      .send({})
      .expect(200);
    await request(app)
      .post(qaUrl(first.target.id))
      .send({ question: 'How is the coffee now?' })
      .expect(200);
    const reopened = await request(app).get(qaUrl(first.target.id)).expect(200);
    expect(reopened.body.data.map((entry: { question: string }) => entry.question)).toEqual([
      'How is the coffee now?',
    ]);
  });

  it('rejects anonymous, cross-user, missing, malformed, and forged-owner clear requests without changing history', async () => {
    const { target } = await seedTargetWithReviews('clerk_a', 'Private analysis', [
      { text: 'Private review.', rating: 4 },
    ]);
    const { app } = appAs('clerk_a');
    await request(app).post(qaUrl(target.id)).send({ question: 'Private question?' }).expect(200);
    const before = await testPrisma.qaExchange.findMany();
    const denied = await request(appAs('clerk_b').app)
      .post(`${qaUrl(target.id)}/clear`)
      .send({})
      .expect(404);
    const missing = await request(app)
      .post(`${qaUrl('00000000-0000-4000-8000-000000000000')}/clear`)
      .send({})
      .expect(404);
    expect(denied.body.error.code).toBe(missing.body.error.code);
    await request(appAs(null).app)
      .post(`${qaUrl(target.id)}/clear`)
      .send({})
      .expect(401);
    await request(app)
      .post(`${qaUrl('bad-id')}/clear`)
      .send({})
      .expect(404);
    await request(app)
      .post(`${qaUrl(target.id)}/clear`)
      .send({ ownerId: 'forged' })
      .expect(400);
    expect(JSON.stringify(denied.body)).not.toMatch(
      /Private analysis|Private question|Private review/,
    );
    expect(await testPrisma.qaExchange.findMany()).toEqual(before);
  });

  it('restores questions in ask order for each owned target across model completion order', async () => {
    const first = await seedTargetWithReviews('clerk_a', 'Volt Phone', [
      { text: 'Battery lasts all weekend.', rating: 5 },
    ]);
    const second = await seedTargetWithReviews('clerk_a', 'Helpdesk Pro', [
      { text: 'Customer service called me back.', rating: 4 },
    ]);
    const firstQuestion = 'What is the battery-life history?';
    const laterQuestion = 'What changed after the update?';
    let finishFirst!: (response: QaModelResponse) => void;
    const firstResponse = new Promise<QaModelResponse>((resolve) => {
      finishFirst = resolve;
    });
    const fake = createFakeQaModel(({ question }) =>
      question === firstQuestion
        ? firstResponse
        : { outcome: 'grounded_answer', answer: `Saved response for: ${question}` },
    );
    const { app } = appAs('clerk_a', fake);

    const pendingFirst = request(app)
      .post(qaUrl(first.target.id))
      .send({ question: firstQuestion })
      .then((response) => response);
    await vi.waitFor(() => expect(fake.requests).toHaveLength(1));

    const later = qaAnswerResponseSchema.parse(
      (
        await request(app)
          .post(qaUrl(first.target.id))
          .send({ question: laterQuestion })
          .expect(200)
      ).body,
    ).data;
    const firstReviewId = fake.requests[0]!.reviews[0]!.id;
    finishFirst({
      outcome: 'grounded_answer',
      answer: 'First question response.',
      evidence: [{ reviewId: firstReviewId, quote: 'Battery lasts all weekend.' }],
      relevantReviewIds: [firstReviewId],
    });
    const earliest = qaAnswerResponseSchema.parse((await pendingFirst).body).data;
    expect(earliest.question).toBe(firstQuestion);

    const secondQuestion = 'How was the support call?';
    await request(app).post(qaUrl(second.target.id)).send({ question: secondQuestion }).expect(200);

    const reopened = appAs('clerk_a').app;
    const firstHistory = qaHistoryResponseSchema.parse(
      (await request(reopened).get(qaUrl(first.target.id)).expect(200)).body,
    ).data;
    const secondHistory = qaHistoryResponseSchema.parse(
      (await request(reopened).get(qaUrl(second.target.id)).expect(200)).body,
    ).data;

    expect(firstHistory.map(({ question }) => question)).toEqual([firstQuestion, laterQuestion]);
    expect(firstHistory.map(({ answer }) => answer)).toEqual([
      'First question response.',
      later.answer,
    ]);
    expect(firstHistory[0]).toMatchObject({
      evidence: [
        {
          reviewId: first.reviewIds[0],
          excerpt: 'Battery lasts all weekend.',
          quoteVerified: true,
        },
      ],
      relevantReviews: [
        {
          reviewId: first.reviewIds[0],
          text: 'Battery lasts all weekend.',
          cited: true,
        },
      ],
    });
    expect(firstHistory.every(({ target }) => target.id === first.target.id)).toBe(true);
    expect(secondHistory.map(({ question }) => question)).toEqual([secondQuestion]);
    expect(secondHistory[0]?.target.id).toBe(second.target.id);
    expect(secondHistory[0]?.createdAt).toEqual(expect.any(String));
    expect(JSON.stringify(firstHistory)).not.toContain('Customer service called me back.');

    const otherOwner = appAs('clerk_b').app;
    const denied = await request(otherOwner).get(qaUrl(first.target.id)).expect(404);
    expect(JSON.stringify(denied.body)).not.toContain(firstQuestion);
    await request(appAs(null).app).get(qaUrl(first.target.id)).expect(401);
  });

  it('warns an older answer after a linked stable-ID review changes and leaves its saved quote intact', async () => {
    const seeded = await seedTargetWithReviews('clerk_a', 'Test cafe', [
      { text: 'Original wording.', rating: 2 },
    ]);
    await testPrisma.review.update({
      where: { id: seeded.reviewIds[0] },
      data: { sourceReviewId: 'stable-1' },
    });
    const fake = createFakeQaModel(({ reviews }) => ({
      outcome: 'grounded_answer',
      answer: 'Original answer.',
      evidence: [{ reviewId: reviews[0]!.id, quote: 'Original wording.' }],
      relevantReviewIds: [reviews[0]!.id],
    }));
    const app = appAs('clerk_a', fake).app;
    const asked = qaAnswerResponseSchema.parse(
      (
        await request(app)
          .post(qaUrl(seeded.target.id))
          .send({ question: 'What did it say?' })
          .expect(200)
      ).body,
    ).data;
    expect(asked.hasEditedReview).toBe(false);
    expect(asked.evidence[0]?.rating).toBe(2);
    expect(
      await testPrisma.qaExchangeReview.findFirst({
        where: { qaExchangeId: asked.id, reviewId: seeded.reviewIds[0] },
        select: { ratingAtAsk: true },
      }),
    ).toEqual({ ratingAtAsk: 2 });
    await testPrisma.qaExchange.update({
      where: { id: asked.id },
      data: { createdAt: new Date('2026-01-01T00:00:00Z') },
    });
    const run = await createIngestionRunsRepository(testPrisma).start(seeded.target.id);
    const saved = await createReviewsRepository(testPrisma).saveBatchAndFinishRun(
      seeded.ownerId,
      seeded.target.id,
      run.id,
      [
        {
          sourceReviewId: 'stable-1',
          text: 'Changed wording.',
          rating: 5,
          reviewerName: null,
          publishedAt: null,
          reviewUrl: null,
          metadata: {},
        },
      ],
      null,
      0,
    );
    expect(saved).toMatchObject({ reviewCount: 0, editedCount: 1 });
    const reopened = qaHistoryResponseSchema.parse(
      (await request(app).get(qaUrl(seeded.target.id)).expect(200)).body,
    ).data;
    expect(reopened[0]).toMatchObject({
      answer: 'Original answer.',
      hasEditedReview: true,
      evidence: [{ excerpt: 'Original wording.', quoteVerified: true, rating: 2 }],
      relevantReviews: [{ text: 'Changed wording.', rating: 2 }],
    });
    expect(
      await testPrisma.review.findFirst({
        where: { id: seeded.reviewIds[0], targetId: seeded.target.id },
      }),
    ).toMatchObject({ wasEdited: true, lastEditedAt: expect.any(Date) });
  });

  it('detects a legacy citation mismatch even without a recorded edit timestamp', async () => {
    const seeded = await seedTargetWithReviews('clerk_a', 'Test cafe', [
      { text: 'Earlier quote.', rating: 3 },
    ]);
    const fake = createFakeQaModel(({ reviews }) => ({
      outcome: 'grounded_answer',
      answer: 'Historical answer.',
      evidence: [{ reviewId: reviews[0]!.id, quote: 'Earlier quote.' }],
      relevantReviewIds: [reviews[0]!.id],
    }));
    const app = appAs('clerk_a', fake).app;
    await request(app)
      .post(qaUrl(seeded.target.id))
      .send({ question: 'What did it say?' })
      .expect(200);
    // Simulate a pre-migration exchange: its original excerpt exists, but its
    // original rating was not recorded and cannot be inferred from today's row.
    await testPrisma.qaExchangeReview.updateMany({
      where: { targetId: seeded.target.id },
      data: { ratingAtAsk: null },
    });
    await testPrisma.review.update({
      where: { id: seeded.reviewIds[0] },
      data: { text: 'Later wording.', rating: 5 },
    });
    const reopened = qaHistoryResponseSchema.parse(
      (await request(app).get(qaUrl(seeded.target.id)).expect(200)).body,
    ).data;
    expect(reopened[0]).toMatchObject({
      hasEditedReview: true,
      evidence: [{ excerpt: 'Earlier quote.', rating: null }],
      relevantReviews: [{ rating: null }],
    });
  });

  it('retains ask-time ratings for both cited and other relevant reviews after source edits', async () => {
    const seeded = await seedTargetWithReviews('clerk_a', 'Test cafe', [
      { text: 'First evidence.', rating: 1 },
      { text: 'Other relevant review.', rating: 4 },
    ]);
    const fake = createFakeQaModel(({ reviews }) => ({
      outcome: 'grounded_answer',
      answer: 'Two reviews were used.',
      evidence: [
        {
          reviewId: reviews.find((row) => row.text === 'First evidence.')!.id,
          quote: 'First evidence.',
        },
      ],
      relevantReviewIds: reviews.map((row) => row.id),
    }));
    const app = appAs('clerk_a', fake).app;
    const asked = qaAnswerResponseSchema.parse(
      (
        await request(app)
          .post(qaUrl(seeded.target.id))
          .send({ question: 'What changed?' })
          .expect(200)
      ).body,
    ).data;
    expect(asked.evidence.map((row) => row.rating)).toEqual([1]);
    expect(asked.relevantReviews.map((row) => row.rating)).toEqual([1, 4]);
    await testPrisma.review.updateMany({
      where: { targetId: seeded.target.id },
      data: { rating: 5 },
    });
    const history = qaHistoryResponseSchema.parse(
      (await request(app).get(qaUrl(seeded.target.id)).expect(200)).body,
    ).data;
    expect(history[0]?.evidence.map((row) => row.rating)).toEqual([1]);
    expect(history[0]?.relevantReviews.map((row) => row.rating)).toEqual([1, 4]);
    expect(
      await testPrisma.qaExchangeReview.findMany({
        where: { qaExchangeId: asked.id },
        orderBy: { position: 'asc' },
        select: { ratingAtAsk: true },
      }),
    ).toEqual([{ ratingAtAsk: 1 }, { ratingAtAsk: 4 }]);
  });

  it('does not warn a new answer asked after an earlier edit of its linked review', async () => {
    const seeded = await seedTargetWithReviews('clerk_a', 'Test cafe', [
      { text: 'Earlier wording.', rating: 2 },
    ]);
    await testPrisma.review.update({
      where: { id: seeded.reviewIds[0] },
      data: {
        sourceReviewId: 'stable-1',
        wasEdited: true,
        lastEditedAt: new Date('2026-01-01T00:00:00Z'),
      },
    });
    const fake = createFakeQaModel(({ reviews }) => ({
      outcome: 'grounded_answer',
      answer: 'Current answer.',
      evidence: [{ reviewId: reviews[0]!.id, quote: 'Earlier wording.' }],
      relevantReviewIds: [reviews[0]!.id],
    }));
    const app = appAs('clerk_a', fake).app;
    const response = qaAnswerResponseSchema.parse(
      (
        await request(app)
          .post(qaUrl(seeded.target.id))
          .send({ question: 'What does it say now?' })
          .expect(200)
      ).body,
    ).data;
    expect(response.hasEditedReview).toBe(false);
    const history = qaHistoryResponseSchema.parse(
      (await request(app).get(qaUrl(seeded.target.id)).expect(200)).body,
    ).data;
    expect(history[0]?.hasEditedReview).toBe(false);
  });
});
