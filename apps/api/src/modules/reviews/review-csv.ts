import type { Review } from '@prisma/client';

/** Only fields the Review model really stores; metadata and internal IDs stay out. */
const COLUMNS = [
  ['rating', (r: Review) => r.rating],
  ['review_text', (r: Review) => r.text],
  ['published_at', (r: Review) => r.publishedAt],
  ['reviewer_name', (r: Review) => r.reviewerName],
  ['source_review_id', (r: Review) => r.sourceReviewId],
  ['review_url', (r: Review) => r.reviewUrl],
] as const;

/** Byte-order mark: tells Excel the file is UTF-8. */
export const BOM = String.fromCharCode(0xfeff);

// Spreadsheet apps run a cell that starts with one of these as a formula.
const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

function cell(value: string | number | null): string {
  // A missing value is an empty cell, never a made-up placeholder (S3-017).
  if (value === null) return '';
  if (typeof value === 'number') return String(value);
  // Review text is scraped, untrusted input: stop it running as a formula when
  // the file is opened in Excel or Sheets (OWASP CSV injection guidance).
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * RFC 4180 CSV of the given reviews, in the order given. The byte-order mark
 * lets Excel read UTF-8 (emoji, accented names) instead of guessing a codepage.
 */
export function reviewsToCsv(rows: readonly Review[]): string {
  const lines = [COLUMNS.map(([name]) => name).join(',')];
  for (const row of rows) {
    lines.push(COLUMNS.map(([, read]) => cell(read(row))).join(','));
  }
  return `${BOM}${lines.join('\r\n')}\r\n`;
}

/** `Blue Bottle — Mint Plaza` becomes `blue-bottle-mint-plaza-reviews.csv`. */
export function reviewsCsvFileName(analysisName: string): string {
  const slug = analysisName
    .normalize('NFKD')
    // NFKD splits "é" into "e" plus a combining mark; \p{M} drops the marks.
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '');
  return `${slug || 'analysis'}-reviews.csv`;
}
