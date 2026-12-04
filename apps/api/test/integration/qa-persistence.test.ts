import { randomUUID } from 'node:crypto';
import { ReviewPlatform } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hasTestDatabase, resetDatabase, testPrisma } from '../helpers/test-database.js';

describe.skipIf(!hasTestDatabase)('Q&A persistence', () => {
  let targetId: string;

  beforeAll(async () => {
    await testPrisma.$connect();
  });

  beforeEach(async () => {
    await resetDatabase();
    const user = await testPrisma.user.create({
      data: { clerkUserId: `clerk-${randomUUID()}` },
    });
    const target = await testPrisma.analysisTarget.create({
      data: {
        ownerId: user.id,
        name: 'Q&A persistence target',
        platform: ReviewPlatform.GOOGLE_MAPS,
        sourceUrl: 'https://maps.google.com/?cid=123456',
      },
    });
    targetId = target.id;
  });

  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('stores the exchange and ordered review references without duplicating review text', async () => {
    const citedReview = await testPrisma.review.create({
      data: { targetId, text: 'The service was quick and friendly.', rating: 5 },
    });
    const relevantReview = await testPrisma.review.create({
      data: { targetId, text: 'The staff were helpful.', rating: 4 },
    });
    const exchange = await testPrisma.qaExchange.create({
      data: {
        targetId,
        question: 'How is the service?',
        answer: 'Reviewers describe quick, friendly service.',
        outcome: 'GROUNDED_ANSWER',
        reviewCount: 2,
        reviewsUsed: 2,
        contextTruncated: false,
      },
    });

    await testPrisma.qaExchangeReview.createMany({
      data: [
        {
          qaExchangeId: exchange.id,
          targetId,
          reviewId: citedReview.id,
          position: 0,
          cited: true,
          excerpt: 'The service was quick and friendly.',
          excerptTruncated: false,
          quoteVerified: true,
        },
        {
          qaExchangeId: exchange.id,
          targetId,
          reviewId: relevantReview.id,
          position: 1,
          cited: false,
        },
      ],
    });

    const saved = await testPrisma.qaExchange.findUniqueOrThrow({
      where: { id: exchange.id },
      include: { relevantReviews: { orderBy: { position: 'asc' }, include: { review: true } } },
    });
    expect(saved).toMatchObject({
      targetId,
      question: 'How is the service?',
      answer: 'Reviewers describe quick, friendly service.',
      outcome: 'GROUNDED_ANSWER',
      reviewCount: 2,
      reviewsUsed: 2,
      contextTruncated: false,
      createdAt: expect.any(Date),
    });
    expect(saved.relevantReviews).toMatchObject([
      {
        reviewId: citedReview.id,
        position: 0,
        cited: true,
        excerpt: 'The service was quick and friendly.',
        quoteVerified: true,
        review: { text: citedReview.text },
      },
      {
        reviewId: relevantReview.id,
        position: 1,
        cited: false,
        excerpt: null,
        review: { text: relevantReview.text },
      },
    ]);
  });

  it('rejects a response review reference from a different target and cascades with its target', async () => {
    const user = await testPrisma.user.create({
      data: { clerkUserId: `clerk-${randomUUID()}` },
    });
    const otherTarget = await testPrisma.analysisTarget.create({
      data: {
        ownerId: user.id,
        name: 'Other target',
        platform: ReviewPlatform.GOOGLE_MAPS,
        sourceUrl: 'https://maps.google.com/?cid=654321',
      },
    });
    const foreignReview = await testPrisma.review.create({
      data: { targetId: otherTarget.id, text: 'Not this target.', rating: 3 },
    });
    const localReview = await testPrisma.review.create({
      data: { targetId, text: 'Belongs to this target.', rating: 4 },
    });
    const exchange = await testPrisma.qaExchange.create({
      data: {
        targetId,
        question: 'Question',
        answer: 'Answer',
        outcome: 'GROUNDED_ANSWER',
        reviewCount: 0,
        reviewsUsed: 0,
        contextTruncated: false,
      },
    });

    await expect(
      testPrisma.qaExchangeReview.create({
        data: {
          qaExchangeId: exchange.id,
          targetId,
          reviewId: foreignReview.id,
          position: 0,
        },
      }),
    ).rejects.toThrow();

    await testPrisma.qaExchangeReview.create({
      data: {
        qaExchangeId: exchange.id,
        targetId,
        reviewId: localReview.id,
        position: 0,
      },
    });
    await testPrisma.analysisTarget.delete({ where: { id: targetId } });
    await expect(
      testPrisma.qaExchange.findUnique({ where: { id: exchange.id } }),
    ).resolves.toBeNull();
    await expect(
      testPrisma.qaExchangeReview.count({ where: { qaExchangeId: exchange.id } }),
    ).resolves.toBe(0);
    await expect(
      testPrisma.review.findUnique({ where: { id: foreignReview.id } }),
    ).resolves.not.toBeNull();
  });
});
