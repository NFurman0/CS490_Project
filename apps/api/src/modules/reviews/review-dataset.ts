import type { Review } from '@prisma/client';
import type { ReviewDatasetFilters } from '@reviewlens/shared';
import { selectActiveReviewRows } from './active-review-dataset.js';

export interface ReviewDatasetSlice {
  rows: Review[];
  /** Reviews that match the filters; the pages walk through these. */
  totalCount: number;
  totalPages: number;
  /** Every review in the active dataset, ignoring the filters. */
  unfilteredCount: number;
}

const LEADING_DATE = /^(\d{4}-\d{2}-\d{2})(?:$|T)/;

/**
 * The review's calendar date as YYYY-MM-DD, or null when it has no usable date.
 * A source string that starts with a date keeps that date, so a review written
 * late in the evening in another time zone is not moved to the next UTC day.
 */
export function publishedDate(row: Pick<Review, 'publishedAt'>): string | null {
  const time = publishedTime(row);
  if (time === null) return null;
  const leading = LEADING_DATE.exec(row.publishedAt ?? '');
  return leading ? leading[1]! : new Date(time).toISOString().slice(0, 10);
}

/** AND semantics: a review must pass every filter that is set. */
export function matchesFilters(row: Review, filters: ReviewDatasetFilters): boolean {
  const { minRating, maxRating, startDate, endDate } = filters;
  if (minRating !== undefined && row.rating < minRating) return false;
  if (maxRating !== undefined && row.rating > maxRating) return false;
  if (startDate === undefined && endDate === undefined) return true;
  // A date filter never matches an undated review (S3-016).
  const date = publishedDate(row);
  if (date === null) return false;
  // YYYY-MM-DD strings sort in date order, so text comparison is date comparison.
  if (startDate !== undefined && date < startDate) return false;
  if (endDate !== undefined && date > endDate) return false;
  return true;
}

function publishedTime(row: Pick<Review, 'publishedAt'>): number | null {
  if (!row.publishedAt) return null;
  const time = Date.parse(row.publishedAt);
  return Number.isFinite(time) ? time : null;
}

/**
 * Newest source date first. Reviews without a usable date go last. Ties keep
 * the active dataset's order, because Array.prototype.sort is stable.
 */
export function sortNewestFirst(rows: readonly Review[]): Review[] {
  return [...rows].sort((a, b) => {
    const timeA = publishedTime(a);
    const timeB = publishedTime(b);
    if (timeA === timeB) return 0;
    if (timeA === null) return 1;
    if (timeB === null) return -1;
    return timeB - timeA;
  });
}

/**
 * One page of the same distinct dataset the summary and Q&A use, so the
 * unfiltered count always equals the summary's review count. Filters run after
 * duplicates are collapsed, so only the latest copy of a review can match. A
 * page past the end is empty rather than an error; the totals tell the client
 * where it ends.
 */
export function pageReviewDataset(
  storedRows: readonly Review[],
  page: number,
  pageSize: number,
  filters: ReviewDatasetFilters = {},
): ReviewDatasetSlice {
  const active = selectActiveReviewRows(storedRows);
  const matching = sortNewestFirst(active.filter((row) => matchesFilters(row, filters)));
  const start = (page - 1) * pageSize;
  return {
    rows: matching.slice(start, start + pageSize),
    totalCount: matching.length,
    totalPages: Math.ceil(matching.length / pageSize),
    unfilteredCount: active.length,
  };
}
