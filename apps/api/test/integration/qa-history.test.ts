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
