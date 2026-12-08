import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { currentUser } from '../../lib/identity.js';
import type { ExportsService } from './exports.service.js';

export const ANALYSIS_EXPORT_PATH = '/analysis-targets/:targetId/export';
const targetIdSchema = z.uuid();

/**
 * GET /api/analysis-targets/:targetId/export downloads the saved analysis as
 * Markdown. Mounted inside /api authentication; the service checks ownership.
 */
export function createExportsRouter(service: Pick<ExportsService, 'analysisMarkdown'>) {
  const router = Router({ mergeParams: true });
  router.get<{ targetId: string }>('/', async (req, res) => {
    // A malformed ID looks like any missing or not-owned target.
    const parsed = targetIdSchema.safeParse(req.params.targetId);
    if (!parsed.success) throw new AppError('NOT_FOUND', 'Analysis target not found.');

    const { fileName, markdown } = await service.analysisMarkdown(currentUser(req).id, parsed.data);
    // attachment() sets Content-Disposition and text/markdown from the name.
    res.attachment(fileName);
    // Private Q&A and review text: no shared or browser cache keeps a copy.
    res.set('Cache-Control', 'no-store');
    res.send(markdown);
  });
  return router;
}
