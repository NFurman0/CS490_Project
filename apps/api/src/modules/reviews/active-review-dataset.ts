import type { Review } from '@prisma/client';

export type ReviewIdentityInput = Pick<Review, 'sourceReviewId' | 'rating' | 'text'> &
  Partial<Pick<Review, 'reviewUrl' | 'reviewerName' | 'publishedAt'>>;

function verifiedReviewUrlIdentity(reviewUrl: string | null | undefined): string | null {
  if (reviewUrl) {
    try {
      const url = new URL(reviewUrl);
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
      // An invalid optional URL is not an identity alias.
    }
  }
  return null;
}

function fallbackIdentity(review: ReviewIdentityInput): string {
  return `fallback:${JSON.stringify([review.reviewerName, review.publishedAt, review.rating, review.text.trim().replace(/\s+/g, ' ').toLowerCase()])}`;
}

/**
 * Identity strength is source ID, verified review URL, then deterministic fallback.
 * Weaker forms remain available as aliases so an ID appearing or disappearing does
 * not create a second row when it points to exactly one safe candidate.
 */
export function reviewIdentityAliases(review: ReviewIdentityInput): string[] {
  const identities: string[] = [];
  if (review.sourceReviewId) identities.push(`source:${review.sourceReviewId}`);
  const urlIdentity = verifiedReviewUrlIdentity(review.reviewUrl);
  if (urlIdentity) identities.push(urlIdentity);
  identities.push(fallbackIdentity(review));
  return identities;
}

/** Prefer a provider review ID or a verified per-review Maps link, never a place/user URL. */
export function reviewIdentity(review: ReviewIdentityInput): string {
  return reviewIdentityAliases(review)[0]!;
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
