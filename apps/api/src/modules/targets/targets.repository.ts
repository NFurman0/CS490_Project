import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient, type ReviewPlatform } from '@prisma/client';

export interface NewAnalysisTarget {
  name: string;
  platform: ReviewPlatform;
  sourceUrl: string;
}

export function createTargetsRepository(
  prisma: Pick<PrismaClient, 'analysisTarget' | '$transaction'>,
) {
  return {
    create(ownerId: string, target: NewAnalysisTarget) {
      return prisma.analysisTarget.create({
        data: {
          ownerId,
          name: target.name,
          platform: target.platform,
          sourceUrl: target.sourceUrl,
        },
      });
    },

    findById(ownerId: string, targetId: string) {
      return prisma.analysisTarget.findFirst({
        where: { id: targetId, ownerId },
      });
    },

    async rename(ownerId: string, targetId: string, name: string) {
      const [target] = await prisma.analysisTarget.updateManyAndReturn({
        where: { id: targetId, ownerId },
        data: { name },
      });
      return target ?? null;
    },

    copy(ownerId: string, targetId: string, name: string) {
      // Use one snapshot even if an ingestion finishes while the copy is being saved.
      return prisma.$transaction(
        async (tx) => {
          const source = await tx.analysisTarget.findFirst({ where: { id: targetId, ownerId } });
          if (!source) return null;
          const copy = await tx.analysisTarget.create({
            data: { name, ownerId, platform: source.platform, sourceUrl: source.sourceUrl },
          });
          const rows = await tx.review.findMany({ where: { targetId }, orderBy: { id: 'asc' } });
          // Active reviews break timestamp ties by ID. Preserve that relative order with fresh IDs.
          const ids = rows.map(() => randomUUID()).sort();
          await tx.review.createMany({
            data: rows.map((row, index) => ({
              ...row,
              id: ids[index]!,
              targetId: copy.id,
              metadata:
                row.metadata === null ? Prisma.JsonNull : (row.metadata as Prisma.InputJsonValue),
            })),
          });
          // An in-flight request belongs to the original. Restore the latest settled outcome.
          const run = await tx.ingestionRun.findFirst({
            where: { targetId, status: { not: 'RUNNING' } },
            orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
          });
          if (run)
            await tx.ingestionRun.create({
              data: {
                targetId: copy.id,
                status: run.status,
                errorCode: run.errorCode,
                startedAt: run.startedAt,
                completedAt: run.completedAt,
                reviewCount: run.reviewCount,
                // Save As preserves the displayed per-run edit count with the run snapshot.
                editedCount: run.editedCount,
                skippedCount: run.skippedCount,
              },
            });
          return copy;
        },
        { isolationLevel: 'RepeatableRead' },
      );
    },

    deleteById(ownerId: string, targetId: string) {
      return prisma.analysisTarget.deleteMany({
        where: { id: targetId, ownerId },
      });
    },

    findMany(ownerId: string, take?: number) {
      return prisma.analysisTarget.findMany({
        where: { ownerId },
        orderBy: { createdAt: 'desc' },
        ...(take === undefined ? {} : { take }),
      });
    },
  };
}
