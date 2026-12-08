import type { IngestionRun } from '@prisma/client';
import type { QaHistoryEntry } from '@reviewlens/shared';
import type { ExportMetadata } from './export-files.js';

export type ExportedRun = Pick<
  IngestionRun,
  'status' | 'errorCode' | 'reviewCount' | 'skippedCount' | 'startedAt' | 'completedAt'
>;

export interface AnalysisExport {
  metadata: ExportMetadata;
  analysisCreatedAt: Date;
  /** The active (deduplicated) dataset, the same numbers the workspace shows. */
  dataset: { reviewCount: number; averageRating: number | null };
  latestRun: ExportedRun | null;
  /** Oldest question first. */
  history: readonly QaHistoryEntry[];
}

const OUTCOME_LABELS: Record<QaHistoryEntry['outcome'], string> = {
  grounded_answer: 'Answered from the reviews',
  insufficient_evidence: 'Not enough evidence in the reviews',
  out_of_scope_refusal: 'Not answered: outside what ReviewLens answers from reviews',
  no_review_data: 'Not answered: no reviews were available',
};

// Plain reasons only: never provider or database details (Engineering Standards §7).
const INGESTION_REASONS: Record<NonNullable<ExportedRun['errorCode']>, string> = {
  SOURCE_UNRESOLVABLE: 'the Google Maps place link could not be resolved',
  SOURCE_NO_REVIEWS: 'no usable reviews were found',
  PROVIDER_TIMEOUT: 'the review source timed out',
  PROVIDER_QUOTA_EXHAUSTED: 'the review service’s search limit was reached',
  PROVIDER_ERROR: 'the review service could not provide results',
  PERSISTENCE_ERROR: 'the reviews could not be saved',
};

/*
 * Questions, answers and review text are user, model and scraped input. Escaping
 * keeps them as literal text, so none of it can add headings, links, images or
 * raw HTML to the file when a Markdown viewer renders it.
 */
// `!` needs no escape: an image needs `![`, and `[` is escaped.
const INLINE_SPECIAL = /[\\`*_[\]<>|~]/g;

function escapeInline(text: string): string {
  return text.replace(INLINE_SPECIAL, '\\$&');
}

/** One line of untrusted text: inline escapes plus line-start block markers. */
function escapeLine(line: string): string {
  return escapeInline(line)
    .replace(/^(\s*)([#+=-])/, '$1\\$2')
    .replace(/^(\s*\d+)([.)])/, '$1\\$2');
}

/** Untrusted multi-line text, line breaks kept. */
function escapeBlock(text: string): string[] {
  return text.trim().split(/\r?\n/).map(escapeLine);
}

/** Untrusted text for a single line such as a heading: whitespace collapsed, `#` escaped too. */
function escapeHeading(text: string): string {
  return escapeInline(text.replace(/\s+/g, ' ').trim()).replace(/#/g, '\\#');
}

/** An http(s) link destination, or null so the caller prints no link at all. */
function safeHref(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    // `javascript:` and other schemes never become links.
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function link(label: string, href: string): string {
  // Angle brackets let a URL contain parentheses; URL.href never contains `<` or `>`.
  return `[${label}](<${href}>)`;
}

/** `2026-12-06 15:30 UTC` */
function formatUtc(date: Date | string): string {
  const iso = typeof date === 'string' ? date : date.toISOString();
  return `${iso.slice(0, 16).replace('T', ' ')} UTC`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function describeRun(run: ExportedRun | null): string {
  if (!run) return 'No ingestion has been run yet.';
  if (run.status === 'RUNNING') return `In progress (started ${formatUtc(run.startedAt)}).`;

  const when = formatUtc(run.completedAt ?? run.startedAt);
  const reason = run.errorCode ? INGESTION_REASONS[run.errorCode] : null;
  if (run.status === 'FAILED') {
    return `Failed on ${when}${reason ? `: ${reason}` : ''}.`;
  }
  const counts = `${plural(run.reviewCount, 'review')} saved, ${run.skippedCount} skipped`;
  // A SUCCEEDED run with an error code kept the reviews it got before a later page failed.
  return reason
    ? `Partially succeeded on ${when}, ${counts}. It stopped early because ${reason}.`
    : `Succeeded on ${when}, ${counts}.`;
}

/** `★★★★☆ 4/5`; the stars round, the number keeps a fractional rating exact. */
function formatRating(rating: number | null): string {
  if (rating === null) return 'Rating unavailable';
  const filled = Math.min(5, Math.max(0, Math.round(rating)));
  return `${'★'.repeat(filled)}${'☆'.repeat(5 - filled)} ${rating}/5`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-01-15` (or a longer ISO string) becomes `Jan 15, 2026`; anything else stays as stored. */
function formatReviewDate(publishedAt: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(publishedAt);
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined;
  return match && month ? `${month} ${Number(match[3])}, ${match[1]}` : escapeHeading(publishedAt);
}

/**
 * One supporting review: a byline (rating, reviewer, date, link) and then
 * the quoted excerpt, so a reader can scan ratings down the list.
 */
function renderEvidence(evidence: QaHistoryEntry['evidence'][number]): string[] {
  const byline = [`**${formatRating(evidence.rating)}**`];
  if (evidence.reviewerName) byline.push(escapeHeading(evidence.reviewerName));
  if (evidence.publishedAt) byline.push(formatReviewDate(evidence.publishedAt));
  const href = safeHref(evidence.reviewUrl);
  if (href) byline.push(link('View review', href));

  const excerpt = escapeBlock(evidence.excerpt);
  if (evidence.excerptTruncated) excerpt[excerpt.length - 1] += ' …';

  const lines = [byline.join(' · '), '', ...excerpt.map((line) => (line ? `> ${line}` : '>'))];
  if (!evidence.quoteVerified) {
    // The model's quote wasn't in the review, so qa-evidence kept the review's opening.
    lines.push('', '_Shows the opening of the review; the quoted passage could not be matched._');
  }
  return lines;
}

function renderExchange(entry: QaHistoryEntry, number: number): string[] {
  const lines = [
    `### ${number}. ${escapeHeading(entry.question)}`,
    '',
    `_Asked ${formatUtc(entry.createdAt)} · ${OUTCOME_LABELS[entry.outcome]}_`,
    '',
    ...escapeBlock(entry.answer),
  ];
  if (entry.context.truncated) {
    lines.push('', `_Based on ${entry.context.reviewsUsed} of ${entry.reviewCount} reviews._`);
  }
  if (entry.evidence.length > 0) {
    lines.push('', `#### Supporting reviews (${entry.evidence.length})`);
    entry.evidence.forEach((evidence, index) => {
      // A divider between reviews; the headings already separate one question from the next.
      if (index > 0) lines.push('', '---');
      lines.push('', ...renderEvidence(evidence));
    });
  }
  return lines;
}

/**
 * A human-readable Markdown report of one saved analysis (S3-018, S3-BR-028):
 * source, dataset and ingestion summary, then every saved question with its
 * answer and verified supporting reviews. Holds no owner or internal IDs
 * (S3-BR-030); everything in it comes from the owner's persisted data.
 */
export function analysisToMarkdown(analysis: AnalysisExport): string {
  const { metadata, dataset, history } = analysis;
  const sourceHref = safeHref(metadata.sourceUrl);
  const source = sourceHref
    ? `${metadata.platform}, ${link('open place', sourceHref)}`
    : metadata.platform;

  const lines = [
    `# ${escapeHeading(metadata.analysisName)}`,
    '',
    'ReviewLens analysis export.',
    '',
    `- **Source:** ${source}`,
    `- **Analysis created:** ${formatUtc(analysis.analysisCreatedAt)}`,
    `- **Exported:** ${formatUtc(metadata.exportedAt)}`,
    '',
    '## Review dataset',
    '',
    `- **Reviews:** ${dataset.reviewCount} (each review counted once, even if ingested again)`,
    `- **Average rating:** ${
      dataset.averageRating === null ? 'none yet' : `${dataset.averageRating.toFixed(1)} out of 5`
    }`,
    `- **Latest ingestion:** ${describeRun(analysis.latestRun)}`,
    '',
    '## Questions and answers',
    '',
  ];

  if (history.length === 0) {
    lines.push('_No questions have been asked about this analysis yet._');
  } else {
    history.forEach((entry, index) => {
      // No rule here: `---` is the divider between reviews, so it would blur the two.
      if (index > 0) lines.push('', '');
      lines.push(...renderExchange(entry, index + 1));
    });
  }
  return `${lines.join('\n')}\n`;
}
