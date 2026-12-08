import type { QuickQuestions } from '@reviewlens/shared';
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
  rating: number | null;
  reviewerName: string | null;
  publishedAt: string | null;
  reviewUrl: string | null;
}

/**
 * A review relevant to a grounded answer. The API builds every field from the
 * persisted review. `cited` marks reviews also quoted as supporting evidence.
 */
export interface QaRelevantReview {
  reviewId: string;
  text: string;
  rating: number | null;
  reviewerName: string | null;
  publishedAt: string | null;
  reviewUrl: string | null;
  cited: boolean;
}

export interface QaAnswer {
  target: { id: string; name: string; platform: string };
  outcome: QaOutcome;
  answer: string;
  reviewCount: number;
  context: { reviewsUsed: number; truncated: boolean };
  /** Supporting reviews for a grounded answer; empty for other outcomes. */
  evidence?: QaEvidence[];
  /** Every review relevant to a grounded answer, quoted ones first; empty otherwise. */
  relevantReviews?: QaRelevantReview[];
}

export interface QaHistoryEntry extends QaAnswer {
  id: string;
  question: string;
  createdAt: string;
  /** The source review changed after this answer, or an older saved excerpt no longer matches. */
  hasEditedReview?: boolean;
}

export function askQuestion(
  client: Pick<ApiClient, 'post'>,
  targetId: string,
  question: string,
): Promise<QaHistoryEntry> {
  return client.post(`/api/analysis-targets/${encodeURIComponent(targetId)}/qa`, { question });
}

export function getQaHistory(
  client: Pick<ApiClient, 'get'>,
  targetId: string,
): Promise<QaHistoryEntry[]> {
  return client.get(`/api/analysis-targets/${encodeURIComponent(targetId)}/qa`);
}

export async function clearQaHistory(
  client: Pick<ApiClient, 'post'>,
  targetId: string,
): Promise<void> {
  await client.post(`/api/analysis-targets/${encodeURIComponent(targetId)}/qa/clear`, {});
}
export function loadQuickQuestions(client: Pick<ApiClient, 'get'>): Promise<QuickQuestions> {
  return client.get('/api/quick-questions');
}
