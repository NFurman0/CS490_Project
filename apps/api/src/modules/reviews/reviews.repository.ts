import type { IngestionRun, Prisma, PrismaClient, Review } from '@prisma/client';
import type { NormalizedReview } from '../ingestion/review-normalizer.js';
import {
  reviewIdentity,
  reviewIdentityAliases,
  type ReviewIdentityInput,
} from './active-review-dataset.js';

interface MergeCandidate {
  persisted: Review | null;
  current: ReviewIdentityInput;
  incoming: NormalizedReview | null;
}

function hasConflictingStrongerIdentity(
  incomingAliases: readonly string[],
  candidateAliases: readonly string[],
  matchedAlias: string,
): boolean {
  const strongerPrefixes = matchedAlias.startsWith('fallback:')
    ? ['source:', 'url:']
    : matchedAlias.startsWith('url:')
      ? ['source:']
      : [];
  return strongerPrefixes.some((prefix) => {
    const incoming = incomingAliases.find((identity) => identity.startsWith(prefix));
    const candidate = candidateAliases.find((identity) => identity.startsWith(prefix));
    // Missing data permits promotion or temporary omission; two known values must agree.
    return incoming !== undefined && candidate !== undefined && incoming !== candidate;
  });
}

/** Exact primary duplicates keep newest-row behavior; weaker aliases must be unique and safe. */
function findMergeCandidate(
  candidates: readonly MergeCandidate[],
  incoming: NormalizedReview,
): MergeCandidate | null {
  if (incoming.sourceReviewId) {
    const sourceIdentity = reviewIdentity(incoming);
    const exactSource = candidates.filter(
      (candidate) => reviewIdentity(candidate.current) === sourceIdentity,
    );
    // Stable-ID legacy duplicates retain the established newest-row update policy.
    if (exactSource.length > 0) return exactSource.at(-1)!;
  }

  const incomingAliases = reviewIdentityAliases(incoming);
  for (const alias of incomingAliases) {
    const matches = candidates.filter((candidate) => {
      const candidateAliases = reviewIdentityAliases(candidate.current);
      return (
        candidateAliases.includes(alias) &&
        !hasConflictingStrongerIdentity(incomingAliases, candidateAliases, alias)
      );
    });
    if (matches.length === 0) continue;
    // Ambiguity at a stronger alias must not be bypassed through a weaker one.
    if (matches.length !== 1) return null;
    return matches[0]!;
  }
  return null;
}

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
        const candidates: MergeCandidate[] = existing.map((row) => ({
          persisted: row,
          current: row,
          incoming: null,
        }));
        // Plan before writing so identity transitions within one provider batch
        // converge on one action. The last occurrence still supplies final fields.
        for (const review of reviews) {
          const prior = findMergeCandidate(candidates, review);
          if (prior) {
            const promoted = {
              ...review,
              // A temporary provider omission must not demote a known stable ID.
              sourceReviewId: review.sourceReviewId ?? prior.current.sourceReviewId,
            };
            prior.current = promoted;
            prior.incoming = promoted;
          } else {
            candidates.push({ persisted: null, current: review, incoming: review });
          }
        }
        let insertedCount = 0;
        let editedCount = 0;
        for (const candidate of candidates) {
          const review = candidate.incoming;
          if (!review) continue;
          const data = {
            sourceReviewId: review.sourceReviewId,
            text: review.text,
            rating: review.rating,
            reviewerName: review.reviewerName,
            publishedAt: review.publishedAt,
            reviewUrl: review.reviewUrl,
            metadata: JSON.parse(JSON.stringify(review.metadata)) as Prisma.InputJsonValue,
          };
          const prior = candidate.persisted;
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
