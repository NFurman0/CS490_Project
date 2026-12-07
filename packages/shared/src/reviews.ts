import { z } from 'zod';

/** Response shape for a Review reached through its owned target. The client
 * gets a stable targetId and optional source details, never an ownerId to trust.
 */
export const reviewSchema = z.object({
  id: z.uuid(),
  targetId: z.uuid(),
  sourceReviewId: z.string().nullable(),
  text: z.string(),
  rating: z.number().min(1).max(5),
  /** True after a reliably matched text/rating change was observed. */
  wasEdited: z.boolean().optional(),
  reviewerName: z.string().nullable(),
  publishedAt: z.string().nullable(), // Preserve a date-only or offset source value verbatim.
  reviewUrl: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});

/** Like other list routes, even an empty target returns { data: [] }. */
export const reviewsResponseSchema = z.object({ data: z.array(reviewSchema) });
export type ReviewResponse = z.infer<typeof reviewSchema>;

/** Full distinct saved-review dataset for one owned AnalysisTarget. */
export const reviewSummarySchema = z.object({
  target: z.object({
    id: z.uuid(),
    name: z.string(),
    platform: z.literal('google_maps'),
  }),
  reviewCount: z.number().int().min(0),
  averageRating: z.number().min(1).max(5).nullable(),
});

export const reviewSummaryResponseSchema = z.object({ data: reviewSummarySchema });
export type ReviewSummary = z.infer<typeof reviewSummarySchema>;

/** Page sizes for browsing the full active review dataset. */
export const REVIEW_DATASET_DEFAULT_PAGE_SIZE = 20;
export const REVIEW_DATASET_MAX_PAGE_SIZE = 100;

const reviewDatasetFilterShape = {
  minRating: z.coerce.number().int().min(1).max(5).optional(),
  maxRating: z.coerce.number().int().min(1).max(5).optional(),
  startDate: z.iso.date().optional(),
  endDate: z.iso.date().optional(),
};

export type ReviewDatasetFilters = {
  minRating?: number;
  maxRating?: number;
  startDate?: string;
  endDate?: string;
};

function rejectBackwardsRanges(filters: ReviewDatasetFilters, ctx: z.RefinementCtx): void {
  const { minRating, maxRating, startDate, endDate } = filters;
  if (minRating !== undefined && maxRating !== undefined && minRating > maxRating) {
    ctx.addIssue({
      code: 'custom',
      path: ['minRating'],
      message: 'Minimum rating cannot be higher than maximum rating.',
    });
  }
  if (startDate !== undefined && endDate !== undefined && startDate > endDate) {
    ctx.addIssue({
      code: 'custom',
      path: ['startDate'],
      message: 'Start date cannot be after end date.',
    });
  }
}

/** The filters on their own, as the web form checks them before applying. */
export const reviewDatasetFiltersSchema = z
  .object(reviewDatasetFilterShape)
  .strict()
  .superRefine(rejectBackwardsRanges);

/**
 * Query for GET /api/analysis-targets/:targetId/reviews/dataset.
 * Strict: an unknown or repeated parameter is rejected instead of ignored, so a
 * mistyped filter can never quietly return unfiltered results.
 */
export const reviewDatasetQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(REVIEW_DATASET_MAX_PAGE_SIZE)
      .default(REVIEW_DATASET_DEFAULT_PAGE_SIZE),
    ...reviewDatasetFilterShape,
  })
  .strict()
  .superRefine(rejectBackwardsRanges);

export type ReviewDatasetQuery = z.infer<typeof reviewDatasetQuerySchema>;

/** The fields shown for each review in the dataset browser; no metadata or owner fields. */
export const datasetReviewSchema = z.object({
  id: z.uuid(),
  text: z.string(),
  rating: z.number().min(1).max(5),
  wasEdited: z.boolean().optional(),
  reviewerName: z.string().nullable(),
  publishedAt: z.string().nullable(),
  reviewUrl: z.string().nullable(),
});

/**
 * One page of the active (distinct, current) review dataset, newest first.
 * totalCount and totalPages describe the reviews that match the filters, since
 * those are what the pages walk through; unfilteredCount is the whole dataset.
 * With no filters the two counts are equal.
 */
export const reviewDatasetPageSchema = z.object({
  target: z.object({
    id: z.uuid(),
    name: z.string(),
    platform: z.literal('google_maps'),
  }),
  reviews: z.array(datasetReviewSchema),
  /** The filters the server applied, so the page shows exactly what was used. */
  filters: z.object(reviewDatasetFilterShape),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(REVIEW_DATASET_MAX_PAGE_SIZE),
  totalCount: z.number().int().min(0),
  totalPages: z.number().int().min(0),
  unfilteredCount: z.number().int().min(0),
});

export const reviewDatasetResponseSchema = z.object({ data: reviewDatasetPageSchema });
export type DatasetReview = z.infer<typeof datasetReviewSchema>;
export type ReviewDatasetPage = z.infer<typeof reviewDatasetPageSchema>;
