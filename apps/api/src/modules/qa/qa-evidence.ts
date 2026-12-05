import type { Review } from '@prisma/client';
import type { Logger } from '../../lib/logger.js';
import type { ParsedQaModelResponse } from './qa-model.js';

/**
 * Supporting evidence for grounded answers.
 *
 * The model only proposes evidence.  Nothing it says is shown as-is.
 * Each citation must name a review that was actually supplied
 * for this question (so it belongs to the active, owned target), and everything the
 * user sees comes from that persisted Review row:
 *
 *`excerpt` is always an exact substring of the persisted review text. A quote
 * the model copied (allowing case and whitespace differences) is located in the
 * stored text and taken from there; a quote that isn't in the review is discarded
 * and the review's opening is used instead. Quotations are never fabricated.
 *
 * rating, reviewer name, date, and URL come from the database, never the model.
 */

/** At most this many reviews are shown with an answer. */
export const MAX_EVIDENCE_ITEMS = 5;

/** Longest excerpt shown, in characters. Longer quotes and fallbacks are shortened. */
export const MAX_EXCERPT_LENGTH = 280;

export interface QaEvidence {
  /** The persisted Review ID, so the citation can be verified against stored data. */
  reviewId: string;
  /** Exact substring of the persisted review text. */
  excerpt: string;
  /** True when the excerpt is only part of a longer review. */
  excerptTruncated: boolean;
  /** True when the excerpt is the model's quote, found in the review. */
  quoteVerified: boolean;
  rating: number;
  reviewerName: string | null;
  publishedAt: string | null;
  reviewUrl: string | null;
}

type EvidenceRow = Pick<
  Review,
  'id' | 'text' | 'rating' | 'reviewerName' | 'publishedAt' | 'reviewUrl'
>;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Finds the quote in the review text, ignoring case and whitespace differences. */
function locateQuote(text: string, quote: string): string | null {
  const words = quote.split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const match = new RegExp(words.map(escapeRegExp).join('\\s+'), 'i').exec(text);
  return match ? match[0] : null;
}

/** Shortens text at a word boundary. The result is always a prefix of `text`. */
function shorten(text: string): { excerpt: string; truncated: boolean } {
  if (text.length <= MAX_EXCERPT_LENGTH) return { excerpt: text, truncated: false };
  const cut = text.slice(0, MAX_EXCERPT_LENGTH);
  const lastSpace = cut.lastIndexOf(' ');
  const excerpt = (lastSpace > MAX_EXCERPT_LENGTH / 2 ? cut.slice(0, lastSpace) : cut).trimEnd();
  return { excerpt, truncated: true };
}

/**
 * Turns the model's citations into verified evidence. `suppliedRows` must be
 * exactly the reviews sent to the model for this question.
 */
export function selectEvidence(
  response: Pick<ParsedQaModelResponse, 'outcome' | 'evidence'>,
  suppliedRows: readonly EvidenceRow[],
  logger?: Pick<Logger, 'warn'>,
  targetId?: string,
): QaEvidence[] {
  if (response.outcome !== 'grounded_answer') return [];

  const rowsById = new Map(suppliedRows.map((row) => [row.id, row]));
  const evidence: QaEvidence[] = [];
  const used = new Set<string>();
  let unknownIds = 0;
  let unverifiedQuotes = 0;

  for (const cited of response.evidence) {
    if (evidence.length === MAX_EVIDENCE_ITEMS) break;
    const row = rowsById.get(cited.reviewId);
    if (!row) {
      unknownIds += 1;
      continue;
    }
    if (used.has(row.id)) continue;
    used.add(row.id);

    const located = cited.quote ? locateQuote(row.text, cited.quote) : null;
    if (cited.quote && !located) unverifiedQuotes += 1;
    const { excerpt, truncated } = shorten((located ?? row.text).trim());

    evidence.push({
      reviewId: row.id,
      excerpt,
      excerptTruncated: truncated || (located !== null && located.trim() !== row.text.trim()),
      quoteVerified: located !== null,
      rating: row.rating,
      reviewerName: row.reviewerName,
      publishedAt: row.publishedAt,
      reviewUrl: row.reviewUrl,
    });
  }

  if (unknownIds > 0 || unverifiedQuotes > 0) {
    // Counts only: never log review text or the model's quotes.
    logger?.warn(
      { targetId, unknownIds, unverifiedQuotes, kept: evidence.length },
      'Q&A evidence citations did not all match the supplied reviews',
    );
  }
  return evidence;
}
