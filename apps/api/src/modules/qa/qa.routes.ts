import { askQuestionRequestSchema, clearQaHistoryRequestSchema } from '@reviewlens/shared';
import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { currentUser } from '../../lib/identity.js';
import type { QaService } from './qa.service.js';

/** Matches the path the web app's askQuestion(). */
export const QA_PATH = '/analysis-targets/:targetId/qa';
const targetIdSchema = z.uuid();

function validTargetId(value: unknown): string {
  const parsed = targetIdSchema.safeParse(value);
  if (!parsed.success) throw new AppError('NOT_FOUND', 'Analysis target not found.');
  return parsed.data;
}

/**
 * GET restores and POST adds Q&A history for an AnalysisTarget. Mounted inside
 * /api authentication; the service checks ownership before reading or writing.
 */
export function createQaRouter(service: Pick<QaService, 'ask' | 'getHistory' | 'clearHistory'>) {
  const router = Router({ mergeParams: true });

  router.post('/clear', async (req, res) => {
    const { targetId } = req.params as { targetId?: string };
    const id = validTargetId(targetId);
    clearQaHistoryRequestSchema.parse(req.body);
    await service.clearHistory(currentUser(req).id, id);
    res.json({ data: null });
  });

  router.get('/', async (req, res) => {
    const { targetId } = req.params as { targetId?: string };
    const history = await service.getHistory(currentUser(req).id, validTargetId(targetId));
    res.json({ data: history });
  });

  router.post('/', async (req, res) => {
    // A malformed ID looks like any missing or not-owned target.
    const { targetId: routeTargetId } = req.params as { targetId?: string };
    const targetId = validTargetId(routeTargetId);
    const { question } = askQuestionRequestSchema.parse(req.body);
    const answer = await service.ask(currentUser(req).id, targetId, question);
    res.json({ data: answer });
  });
  return router;
}
