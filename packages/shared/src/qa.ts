import { z } from 'zod';

export const clearQaHistoryRequestSchema = z.object({}).strict();

/** Longest question accepted by POST /api/analysis-targets/:targetId/qa. */
export const QA_QUESTION_MAX_LENGTH = 1000;

/** Request body for asking a question. Strict, so owner or target fields are rejected. */
export const askQuestionRequestSchema = z
  .object({
    question: z
      .string()
      .trim()
      .min(1, 'Enter a question about these reviews.')
      .max(
        QA_QUESTION_MAX_LENGTH,
        `Questions can be at most ${QA_QUESTION_MAX_LENGTH} characters.`,
      ),
  })
  .strict();

export type AskQuestionRequest = z.infer<typeof askQuestionRequestSchema>;

/** Every outcome the Q&A endpoint can return. `no_review_data` means the model was not called. */
export const QA_ANSWER_OUTCOMES = [
  'grounded_answer',
  'insufficient_evidence',
  'out_of_scope_refusal',
  'no_review_data',
] as const;

/**
 * A review supporting a grounded answer. Every field comes from the
 * persisted Review row when asked; `excerpt` is an exact substring of its text.
 */
export const qaEvidenceSchema = z.object({
  reviewId: z.string(),
  excerpt: z.string(),
  excerptTruncated: z.boolean(),
  quoteVerified: z.boolean(),
  rating: z.number(),
  reviewerName: z.string().nullable(),
  publishedAt: z.string().nullable(),
  reviewUrl: z.string().nullable(),
});

export type QaEvidence = z.infer<typeof qaEvidenceSchema>;

/**
 * A review relevant to a grounded answer. Every field comes from the
 * persisted Review row. `cited` marks reviews also quoted as supporting evidence.
 */
export const qaRelevantReviewSchema = z.object({
  reviewId: z.string(),
  text: z.string(),
  rating: z.number(),
  reviewerName: z.string().nullable(),
  publishedAt: z.string().nullable(),
  reviewUrl: z.string().nullable(),
  cited: z.boolean(),
});

export type QaRelevantReview = z.infer<typeof qaRelevantReviewSchema>;

export const qaAnswerSchema = z.object({
  target: z.object({ id: z.string(), name: z.string(), platform: z.string() }),
  outcome: z.enum(QA_ANSWER_OUTCOMES),
  answer: z.string(),
  reviewCount: z.number().int().nonnegative(),
  context: z.object({ reviewsUsed: z.number().int().nonnegative(), truncated: z.boolean() }),
  /** Supporting reviews for a grounded answer, at most 5; empty for other outcomes. */
  evidence: z.array(qaEvidenceSchema).max(5),
  /** Every verified review relevant to a grounded answer, quoted ones first; empty otherwise. */
  relevantReviews: z.array(qaRelevantReviewSchema),
});

export const qaHistoryEntrySchema = qaAnswerSchema.extend({
  // The POST always has numeric ratings. In older stored exchanges, the
  // original number was never saved, so GET history must say it is unknown.
  evidence: z.array(qaEvidenceSchema.extend({ rating: z.number().nullable() })).max(5),
  relevantReviews: z.array(qaRelevantReviewSchema.extend({ rating: z.number().nullable() })),
  id: z.uuid(),
  question: z.string().trim().min(1).max(QA_QUESTION_MAX_LENGTH),
  createdAt: z.iso.datetime(),
  /** At least one referenced review has changed since this answer was saved. */
  hasEditedReview: z.boolean().optional(),
});

export const qaAnswerResponseSchema = z.object({ data: qaHistoryEntrySchema });
export const qaHistoryResponseSchema = z.object({ data: z.array(qaHistoryEntrySchema) });

export type QaAnswerResponse = z.infer<typeof qaAnswerResponseSchema>;
export type QaHistoryEntry = z.infer<typeof qaHistoryEntrySchema>;
export type QaHistoryResponse = z.infer<typeof qaHistoryResponseSchema>;
