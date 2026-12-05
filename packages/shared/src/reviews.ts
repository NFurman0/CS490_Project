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

/**
 * Query for GET /api/analysis-targets/:targetId/reviews/dataset.
 * Strict: an unknown or repeated parameter is rejected instead of ignored.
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
  })
  .strict();

export type ReviewDatasetQuery = z.infer<typeof reviewDatasetQuerySchema>;

/** The fields shown for each review in the dataset browser; no metadata or owner fields. */
export const datasetReviewSchema = z.object({
  id: z.uuid(),
  text: z.string(),
  rating: z.number().min(1).max(5),
  reviewerName: z.string().nullable(),
  publishedAt: z.string().nullable(),
  reviewUrl: z.string().nullable(),
});

/** One page of the active (distinct, current) review dataset, newest first. */
export const reviewDatasetPageSchema = z.object({
  target: z.object({
    id: z.uuid(),
    name: z.string(),
    platform: z.literal('google_maps'),
  }),
  reviews: z.array(datasetReviewSchema),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(REVIEW_DATASET_MAX_PAGE_SIZE),
  totalCount: z.number().int().min(0),
  totalPages: z.number().int().min(0),
});

export const reviewDatasetResponseSchema = z.object({ data: reviewDatasetPageSchema });
export type DatasetReview = z.infer<typeof datasetReviewSchema>;
export type ReviewDatasetPage = z.infer<typeof reviewDatasetPageSchema>;
