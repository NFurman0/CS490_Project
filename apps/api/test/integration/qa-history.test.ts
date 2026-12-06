import { qaAnswerResponseSchema, qaHistoryResponseSchema } from '@reviewlens/shared';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../src/lib/logger.js';
import { createFakeQaModel } from '../../test/helpers/fake-qa-model.js';
import type { QaModelResponse } from '../../src/modules/qa/qa-model.js';
import { createQaHistoryRepository } from '../../src/modules/qa/qa-history.repository.js';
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
});
