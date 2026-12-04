import type { Review } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { pageReviewDataset, sortNewestFirst } from './review-dataset.js';
import { summarizeReviews } from './review-summary.js';

function row(
  id: string,
  publishedAt: string | null,
  overrides: Partial<Pick<Review, 'sourceReviewId' | 'text' | 'rating'>> = {},
): Review {
  return {
    id,
    targetId: 'target-1',
    sourceReviewId: id,
    text: `Review ${id}`,
    rating: 4,
    reviewerName: null,
    publishedAt,
    reviewUrl: null,
    metadata: {},
    createdAt: new Date('2026-11-21T12:00:00Z'),
    ...overrides,
  } as Review;
}

const ids = (rows: readonly Review[]) => rows.map((r) => r.id);

describe('sortNewestFirst', () => {
  it('orders by source date, newest first, comparing date-only and timestamp values', () => {
    const rows = [
      row('mid', '2026-06-15'),
      row('new', '2026-11-08T12:00:00+02:00'),
      row('old', '2025-01-01T00:00:00Z'),
    ];
    expect(ids(sortNewestFirst(rows))).toEqual(['new', 'mid', 'old']);
  });

  it('puts reviews without a usable date last, keeping their stored order', () => {
    const rows = [
      row('undated-1', null),
      row('dated', '2026-01-01'),
      row('unparseable', 'last week'),
      row('undated-2', null),
    ];
    expect(ids(sortNewestFirst(rows))).toEqual(['dated', 'undated-1', 'unparseable', 'undated-2']);
  });

  it('keeps stored order for reviews with the same date and does not mutate its input', () => {
    const rows = [row('a', '2026-01-01'), row('b', '2026-01-01'), row('c', '2026-02-01')];
    expect(ids(sortNewestFirst(rows))).toEqual(['c', 'a', 'b']);
    expect(ids(rows)).toEqual(['a', 'b', 'c']);
  });
});

describe('pageReviewDataset', () => {
  const rows = Array.from({ length: 5 }, (_, i) => row(`r${i + 1}`, `2026-01-0${i + 1}`));

  it('returns consecutive, non-overlapping pages that together cover every review', () => {
    const first = pageReviewDataset(rows, 1, 2);
    const second = pageReviewDataset(rows, 2, 2);
    const last = pageReviewDataset(rows, 3, 2);

    expect(ids(first.rows)).toEqual(['r5', 'r4']);
    expect(ids(second.rows)).toEqual(['r3', 'r2']);
    expect(ids(last.rows)).toEqual(['r1']);
    expect(first).toMatchObject({ totalCount: 5, totalPages: 3 });
    expect(last).toMatchObject({ totalCount: 5, totalPages: 3 });
  });

  it('returns an empty page past the end with the real totals', () => {
    expect(pageReviewDataset(rows, 4, 2)).toEqual({ rows: [], totalCount: 5, totalPages: 3 });
  });

  it('reports zero pages for an empty dataset', () => {
    expect(pageReviewDataset([], 1, 20)).toEqual({ rows: [], totalCount: 0, totalPages: 0 });
  });

  it('shows only the latest stored copy of a duplicated review, matching the summary count', () => {
    const stored = [
      row('first-copy', '2026-01-01', { sourceReviewId: 'source-1', text: 'Old text', rating: 2 }),
      row('other', '2026-01-02'),
      row('latest-copy', '2026-01-01', { sourceReviewId: 'source-1', text: 'Edited', rating: 5 }),
    ];
    const page = pageReviewDataset(stored, 1, 20);

    expect(ids(page.rows)).toEqual(['other', 'latest-copy']);
    expect(page.rows.find((r) => r.id === 'latest-copy')).toMatchObject({
      text: 'Edited',
      rating: 5,
    });
    expect(page.totalCount).toBe(summarizeReviews(stored).reviewCount);
  });
});
