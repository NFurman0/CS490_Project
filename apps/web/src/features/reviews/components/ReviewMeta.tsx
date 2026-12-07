import { formatRating, formatReviewDate, safeReviewUrl } from '../review-format';
import { EditedReviewBadge } from './EditedReviewBadge';

export interface ReviewMetaProps {
  rating: number | null;
  reviewerName: string | null;
  publishedAt: string | null;
  reviewUrl: string | null;
  wasEdited?: boolean;
  className?: string;
}

/** One line of review details: rating, reviewer, date, and a link to the original review. */
export function ReviewMeta({
  rating,
  reviewerName,
  publishedAt,
  reviewUrl,
  wasEdited = false,
  className,
}: ReviewMetaProps) {
  const url = safeReviewUrl(reviewUrl);
  const date = formatReviewDate(publishedAt);
  return (
    <p className={`${className ?? 'review-meta'}${wasEdited ? ' review-meta-edited' : ''}`}>
      <span className="review-meta-details">
        {rating === null ? (
          <span>Rating at answer time unavailable</span>
        ) : (
          <span aria-label={`Rated ${formatRating(rating)} out of 5`}>
            ★ {formatRating(rating)}/5
          </span>
        )}
        {' · '}
        {reviewerName ?? 'Anonymous reviewer'}
        {date && ` · ${date}`}
        {url && (
          <>
            {' · '}
            <a href={url} target="_blank" rel="noopener noreferrer">
              View on Google Maps
            </a>
          </>
        )}
      </span>
      {wasEdited && <EditedReviewBadge />}
    </p>
  );
}
