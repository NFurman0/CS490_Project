import type { ReviewDatasetPage, ReviewSummary } from '@reviewlens/shared';
import type { ApiClient } from '../../lib/api-client';

export function getReviewSummary(client: ApiClient, targetId: string): Promise<ReviewSummary> {
  return client.get(`/api/analysis-targets/${encodeURIComponent(targetId)}/reviews/summary`);
}

export function getReviewDataset(
  client: ApiClient,
  targetId: string,
  page: number,
): Promise<ReviewDatasetPage> {
  const query = new URLSearchParams({ page: String(page) });
  return client.get(
    `/api/analysis-targets/${encodeURIComponent(targetId)}/reviews/dataset?${query.toString()}`,
  );
}
