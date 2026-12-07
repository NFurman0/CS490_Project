import type { ReviewDatasetFilters, ReviewDatasetPage, ReviewSummary } from '@reviewlens/shared';
import type { ApiClient, DownloadedFile } from '../../lib/api-client';

/** The whole active dataset as CSV; the browser's filters do not apply (S3-BR-027). */
export function exportReviewsCsv(client: ApiClient, targetId: string): Promise<DownloadedFile> {
  return client.download(`/api/analysis-targets/${encodeURIComponent(targetId)}/reviews/export`);
}

export function getReviewSummary(client: ApiClient, targetId: string): Promise<ReviewSummary> {
  return client.get(`/api/analysis-targets/${encodeURIComponent(targetId)}/reviews/summary`);
}

export function getReviewDataset(
  client: ApiClient,
  targetId: string,
  page: number,
  filters: ReviewDatasetFilters = {},
): Promise<ReviewDatasetPage> {
  const query = new URLSearchParams({ page: String(page) });
  // Only filters that are set are sent; the API reads a missing one as "no limit".
  for (const [name, value] of Object.entries(filters)) {
    if (value !== undefined) query.set(name, String(value));
  }
  return client.get(
    `/api/analysis-targets/${encodeURIComponent(targetId)}/reviews/dataset?${query.toString()}`,
  );
}
