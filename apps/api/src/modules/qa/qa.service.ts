import type { QaHistoryEntry } from '@reviewlens/shared';
import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { ReviewsRepository } from '../reviews/reviews.repository.js';
import { getOwnedTargetOrThrow, type OwnedTargetLookup } from '../targets/owned-target.js';
import type { QaHistoryRepository } from './qa-history.repository.js';
import { removeReviewIds } from './qa-answer.js';
import { buildReviewContext, DEFAULT_CONTEXT_TOKEN_BUDGET } from './qa-context.js';
import { selectEvidence, type QaEvidence } from './qa-evidence.js';
import { selectRelevantReviews, type QaRelevantReview } from './qa-relevant.js';
import { qaModelResponseSchema, type QaModel, type QaOutcome } from './qa-model.js';
import {
  buildSystemPrompt as defaultBuildSystemPrompt,
  type PromptTarget,
} from './system-prompt.js';

export interface QaServiceDependencies {
  targets: OwnedTargetLookup;
  reviews: Pick<ReviewsRepository, 'findByTarget'>;
  history: QaHistoryRepository;
  model: QaModel;
  logger: Logger;
  buildSystemPrompt?: (target: PromptTarget) => string;
  /** Maximum estimated tokens of review context per question (see docs/qa-context.md). */
  contextTokenBudget?: number;
}

export interface QaAnswer {
  target: { id: string; name: string; platform: string };
  /** `no_review_data`: The target has no reviews, so the model was not asked. */
  outcome: QaOutcome | 'no_review_data';
  answer: string;
  /** Distinct reviews the target has (duplicates from repeated ingestion removed). */
  reviewCount: number;
  /** How much of the dataset the answer was based on, so the UI can say so when trimmed. */
  context: { reviewsUsed: number; truncated: boolean };
  /**
   * Verified reviews supporting a grounded answer. Empty for every other
   * outcome. Built from persisted rows, never from model-supplied text.
   */
  evidence: QaEvidence[];
  /**
   * Every verified review relevant to a grounded answer, quoted evidence first.
   * Empty for every other outcome. Built from persisted rows.
   */
  relevantReviews: QaRelevantReview[];
}

const AI_UNAVAILABLE_MESSAGE =
  'ReviewLens couldn’t answer right now. Your reviews are safe; please try again in a moment.';

/**
 * Q&A orchestration. Every question rebuilds its context from the database for
 * the owned, active target, so no earlier target's reviews can carry over and no
 * other user's reviews can reach the model.
 */
export function createQaService({
  targets,
  reviews,
  history,
  model,
  logger,
  buildSystemPrompt = defaultBuildSystemPrompt,
  contextTokenBudget = DEFAULT_CONTEXT_TOKEN_BUDGET,
}: QaServiceDependencies) {
  return {
    async ask(ownerId: string, targetId: string, question: string): Promise<QaHistoryEntry> {
      // Ownership first: another user's target fails before any review is read.
      const target = await getOwnedTargetOrThrow(targets, ownerId, targetId);
      const askedAt = new Date();
      const askOrder = await history.reserveAskOrder();
      const rows = await reviews.findByTarget(ownerId, target.id);
      const summary = { id: target.id, name: target.name, platform: target.platform };
      const saveAnswer = async (answer: QaAnswer): Promise<QaHistoryEntry> => {
        const saved = await history.create({
          targetId: target.id,
          askOrder,
          question,
          answer: answer.answer,
          outcome: answer.outcome,
          reviewCount: answer.reviewCount,
          reviewsUsed: answer.context.reviewsUsed,
          contextTruncated: answer.context.truncated,
          createdAt: askedAt,
          evidence: answer.evidence,
          relevantReviews: answer.relevantReviews,
        });
        return {
          ...answer,
          id: saved.id,
          question,
          createdAt: saved.createdAt.toISOString(),
          hasEditedReview: false,
        };
      };

      if (rows.length === 0) {
        return saveAnswer({
          target: summary,
          outcome: 'no_review_data',
          answer:
            'This target has no ingested reviews yet. Ingest reviews before asking questions.',
          reviewCount: 0,
          context: { reviewsUsed: 0, truncated: false },
          evidence: [],
          relevantReviews: [],
        });
      }

      // Built fresh for every question from this target's rows only: nothing from an
      // earlier question or target can carry over (S2-BR-023, S2-BR-024).
      const context = buildReviewContext(rows, contextTokenBudget);
      if (context.reviews.length === 0) {
        // A restrictive budget can exclude every saved review. Never ask the model
        // to answer with empty context, or misreport the saved dataset as empty.
        return saveAnswer({
          target: summary,
          outcome: 'insufficient_evidence',
          answer:
            'This target has saved reviews, but none fit the current question context. Please try again later.',
          reviewCount: context.availableReviews,
          context: { reviewsUsed: 0, truncated: true },
          evidence: [],
          relevantReviews: [],
        });
      }
      if (context.truncated) {
        logger.info(
          {
            targetId: target.id,
            reviewsUsed: context.reviews.length,
            availableReviews: context.availableReviews,
            estimatedTokens: context.estimatedTokens,
          },
          'Q&A review context trimmed to the token budget',
        );
      }

      let raw: unknown;
      try {
        raw = await model.complete({
          systemPrompt: buildSystemPrompt(summary),
          target: { name: target.name, platform: target.platform },
          reviews: context.reviews,
          availableReviewCount: context.availableReviews,
          question,
        });
      } catch (error) {
        logger.error({ err: error, targetId: target.id }, 'AI model request failed');
        throw new AppError('AI_SERVICE_UNAVAILABLE', AI_UNAVAILABLE_MESSAGE);
      }

      // Model output is untrusted: an unexpected shape is a provider failure, not an answer.
      const parsed = qaModelResponseSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn({ targetId: target.id }, 'AI model returned an unusable response');
        throw new AppError('AI_SERVICE_UNAVAILABLE', AI_UNAVAILABLE_MESSAGE);
      }

      // Only reviews actually sent for this question may be cited: they are this
      // owned target's persisted rows, so no other target's or user's review can appear.
      const suppliedIds = new Set(context.reviews.map((review) => review.id));
      const suppliedRows = rows.filter((row) => suppliedIds.has(row.id));
      const evidence = selectEvidence(parsed.data, suppliedRows, logger, target.id);
      const relevantReviews = selectRelevantReviews(
        parsed.data,
        suppliedRows,
        evidence,
        logger,
        target.id,
      );
      // Review IDs belong in the structured citations, never in the text users
      // read (or in saved history). Cleaned for every outcome.
      const cleaned = removeReviewIds(parsed.data.answer);
      if (cleaned.removedIds > 0) {
        logger.warn(
          { targetId: target.id, removedIds: cleaned.removedIds },
          'Removed review IDs from the Q&A answer text',
        );
      }

      return saveAnswer({
        target: summary,
        outcome: parsed.data.outcome,
        answer: cleaned.answer,
        reviewCount: context.availableReviews,
        context: { reviewsUsed: context.reviews.length, truncated: context.truncated },
        evidence,
        relevantReviews,
      });
    },

    async getHistory(ownerId: string, targetId: string): Promise<QaHistoryEntry[]> {
      const target = await getOwnedTargetOrThrow(targets, ownerId, targetId);
      return history.findByTarget(ownerId, target.id);
    },

    async clearHistory(ownerId: string, targetId: string): Promise<void> {
      const target = await getOwnedTargetOrThrow(targets, ownerId, targetId);
      await history.clearByTarget(ownerId, target.id);
    },
  };
}

export type QaService = ReturnType<typeof createQaService>;
