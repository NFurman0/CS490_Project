import type { ApiClient } from '../../lib/api-client';

export type QaOutcome =
  'grounded_answer' | 'insufficient_evidence' | 'out_of_scope_refusal' | 'no_review_data';

/**
 * A review supporting a grounded answer. The API builds every field from the
 * persisted review: `excerpt` is an exact part of the stored text, never model wording.
 */
export interface QaEvidence {
  reviewId: string;
  excerpt: string;
  /** The excerpt is only part of a longer review. */
  excerptTruncated: boolean;
  rating: number;
  reviewerName: string | null;
  publishedAt: string | null;
  reviewUrl: string | null;
}

export interface QaAnswer {
  target: { id: string; name: string; platform: string };
  outcome: QaOutcome;
  answer: string;
  reviewCount: number;
  context: { reviewsUsed: number; truncated: boolean };
  /** Supporting reviews for a grounded answer; empty for other outcomes. */
  evidence?: QaEvidence[];
}

export function askQuestion(
  client: Pick<ApiClient, 'post'>,
  targetId: string,
  question: string,
): Promise<QaAnswer> {
  return client.post(`/api/analysis-targets/${encodeURIComponent(targetId)}/qa`, { question });
}
