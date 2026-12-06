import { describe, expect, it } from 'vitest';
import {
  REVIEW_DATASET_DEFAULT_PAGE_SIZE,
  REVIEW_DATASET_MAX_PAGE_SIZE,
  reviewDatasetFiltersSchema,
  reviewDatasetQuerySchema,
} from './reviews.js';

describe('reviewDatasetQuerySchema', () => {
  it('defaults to the first page at the default page size', () => {
    expect(reviewDatasetQuerySchema.parse({})).toEqual({
      page: 1,
      pageSize: REVIEW_DATASET_DEFAULT_PAGE_SIZE,
    });
  });

  it('reads numeric query-string values', () => {
    expect(reviewDatasetQuerySchema.parse({ page: '3', pageSize: '50' })).toEqual({
      page: 3,
      pageSize: 50,
    });
  });

  it.each([
    ['page 0', { page: '0' }],
    ['a negative page', { page: '-1' }],
    ['a fractional page', { page: '1.5' }],
    ['a non-numeric page', { page: 'two' }],
    ['an empty page', { page: '' }],
    ['a repeated page parameter', { page: ['1', '2'] }],
    ['a page size of 0', { pageSize: '0' }],
    ['a page size over the maximum', { pageSize: String(REVIEW_DATASET_MAX_PAGE_SIZE + 1) }],
    ['an unknown parameter', { ownerId: 'someone-else' }],
    ['a minimum rating of 0', { minRating: '0' }],
    ['a maximum rating over 5', { maxRating: '6' }],
    ['a fractional rating', { minRating: '3.5' }],
    ['a non-numeric rating', { maxRating: 'five' }],
    ['an empty rating', { minRating: '' }],
    ['a repeated rating parameter', { minRating: ['2', '4'] }],
    ['a date that is not YYYY-MM-DD', { startDate: '10/12/2026' }],
    ['a date that does not exist', { endDate: '2026-02-30' }],
    ['a date with a time', { startDate: '2026-10-12T10:00:00Z' }],
    ['an empty date', { endDate: '' }],
    ['a mistyped filter name', { minrating: '4' }],
  ])('rejects %s', (_label, query) => {
    expect(reviewDatasetQuerySchema.safeParse(query).success).toBe(false);
  });

  it('reads every filter from query-string text', () => {
    expect(
      reviewDatasetQuerySchema.parse({
        minRating: '2',
        maxRating: '4',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
      }),
    ).toEqual({
      page: 1,
      pageSize: REVIEW_DATASET_DEFAULT_PAGE_SIZE,
      minRating: 2,
      maxRating: 4,
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    });
  });

  it('allows a range where both ends are the same', () => {
    expect(
      reviewDatasetQuerySchema.safeParse({
        minRating: '3',
        maxRating: '3',
        startDate: '2026-10-12',
        endDate: '2026-10-12',
      }).success,
    ).toBe(true);
  });

  it('rejects a backwards rating range on the minimum-rating field', () => {
    const result = reviewDatasetQuerySchema.safeParse({ minRating: '4', maxRating: '2' });
    expect(result.success).toBe(false);
    expect(result.error?.flatten().fieldErrors).toEqual({
      minRating: ['Minimum rating cannot be higher than maximum rating.'],
    });
  });

  it('rejects a backwards date range on the start-date field', () => {
    const result = reviewDatasetQuerySchema.safeParse({
      startDate: '2026-12-31',
      endDate: '2026-01-01',
    });
    expect(result.success).toBe(false);
    expect(result.error?.flatten().fieldErrors).toEqual({
      startDate: ['Start date cannot be after end date.'],
    });
  });
});

describe('reviewDatasetFiltersSchema', () => {
  it('accepts no filters at all', () => {
    expect(reviewDatasetFiltersSchema.parse({})).toEqual({});
  });

  it('applies the same range check as the query', () => {
    expect(reviewDatasetFiltersSchema.safeParse({ minRating: 5, maxRating: 1 }).success).toBe(
      false,
    );
  });

  it('does not accept paging fields', () => {
    expect(reviewDatasetFiltersSchema.safeParse({ page: 2 }).success).toBe(false);
  });
});
