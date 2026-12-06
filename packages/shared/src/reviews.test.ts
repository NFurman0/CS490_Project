import { describe, expect, it } from 'vitest';
import {
  REVIEW_DATASET_DEFAULT_PAGE_SIZE,
  REVIEW_DATASET_MAX_PAGE_SIZE,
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
  ])('rejects %s', (_label, query) => {
    expect(reviewDatasetQuerySchema.safeParse(query).success).toBe(false);
  });
});
