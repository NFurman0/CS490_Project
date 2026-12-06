import type { ReviewDatasetFilters } from '@reviewlens/shared';
import { getOwnedTargetOrThrow, type OwnedTargetLookup } from '../targets/owned-target.js';
import type { ReviewsRepository } from './reviews.repository.js';
import { selectActiveReviewRows } from './active-review-dataset.js';
import { exportFileName } from '../exports/export-files.js';
import { reviewsToCsv } from './review-csv.js';
import { pageReviewDataset, sortNewestFirst } from './review-dataset.js';
import { summarizeReviews } from './review-summary.js';

export type ReviewTargetLookup = OwnedTargetLookup;

export function createReviewsService(targets: ReviewTargetLookup, reviews: ReviewsRepository) {
  return {
    async list(ownerId: string, targetId: string) {
      // The URL only selects a target; it does not prove the caller owns it.
      // Check the parent before touching any child Review data.
      const target = await getOwnedTargetOrThrow(targets, ownerId, targetId);
      // The read still scopes by owner in SQL, even after the parent check.
      return reviews.findByTarget(ownerId, target.id);
    },
    async summary(ownerId: string, targetId: string) {
      const target = await getOwnedTargetOrThrow(targets, ownerId, targetId);
      const rows = await reviews.findByTarget(ownerId, target.id);
      return {
        target: { id: target.id, name: target.name, platform: 'google_maps' as const },
        ...summarizeReviews(rows),
      };
    },
    async dataset(
      ownerId: string,
      targetId: string,
      page: number,
      pageSize: number,
      filters: ReviewDatasetFilters = {},
    ) {
      // Same order as list(): prove ownership of the parent before reading reviews.
      // Filters only narrow this owned target's rows; they never widen the read.
      const target = await getOwnedTargetOrThrow(targets, ownerId, targetId);
      const rows = await reviews.findByTarget(ownerId, target.id);
      return {
        target: { id: target.id, name: target.name, platform: 'google_maps' as const },
        filters,
        page,
        pageSize,
        ...pageReviewDataset(rows, page, pageSize, filters),
      };
    },
    /**
     * The whole active dataset as CSV: the same distinct rows as the
     * summary and browser, newest first. Browser filters do not apply here.
     */
    async exportCsv(ownerId: string, targetId: string) {
      // S3-BR-026: prove ownership before any review row is read.
      const target = await getOwnedTargetOrThrow(targets, ownerId, targetId);
      // S3-BR-030: the read itself is owner-scoped too.
      const rows = await reviews.findByTarget(ownerId, target.id);
      return {
        // S3-BR-029: named after the analysis, export type and date.
        fileName: exportFileName(target.name, 'reviews', new Date()),
        csv: reviewsToCsv(sortNewestFirst(selectActiveReviewRows(rows))),
      };
    },
  };
}
