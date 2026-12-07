import { saveQuickQuestionsRequestSchema } from '@reviewlens/shared';
import { Router } from 'express';
import { currentUser } from '../../lib/identity.js';
import type { QuickQuestionsService } from './quick-questions.service.js';

export const QUICK_QUESTIONS_PATH = '/quick-questions';

/**
 * GET reads and PUT replaces the signed-in user's quick questions. Mounted inside
 * /api authentication. No route takes a user ID, so only the session's own list is reachable.
 */
export function createQuickQuestionsRouter(service: Pick<QuickQuestionsService, 'get' | 'save'>) {
  const router = Router();

  router.get('/', async (req, res) => {
    const data = await service.get(currentUser(req).id);
    res.json({ data });
  });

  router.put('/', async (req, res) => {
    // Strict schema: an ownerId or any other extra field is a validation error.
    const { questions } = saveQuickQuestionsRequestSchema.parse(req.body);
    const data = await service.save(currentUser(req).id, questions);
    res.json({ data });
  });

  return router;
}
