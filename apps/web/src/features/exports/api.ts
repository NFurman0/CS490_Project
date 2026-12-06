import type { ApiClient, DownloadedFile } from '../../lib/api-client';

/** The saved analysis as a Markdown report: source, dataset, Q&A and evidence (S3-018). */
export function exportAnalysisMarkdown(
  client: Pick<ApiClient, 'download'>,
  targetId: string,
): Promise<DownloadedFile> {
  return client.download(`/api/analysis-targets/${encodeURIComponent(targetId)}/export`);
}
