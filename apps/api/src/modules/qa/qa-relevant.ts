import type { Review } from '@prisma/client';
import type { Logger } from '../../lib/logger.js';
import type { ParsedQaModelResponse } from './qa-model.js';

/**
 * The larger set of reviews relevant to a grounded answer.
 *
 * ReviewLens sends the model every review of the active target that fits the context
 * budget (docs/qa-context.md), so there is no separate retrieval step. Instead, the
 * model's structured response lists the IDs of every supplied review that bears on
 * its answer.
 *
 * - An ID must name a review that was actually supplied for this question, so it is a
 *   persisted review of the active, owned target. Anything else is dropped.
 * - Everything returned (full text, rating, reviewer, date, URL) comes from the
 *   persisted Review row, never from the model.
 * - Reviews quoted as evidence are always included, listed first, and marked `cited`.
 */
export interface QaRelevantReview {
  /** The persisted Review ID, verifiable against stored data. */
  reviewId: string;
  /** The full persisted review text. */
  text: string;
  rating: number;
  reviewerName: string | null;
  publishedAt: string | null;
  reviewUrl: string | null;
  /** True when this review is also one of the answer's quoted supporting reviews. */
  cited: boolean;
}

type RelevantRow = Pick<
  Review,
  'id' | 'text' | 'rating' | 'reviewerName' | 'publishedAt' | 'reviewUrl'
>;

/**
 * Turns the model's relevant-review IDs into verified reviews. `suppliedRows` must be
 * exactly the reviews sent to the model for this question, and `evidence` the
 * already-verified supporting reviews from `selectEvidence`.
 */
export function selectRelevantReviews(
  response: Pick<ParsedQaModelResponse, 'outcome' | 'relevantReviewIds'>,
  suppliedRows: readonly RelevantRow[],
  evidence: readonly { reviewId: string }[],
  logger?: Pick<Logger, 'warn'>,
  targetId?: string,
): QaRelevantReview[] {
  if (response.outcome !== 'grounded_answer') return [];

  const rowsById = new Map(suppliedRows.map((row) => [row.id, row]));
  const citedIds = new Set(evidence.map((item) => item.reviewId));
  const relevant: QaRelevantReview[] = [];
  const used = new Set<string>();
  let unknownIds = 0;

  // Quoted evidence first, in citation order, then the rest in the model's order.
  const candidates = [...evidence.map((item) => item.reviewId), ...response.relevantReviewIds];
  for (const id of candidates) {
    const row = rowsById.get(id);
    if (!row) {
      unknownIds += 1;
      continue;
    }
    if (used.has(row.id)) continue;
    used.add(row.id);
    relevant.push({
      reviewId: row.id,
      text: row.text,
      rating: row.rating,
      reviewerName: row.reviewerName,
      publishedAt: row.publishedAt,
      reviewUrl: row.reviewUrl,
      cited: citedIds.has(row.id),
    });
  }

  if (unknownIds > 0) {
    // Counts only: never log review text or IDs the model invented.
    logger?.warn(
      { targetId, unknownIds, kept: relevant.length },
      'Q&A relevant review IDs did not all match the supplied reviews',
    );
  }
  return relevant;
}
