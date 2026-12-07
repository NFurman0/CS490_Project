import type { Review } from '@prisma/client';
import {
  reviewDatasetQuerySchema,
  type DatasetReview,
  type ReviewDatasetPage,
  type ReviewResponse,
} from '@reviewlens/shared';
import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { currentUser } from '../../lib/identity.js';
import type { createReviewsService } from './reviews.service.js';

export const REVIEWS_PATH = '/analysis-targets/:targetId/reviews';
const targetIdSchema = z.uuid();

function targetIdFrom(value: unknown): string {
  const parsed = targetIdSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError('NOT_FOUND', 'Analysis target not found.');
  }
  return parsed.data;
}

function toResponse(review: Review): ReviewResponse {
  // Prisma gives us a Date for createdAt, while the HTTP contract uses an ISO
  // string. publishedAt is already the preserved source string, not a Date.
  return {
    id: review.id,
    targetId: review.targetId,
    sourceReviewId: review.sourceReviewId,
    text: review.text,
    rating: review.rating,
    wasEdited: review.wasEdited,
    reviewerName: review.reviewerName,
    publishedAt: review.publishedAt,
    reviewUrl: review.reviewUrl,
    metadata: review.metadata as Record<string, unknown>,
    createdAt: review.createdAt.toISOString(),
  };
}

/** Only the fields the browser shows: no metadata, target, or owner fields. */
function toDatasetReview(review: Review): DatasetReview {
  return {
    id: review.id,
    text: review.text,
    rating: review.rating,
    wasEdited: review.wasEdited,
    reviewerName: review.reviewerName,
    publishedAt: review.publishedAt,
    reviewUrl: review.reviewUrl,
  };
}

export function createReviewsRouter(service: ReturnType<typeof createReviewsService>) {
  // The mount in server.ts is inside /api's authentication middleware.
  // mergeParams makes the target ID in that mount visible to this router.
  const router = Router({ mergeParams: true });
  router.get<{ targetId: string }>('/summary', async (req, res) => {
    const targetId = targetIdFrom(req.params.targetId);
    const summary = await service.summary(currentUser(req).id, targetId);
    res.json({ data: summary });
  });

  router.get<{ targetId: string }>('/dataset', async (req, res) => {
    const targetId = targetIdFrom(req.params.targetId);
    // The strict schema rejects unknown names, so a mistyped filter is a 400,
    // never a silently unfiltered page.
    const { page, pageSize, ...filters } = reviewDatasetQuerySchema.parse(req.query);
    const { rows, ...dataset } = await service.dataset(
      currentUser(req).id,
      targetId,
      page,
      pageSize,
      filters,
    );
    const body: ReviewDatasetPage = { ...dataset, reviews: rows.map(toDatasetReview) };
    res.json({ data: body });
  });

  router.get<{ targetId: string }>('/export', async (req, res) => {
    const targetId = targetIdFrom(req.params.targetId);
    const { fileName, csv } = await service.exportCsv(currentUser(req).id, targetId);
    // attachment() sets Content-Disposition and the text/csv type from the name.
    res.attachment(fileName);
    // Private review data: no shared or browser cache keeps a copy.
    res.set('Cache-Control', 'no-store');
    res.send(csv);
  });

  router.get('/', async (req, res) => {
    const { targetId } = req.params as { targetId?: string };
    // An invalid UUID must look like any missing/not-owned target (404), and
    // must not reach PostgreSQL's UUID column where it could cause a DB error.
    const reviews = await service.list(currentUser(req).id, targetIdFrom(targetId));
    res.json({ data: reviews.map(toResponse) });
  });
  return router;
}
