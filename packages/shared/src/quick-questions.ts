import { z } from 'zod';
import { QA_QUESTION_MAX_LENGTH } from './qa.js';

export const QUICK_QUESTIONS_MAX = 5;

export const SUGGESTED_QUICK_QUESTIONS = [
  'What do reviewers like most?',
  'What do reviewers complain about most?',
  'How has sentiment changed recently?',
] as const;

export const quickQuestionTextSchema = z
  .string()
  .trim()
  .min(1, 'Quick questions cannot be blank.')
  .max(
    QA_QUESTION_MAX_LENGTH,
    `Quick questions can be at most ${QA_QUESTION_MAX_LENGTH} characters.`,
  );

export const saveQuickQuestionsRequestSchema = z
  .object({
    questions: z
      .array(quickQuestionTextSchema)
      .max(QUICK_QUESTIONS_MAX, `You can save at most ${QUICK_QUESTIONS_MAX} quick questions.`)
      .refine(
        (questions) => {
          const normalized = questions.map((q) => q.toLowerCase());
          return new Set(normalized).size === normalized.length;
        },
        { message: 'Each quick question must be different.' },
      ),
  })
  .strict();

export type SaveQuickQuestionsRequest = z.infer<typeof saveQuickQuestionsRequestSchema>;

/** What GET /api/quick-questions returns: the saved list, the set-up flag and the suggestions. */
export const quickQuestionsSchema = z.object({
  /** The user's saved questions in display order; empty if not set up or saved empty. */
  questions: z.array(quickQuestionTextSchema).max(QUICK_QUESTIONS_MAX),
  /** False until the user saves for the first time, even if that save is an empty list. */
  isSetUp: z.boolean(),
  /** Starter questions for the setup page; always the same list. */
  suggestions: z.array(z.string()),
});

export const quickQuestionsResponseSchema = z.object({ data: quickQuestionsSchema });

export type QuickQuestions = z.infer<typeof quickQuestionsSchema>;
export type QuickQuestionsResponse = z.infer<typeof quickQuestionsResponseSchema>;
