import { useId, useState } from 'react';
import { ReviewMeta } from '../../reviews/components/ReviewMeta';
import type { QaRelevantReview } from '../api';

interface RelevantReviewsProps {
  /** Every verified review relevant to the answer, quoted ones first. */
  reviews: readonly QaRelevantReview[];
  /** How many reviews are already quoted as supporting evidence. */
  quotedCount: number;
}

function toggleLabel(count: number): string {
  return count === 1 ? 'Show the 1 relevant review' : `Show all ${count} relevant reviews`;
}

/**
 * The larger set of reviews behind a grounded answer, collapsed by default.
 * Shown only when it holds more reviews than the quoted supporting evidence.
 * Everything displayed is persisted review data sent by the API.
 */
export function RelevantReviews({ reviews, quotedCount }: RelevantReviewsProps) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();

  if (reviews.length <= quotedCount) return null;

  return (
    <section className="qa-relevant" aria-label="Relevant reviews">
      <button
        type="button"
        className="button qa-relevant-toggle"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((open) => !open)}
      >
        {expanded ? 'Hide relevant reviews' : toggleLabel(reviews.length)}
      </button>
      {expanded && (
        <div id={listId}>
          <p className="field-hint">
            {reviews.length} of this target’s reviews relate to this answer, as identified by
            ReviewLens. Quoted reviews are listed first.
          </p>
          <ul className="qa-relevant-list">
            {reviews.map((review) => (
              <li key={review.reviewId} className="qa-relevant-item">
                {review.cited && <span className="qa-relevant-badge">Quoted above</span>}
                <p className="qa-relevant-text">{review.text}</p>
                <ReviewMeta
                  rating={review.rating}
                  reviewerName={review.reviewerName}
                  publishedAt={review.publishedAt}
                  reviewUrl={review.reviewUrl}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
