import type { Review } from '@prisma/client';
import { selectActiveReviewRows } from './active-review-dataset.js';

export interface ReviewDatasetSlice {
  rows: Review[];
  totalCount: number;
  totalPages: number;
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
 * browser's total always equals the summary's review count. A page past the
 * end is empty rather than an error; the totals tell the client where it ends.
 */
export function pageReviewDataset(
  storedRows: readonly Review[],
  page: number,
  pageSize: number,
): ReviewDatasetSlice {
  const active = sortNewestFirst(selectActiveReviewRows(storedRows));
  const start = (page - 1) * pageSize;
  return {
    rows: active.slice(start, start + pageSize),
    totalCount: active.length,
    totalPages: Math.ceil(active.length / pageSize),
  };
}
