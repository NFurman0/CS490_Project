import { formatRating, formatReviewDate, safeReviewUrl } from '../review-format';

export interface ReviewMetaProps {
  rating: number;
  reviewerName: string | null;
  publishedAt: string | null;
  reviewUrl: string | null;
  className?: string;
}

/** One line of review details: rating, reviewer, date, and a link to the original review. */
export function ReviewMeta({
  rating,
  reviewerName,
  publishedAt,
  reviewUrl,
  className,
}: ReviewMetaProps) {
  const url = safeReviewUrl(reviewUrl);
  const date = formatReviewDate(publishedAt);
  return (
    <p className={className ?? 'review-meta'}>
      <span aria-label={`Rated ${formatRating(rating)} out of 5`}>★ {formatRating(rating)}/5</span>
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
    </p>
  );
}
