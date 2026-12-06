import type { Review } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { pageReviewDataset, publishedDate, sortNewestFirst } from './review-dataset.js';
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
    expect(pageReviewDataset(rows, 4, 2)).toEqual({
      rows: [],
      totalCount: 5,
      totalPages: 3,
      unfilteredCount: 5,
    });
  });

  it('reports zero pages for an empty dataset', () => {
    expect(pageReviewDataset([], 1, 20)).toEqual({
      rows: [],
      totalCount: 0,
      totalPages: 0,
      unfilteredCount: 0,
    });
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

describe('publishedDate', () => {
  it.each([
    ['a date-only value', '2026-06-15', '2026-06-15'],
    ['a timestamp, keeping its own calendar day', '2026-11-08T23:30:00-05:00', '2026-11-08'],
    [
      'a parseable value without a leading date, in UTC',
      'Sun, 08 Nov 2026 12:00:00 GMT',
      '2026-11-08',
    ],
    ['a missing date', null, null],
    ['an unparseable date', 'last week', null],
  ])('reads %s', (_label, publishedAt, expected) => {
    expect(publishedDate(row('r', publishedAt))).toBe(expected);
  });
});

describe('pageReviewDataset filters', () => {
  const rated = [
    ...[1, 2, 3, 4, 5].map((rating) => row(`r${rating}`, `2026-03-0${rating}`, { rating })),
    row('undated', null, { rating: 3 }),
  ];
  const matching = (filters: Parameters<typeof pageReviewDataset>[3]) =>
    ids(pageReviewDataset(rated, 1, 20, filters).rows).sort();

  it('keeps reviews at or above a minimum rating', () => {
    expect(matching({ minRating: 4 })).toEqual(['r4', 'r5']);
  });

  it('keeps reviews at or below a maximum rating', () => {
    expect(matching({ maxRating: 2 })).toEqual(['r1', 'r2']);
  });

  it('combines minimum and maximum rating as an inclusive range', () => {
    expect(matching({ minRating: 1, maxRating: 2 })).toEqual(['r1', 'r2']);
    expect(matching({ minRating: 3, maxRating: 3 })).toEqual(['r3', 'undated']);
  });

  it('keeps reviews inside an inclusive date range and never matches undated reviews', () => {
    expect(matching({ startDate: '2026-03-02', endDate: '2026-03-04' })).toEqual([
      'r2',
      'r3',
      'r4',
    ]);
    expect(matching({ startDate: '2026-03-05' })).toEqual(['r5']);
    expect(matching({ endDate: '2026-03-01' })).toEqual(['r1']);
  });

  it('requires every filter to match when rating and date are combined', () => {
    expect(matching({ minRating: 3, startDate: '2026-03-01', endDate: '2026-03-04' })).toEqual([
      'r3',
      'r4',
    ]);
  });

  it('returns the whole dataset when no filters are set', () => {
    expect(matching({})).toHaveLength(rated.length);
  });

  it('reports a zero-result page while keeping the unfiltered count', () => {
    expect(
      pageReviewDataset(rated, 1, 20, { minRating: 5, maxRating: 5, endDate: '2026-03-01' }),
    ).toEqual({ rows: [], totalCount: 0, totalPages: 0, unfilteredCount: rated.length });
  });

  it('pages through the filtered results, not the whole dataset', () => {
    const first = pageReviewDataset(rated, 1, 2, { minRating: 2 });
    const second = pageReviewDataset(rated, 2, 2, { minRating: 2 });
    expect(ids(first.rows)).toEqual(['r5', 'r4']);
    expect(ids(second.rows)).toEqual(['r3', 'r2']);
    expect(first).toMatchObject({ totalCount: 5, totalPages: 3, unfilteredCount: 6 });
  });

  it('filters on the latest copy of a re-ingested review, not an older one', () => {
    const stored = [
      row('old-copy', '2026-01-01', { sourceReviewId: 'source-1', rating: 1 }),
      row('new-copy', '2026-01-01', { sourceReviewId: 'source-1', rating: 5 }),
    ];
    expect(pageReviewDataset(stored, 1, 20, { maxRating: 2 }).rows).toEqual([]);
    expect(ids(pageReviewDataset(stored, 1, 20, { minRating: 5 }).rows)).toEqual(['new-copy']);
  });
});
