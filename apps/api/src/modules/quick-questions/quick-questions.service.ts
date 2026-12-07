import { SUGGESTED_QUICK_QUESTIONS, type QuickQuestions } from '@reviewlens/shared';
import type { QuickQuestionsRepository } from './quick-questions.repository.js';

/**
 * Quick questions belong to the signed-in user. Every method takes the owner
 * from the session (passed in by the router), never from the request body.
 */
export function createQuickQuestionsService(repository: QuickQuestionsRepository) {
  async function get(ownerId: string): Promise<QuickQuestions> {
    const stored = await repository.findByOwner(ownerId);
    return { ...stored, suggestions: [...SUGGESTED_QUICK_QUESTIONS] };
  }

  return {
    get,

    /** `questions` must already be validated by saveQuickQuestionsRequestSchema. */
    async save(ownerId: string, questions: string[]): Promise<QuickQuestions> {
      await repository.replace(ownerId, questions);
      return get(ownerId);
    },
  };
}

export type QuickQuestionsService = ReturnType<typeof createQuickQuestionsService>;
