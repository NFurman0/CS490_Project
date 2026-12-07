import type { PrismaClient } from '@prisma/client';

export interface StoredQuickQuestions {
  /** Saved question text, in list order. */
  questions: string[];
  /** True once the user has saved at least once, even an empty list. */
  isSetUp: boolean;
}

export interface QuickQuestionsRepository {
  /** Reads only: never creates rows for a user who has not set up quick questions. */
  findByOwner(ownerId: string): Promise<StoredQuickQuestions>;
  /** Replaces the whole list in one transaction; on failure the previous list is kept. */
  replace(ownerId: string, questions: string[]): Promise<void>;
}

export function createQuickQuestionsRepository(
  prisma: Pick<PrismaClient, '$transaction' | 'user'>,
): QuickQuestionsRepository {
  return {
    async findByOwner(ownerId) {
      const user = await prisma.user.findUnique({
        where: { id: ownerId },
        select: {
          quickQuestionsSetUpAt: true,
          quickQuestions: { orderBy: { position: 'asc' }, select: { text: true } },
        },
      });
      if (!user) return { questions: [], isSetUp: false };
      return {
        questions: user.quickQuestions.map((question) => question.text),
        isSetUp: user.quickQuestionsSetUpAt !== null,
      };
    },

    async replace(ownerId, questions) {
      await prisma.$transaction(async (tx) => {
        await tx.quickQuestion.deleteMany({ where: { ownerId } });
        if (questions.length > 0) {
          await tx.quickQuestion.createMany({
            data: questions.map((text, position) => ({ ownerId, text, position })),
          });
        }
        // Set on every save, so an empty list still counts as set up.
        await tx.user.update({
          where: { id: ownerId },
          data: { quickQuestionsSetUpAt: new Date() },
        });
      });
    },
  };
}
