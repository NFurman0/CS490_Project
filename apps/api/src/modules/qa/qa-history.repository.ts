import { Prisma, QaOutcome as DatabaseQaOutcome, type PrismaClient } from '@prisma/client';
import type { QaHistoryEntry } from '@reviewlens/shared';

export interface NewQaExchange {
  targetId: string;
  askOrder: number;
  question: string;
  answer: string;
  outcome: QaHistoryEntry['outcome'];
  reviewCount: number;
  reviewsUsed: number;
  contextTruncated: boolean;
  createdAt: Date;
  evidence: QaHistoryEntry['evidence'];
  relevantReviews: QaHistoryEntry['relevantReviews'];
}

export interface QaHistoryRepository {
  reserveAskOrder(): Promise<number>;
  create(exchange: NewQaExchange): Promise<{ id: string; createdAt: Date }>;
  /** Owner-scoped in SQL too, like ReviewsRepository.findByTarget. */
  findByTarget(ownerId: string, targetId: string): Promise<QaHistoryEntry[]>;
  clearByTarget(ownerId: string, targetId: string): Promise<void>;
}

const outcomeToDatabase: Record<
  QaHistoryEntry['outcome'],
  (typeof DatabaseQaOutcome)[keyof typeof DatabaseQaOutcome]
> = {
  grounded_answer: DatabaseQaOutcome.GROUNDED_ANSWER,
  insufficient_evidence: DatabaseQaOutcome.INSUFFICIENT_EVIDENCE,
  out_of_scope_refusal: DatabaseQaOutcome.OUT_OF_SCOPE_REFUSAL,
  no_review_data: DatabaseQaOutcome.NO_REVIEW_DATA,
};

const outcomeFromDatabase: Record<
  (typeof DatabaseQaOutcome)[keyof typeof DatabaseQaOutcome],
  QaHistoryEntry['outcome']
> = {
  [DatabaseQaOutcome.GROUNDED_ANSWER]: 'grounded_answer',
  [DatabaseQaOutcome.INSUFFICIENT_EVIDENCE]: 'insufficient_evidence',
  [DatabaseQaOutcome.OUT_OF_SCOPE_REFUSAL]: 'out_of_scope_refusal',
  [DatabaseQaOutcome.NO_REVIEW_DATA]: 'no_review_data',
};

const historyInclude = {
  target: { select: { id: true, name: true, platform: true } },
  relevantReviews: {
    orderBy: { position: 'asc' },
    include: { review: true },
  },
} satisfies Prisma.QaExchangeInclude;

type QaExchangeWithHistory = Prisma.QaExchangeGetPayload<{ include: typeof historyInclude }>;

function toHistoryEntry(exchange: QaExchangeWithHistory): QaHistoryEntry {
  const relevantReviews = exchange.relevantReviews.map((item) => ({
    reviewId: item.reviewId,
    text: item.review.text,
    // An older exchange has no recorded rating; today's Review rating must
    // never be presented as the rating that accompanied its original answer.
    rating: item.ratingAtAsk,
    reviewerName: item.review.reviewerName,
    publishedAt: item.review.publishedAt,
    reviewUrl: item.review.reviewUrl,
    cited: item.cited,
  }));
  const evidence = exchange.relevantReviews.flatMap((item) => {
    if (!item.cited) return [];
    if (item.excerpt === null || item.excerptTruncated === null || item.quoteVerified === null) {
      throw new Error(`Q&A exchange ${exchange.id} has incomplete persisted citation data.`);
    }
    return [
      {
        reviewId: item.reviewId,
        excerpt: item.excerpt,
        excerptTruncated: item.excerptTruncated,
        quoteVerified: item.quoteVerified,
        rating: item.ratingAtAsk,
        reviewerName: item.review.reviewerName,
        publishedAt: item.review.publishedAt,
        reviewUrl: item.review.reviewUrl,
      },
    ];
  });

  return {
    id: exchange.id,
    question: exchange.question,
    createdAt: exchange.createdAt.toISOString(),
    target: {
      id: exchange.target.id,
      name: exchange.target.name,
      platform: exchange.target.platform,
    },
    outcome: outcomeFromDatabase[exchange.outcome],
    answer: exchange.answer,
    reviewCount: exchange.reviewCount,
    context: { reviewsUsed: exchange.reviewsUsed, truncated: exchange.contextTruncated },
    evidence,
    relevantReviews,
    // A saved excerpt detects older edits whose time was never recorded. For
    // new edits, compare the observed edit time with this answer's ask time.
    hasEditedReview: exchange.relevantReviews.some(
      (item) =>
        (item.review.lastEditedAt !== null && item.review.lastEditedAt >= exchange.createdAt) ||
        (item.cited && item.excerpt !== null && !item.review.text.includes(item.excerpt)),
    ),
  };
}

export function createQaHistoryRepository(
  prisma: Pick<PrismaClient, '$queryRaw' | '$transaction' | 'qaExchange'>,
): QaHistoryRepository {
  return {
    async clearByTarget(ownerId, targetId) {
      // Citation links cascade from exchanges. Reviews and the target remain intact.
      await prisma.qaExchange.deleteMany({ where: { targetId, target: { ownerId } } });
    },
    async reserveAskOrder() {
      const [row] = await prisma.$queryRaw<{ askOrder: number }[]>`
        SELECT nextval(pg_get_serial_sequence('qa_exchanges', 'ask_order'))::int AS "askOrder"
      `;
      if (!row) throw new Error('Could not reserve an order for the Q&A exchange.');
      return row.askOrder;
    },

    create(exchange) {
      const evidenceByReviewId = new Map(exchange.evidence.map((item) => [item.reviewId, item]));
      const relevantIds = new Set(exchange.relevantReviews.map((item) => item.reviewId));
      if (exchange.evidence.some((item) => !relevantIds.has(item.reviewId))) {
        throw new Error('Q&A evidence must reference a relevant review.');
      }

      return prisma.$transaction(async (tx) => {
        const saved = await tx.qaExchange.create({
          data: {
            targetId: exchange.targetId,
            askOrder: exchange.askOrder,
            question: exchange.question,
            answer: exchange.answer,
            outcome: outcomeToDatabase[exchange.outcome],
            reviewCount: exchange.reviewCount,
            reviewsUsed: exchange.reviewsUsed,
            contextTruncated: exchange.contextTruncated,
            createdAt: exchange.createdAt,
          },
        });
        if (exchange.relevantReviews.length > 0) {
          await tx.qaExchangeReview.createMany({
            data: exchange.relevantReviews.map((item, position) => {
              const citation = evidenceByReviewId.get(item.reviewId);
              if (item.cited !== Boolean(citation)) {
                throw new Error('Q&A cited-review references must match verified evidence.');
              }
              return {
                qaExchangeId: saved.id,
                targetId: exchange.targetId,
                reviewId: item.reviewId,
                position,
                cited: item.cited,
                excerpt: citation?.excerpt ?? null,
                excerptTruncated: citation?.excerptTruncated ?? null,
                quoteVerified: citation?.quoteVerified ?? null,
                // The answer and quote already persist; keep their original
                // numeric rating too, without copying full review text.
                ratingAtAsk: item.rating,
              };
            }),
          });
        }
        return { id: saved.id, createdAt: saved.createdAt };
      });
    },

    async findByTarget(ownerId, targetId) {
      const exchanges = await prisma.qaExchange.findMany({
        // Callers check ownership first; the owner filter keeps this read safe
        // on its own, so no other user's Q&A can be returned (S3-BR-030).
        where: { targetId, target: { ownerId } },
        orderBy: { askOrder: 'asc' },
        include: historyInclude,
      });
      return exchanges.map(toHistoryEntry);
    },
  };
}
