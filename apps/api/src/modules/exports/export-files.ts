import type { AnalysisTarget } from '@prisma/client';

/** Each export type and its file extension (S3-BR-029). */
const EXPORT_EXTENSIONS = { reviews: 'csv', analysis: 'md' } as const;
export type ExportKind = keyof typeof EXPORT_EXTENSIONS;

const PLATFORM_LABELS: Record<AnalysisTarget['platform'], string> = {
  GOOGLE_MAPS: 'Google Maps',
};

/** `Café Olé — Downtown!` becomes `cafe-ole-downtown`; never empty. */
function slugify(analysisName: string): string {
  const slug = analysisName
    .normalize('NFKD')
    // NFKD splits "é" into "e" plus a combining mark; \p{M} drops the marks.
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '');
  return slug || 'analysis';
}

/**
 * A name a user can recognise outside ReviewLens: analysis, export type and
 * the UTC export date, e.g. `blue-bottle-mint-plaza-reviews-2026-12-06.csv`.
 * The date keeps a later export from overwriting (or becoming "(1)" of) an
 * earlier one, and is the CSV's only metadata, so its rows stay pure data.
 */
export function exportFileName(analysisName: string, kind: ExportKind, exportedAt: Date): string {
  const day = exportedAt.toISOString().slice(0, 10);
  return `${slugify(analysisName)}-${kind}-${day}.${EXPORT_EXTENSIONS[kind]}`;
}

export interface ExportMetadata {
  analysisName: string;
  platform: string;
  sourceUrl: string;
  /** ISO 8601, UTC. */
  exportedAt: string;
}

/**
 * Where an export came from and when it was made, for formats that carry a
 * readable header (the Markdown analysis export). Owner and internal IDs stay
 * out: the file may be shared outside ReviewLens (S3-BR-030).
 */
export function exportMetadata(
  target: Pick<AnalysisTarget, 'name' | 'platform' | 'sourceUrl'>,
  exportedAt: Date,
): ExportMetadata {
  return {
    analysisName: target.name,
    platform: PLATFORM_LABELS[target.platform],
    sourceUrl: target.sourceUrl,
    exportedAt: exportedAt.toISOString(),
  };
}
