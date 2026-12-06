import type { IngestionRunsRepository } from '../ingestion/ingestion-runs.repository.js';
import type { QaHistoryRepository } from '../qa/qa-history.repository.js';
import { summarizeReviews } from '../reviews/review-summary.js';
import type { ReviewsRepository } from '../reviews/reviews.repository.js';
import { getOwnedTargetOrThrow, type OwnedTargetLookup } from '../targets/owned-target.js';
import { analysisToMarkdown } from './analysis-markdown.js';
import { exportFileName, exportMetadata } from './export-files.js';

export interface ExportsServiceDependencies {
  targets: OwnedTargetLookup;
  reviews: Pick<ReviewsRepository, 'findByTarget'>;
  runs: Pick<IngestionRunsRepository, 'findLatest'>;
  history: Pick<QaHistoryRepository, 'findByTarget'>;
  now?: () => Date;
}

export function createExportsService({
  targets,
  reviews,
  runs,
  history,
  now = () => new Date(),
}: ExportsServiceDependencies) {
  return {
    /** The saved analysis as a Markdown report (S3-018). */
    async analysisMarkdown(ownerId: string, targetId: string) {
      // S3-BR-026: prove ownership before any child row is read.
      const target = await getOwnedTargetOrThrow(targets, ownerId, targetId);
      // S3-BR-030: reviews and Q&A are owner-scoped in SQL as well; the run
      // lookup only takes the target ID that just passed the ownership check.
      const [rows, latestRun, entries] = await Promise.all([
        reviews.findByTarget(ownerId, target.id),
        runs.findLatest(target.id),
        history.findByTarget(ownerId, target.id),
      ]);
      const exportedAt = now();
      return {
        // S3-BR-029: named after the analysis, export type and date.
        fileName: exportFileName(target.name, 'analysis', exportedAt),
        markdown: analysisToMarkdown({
          metadata: exportMetadata(target, exportedAt),
          analysisCreatedAt: target.createdAt,
          dataset: summarizeReviews(rows),
          latestRun,
          history: entries,
        }),
      };
    },
  };
}

export type ExportsService = ReturnType<typeof createExportsService>;
