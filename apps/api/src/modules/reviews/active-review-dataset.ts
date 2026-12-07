import type { Review } from '@prisma/client';

/** Prefer a provider review ID or a verified per-review Maps link, never a place/user URL. */
export function reviewIdentity(
  review: Pick<Review, 'sourceReviewId' | 'rating' | 'text'> &
    Partial<Pick<Review, 'reviewUrl' | 'reviewerName' | 'publishedAt'>>,
): string {
  if (review.sourceReviewId) return `source:${review.sourceReviewId}`;
  if (review.reviewUrl) {
    try {
      const url = new URL(review.reviewUrl);
      // SerpApi's reviews[].link points to /maps/reviews/data=...!1s<review ID>.
      // A contributor or place URL is not evidence of an individual review.
      if (
        url.hostname === 'www.google.com' &&
        url.pathname.startsWith('/maps/reviews/data=') &&
        /!1s[^!/?]+/.test(url.pathname)
      ) {
        return `url:${url.origin}${url.pathname}`;
      }
    } catch {
      // An invalid optional URL falls through to the conservative fingerprint.
    }
  }
  // Equal anonymous text/rating/reviewer/date cannot distinguish two reviews;
  // differing attributes must not collapse. S3-011 owns a durable identity scheme.
  return `fallback:${JSON.stringify([review.reviewerName, review.publishedAt, review.rating, review.text.trim().replace(/\s+/g, ' ').toLowerCase()])}`;
}

/**
 * Q&A and the ingestion summary use these same persisted, distinct rows.
 * Rows arrive oldest first. Keep the latest stored copy of each review at its
 * original position, so a later edit changes the rating and text in both views.
 */
export function selectActiveReviewRows(rows: readonly Review[]): Review[] {
  const positionByIdentity = new Map<string, number>();
  const distinct: Review[] = [];
  for (const row of rows) {
    const identity = reviewIdentity(row);
    const position = positionByIdentity.get(identity);
    if (position === undefined) {
      positionByIdentity.set(identity, distinct.length);
      distinct.push(row);
    } else {
      distinct[position] = row;
    }
  }
  return distinct;
}
