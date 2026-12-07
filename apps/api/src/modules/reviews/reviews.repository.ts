import type { IngestionRun, Prisma, PrismaClient, Review } from '@prisma/client';
import type { NormalizedReview } from '../ingestion/review-normalizer.js';
import { reviewIdentity } from './active-review-dataset.js';

/** The owner ID comes from the verified session, never from a review or URL body. */
export interface ReviewsRepository {
  findByTarget(ownerId: string, targetId: string): Promise<Review[]>;
  saveBatchAndFinishRun(
    ownerId: string,
    targetId: string,
    runId: string,
    reviews: readonly NormalizedReview[],
    stoppedEarly: IngestionRun['errorCode'],
    skippedCount: number,
  ): Promise<IngestionRun>;
}

export function createReviewsRepository(prisma: PrismaClient): ReviewsRepository {
  return {
    findByTarget(ownerId, targetId) {
      return prisma.review.findMany({
        // Both conditions run in SQL. A caller who guesses another target ID
        // cannot get its reviews even if the service's parent check is missed.
        where: { targetId, target: { ownerId } },
        // IDs break ties when reviews share the same millisecond timestamp.
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
    },

    saveBatchAndFinishRun(ownerId, targetId, runId, reviews, stoppedEarly, skippedCount) {
      // Fetching pages happens before this short transaction; waiting on the
      // provider while holding a DB transaction would keep locks open too long.
      // Recheck the parent here in case ownership/deletion changed during fetch.
      return prisma.$transaction(async (tx) => {
        // Lock the *owned* parent before reading its reviews. Concurrent refreshes
        // serialize here, without holding a lock during provider/network waiting.
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM analysis_targets
          WHERE id = ${targetId}::uuid AND owner_id = ${ownerId}::uuid FOR UPDATE
        `;
        if (locked.length !== 1)
          throw new Error('Owned target was removed before reviews could be saved.');

        const existing = await tx.review.findMany({
          where: { targetId, target: { ownerId } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        const byIdentity = new Map(existing.map((row) => [reviewIdentity(row), row]));
        // Last occurrence in a provider batch wins; existing legacy duplicates
        // remain untouched except for the newest row (cleanup belongs to S3-011).
        const batch = new Map(reviews.map((review) => [reviewIdentity(review), review]));
        let insertedCount = 0;
        let editedCount = 0;
        for (const review of batch.values()) {
          const data = {
            sourceReviewId: review.sourceReviewId,
            text: review.text,
            rating: review.rating,
            reviewerName: review.reviewerName,
            publishedAt: review.publishedAt,
            reviewUrl: review.reviewUrl,
            metadata: JSON.parse(JSON.stringify(review.metadata)) as Prisma.InputJsonValue,
          };
          const prior = byIdentity.get(reviewIdentity(review));
          if (prior) {
            // A stable ID/link survives wording edits. Compare before updating so
            // metadata-only refreshes and repeated batches do not count as edits.
            const contentChanged = prior.text !== review.text || prior.rating !== review.rating;
            await tx.review.update({
              where: { id: prior.id, targetId, target: { ownerId } },
              data: {
                ...data,
                wasEdited: prior.wasEdited || contentChanged,
                // Retain the last observed edit across unchanged refreshes.
                ...(contentChanged ? { lastEditedAt: new Date() } : {}),
              },
            });
            if (contentChanged) editedCount += 1;
          } else {
            await tx.review.create({ data: { ...data, targetId } });
            insertedCount += 1;
          }
        }
        // Absence from a capped or stopped-early batch is never evidence of removal.
        // A run counts rows actually inserted, not raw or merely valid reviews.
        // The update must match this owned target's still-running attempt; if it
        // cannot, throwing rolls the inserts back with the rest of the transaction.
        const updated = await tx.ingestionRun.updateMany({
          where: { id: runId, targetId, target: { ownerId }, status: 'RUNNING' },
          data: {
            status: 'SUCCEEDED',
            errorCode: stoppedEarly,
            reviewCount: insertedCount,
            editedCount,
            skippedCount,
            completedAt: new Date(),
          },
        });
        if (updated.count !== 1) throw new Error('Ingestion run could not be completed.');
        const finished = await tx.ingestionRun.findFirst({
          where: { id: runId, targetId, target: { ownerId } },
        });
        if (!finished) throw new Error('Completed ingestion run could not be read.');
        return finished;
      });
    },
  };
}
