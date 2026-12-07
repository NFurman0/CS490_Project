import type { Review } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { BOM, reviewsCsvFileName, reviewsToCsv } from './review-csv.js';

const HEADER = 'rating,review_text,published_at,reviewer_name,source_review_id,review_url';

function row(overrides: Partial<Review> = {}): Review {
  return {
    id: 'internal-id',
    targetId: 'target-1',
    sourceReviewId: 'src-1',
    text: 'Great coffee',
    rating: 5,
    reviewerName: 'Ana',
    publishedAt: '2026-01-15',
    reviewUrl: 'https://www.google.com/maps/reviews/1',
    metadata: { private: 'not exported' },
    createdAt: new Date('2026-11-21T12:00:00Z'),
    ...overrides,
  } as Review;
}

/** The CSV body without its byte-order mark, split into lines. */
function lines(csv: string): string[] {
  return csv.slice(1).split('\r\n');
}

describe('reviewsToCsv', () => {
  it('writes a UTF-8 BOM, a header and one CRLF-terminated line per review', () => {
    const csv = reviewsToCsv([row()]);

    expect(csv.startsWith(BOM)).toBe(true);
    expect(lines(csv)).toEqual([
      HEADER,
      '5,Great coffee,2026-01-15,Ana,src-1,https://www.google.com/maps/reviews/1',
      '',
    ]);
  });

  it('writes only the header for an empty dataset', () => {
    expect(lines(reviewsToCsv([]))).toEqual([HEADER, '']);
  });

  it('leaves missing values empty instead of inventing them', () => {
    const csv = reviewsToCsv([
      row({ reviewerName: null, publishedAt: null, sourceReviewId: null, reviewUrl: null }),
    ]);
    expect(lines(csv)[1]).toBe('5,Great coffee,,,,');
  });

  it('keeps fractional ratings and the source date string as stored', () => {
    const csv = reviewsToCsv([row({ rating: 4.5, publishedAt: '2026-01-15T23:30:00-05:00' })]);
    expect(lines(csv)[1]).toMatch(/^4\.5,Great coffee,2026-01-15T23:30:00-05:00,/);
  });

  it('quotes cells with commas, quotes and line breaks', () => {
    const csv = reviewsToCsv([row({ text: 'Good, "strong"\r\nespresso', reviewerName: 'Lee, J' })]);
    expect(csv).toContain('5,"Good, ""strong""\r\nespresso",2026-01-15,"Lee, J",');
  });

  it.each(['=HYPERLINK("http://evil")', '+1+1', '-2+3', '@SUM(A1)'])(
    'stops %s from running as a spreadsheet formula',
    (text) => {
      const [, line] = lines(reviewsToCsv([row({ text, reviewerName: text })]));
      expect(line).not.toMatch(/^5,[=+\-@]/);
      expect(line).toContain(`'${text.replaceAll('"', '""')}`);
    },
  );

  it('never exports metadata or internal IDs', () => {
    const csv = reviewsToCsv([row()]);
    expect(csv).not.toContain('not exported');
    expect(csv).not.toContain('internal-id');
    expect(csv).not.toContain('target-1');
  });
});

describe('reviewsCsvFileName', () => {
  it.each([
    ['Blue Bottle Mint Plaza', 'blue-bottle-mint-plaza-reviews.csv'],
    ['Café Olé — Downtown!', 'cafe-ole-downtown-reviews.csv'],
    ['  ../../etc/passwd  ', 'etc-passwd-reviews.csv'],
    ['☕☕☕', 'analysis-reviews.csv'],
  ])('names %j as %s', (name, expected) => {
    expect(reviewsCsvFileName(name)).toBe(expected);
  });

  it('keeps long names to a readable length', () => {
    const fileName = reviewsCsvFileName('a very long place name '.repeat(10));
    expect(fileName.length).toBeLessThanOrEqual(72);
    expect(fileName).toMatch(/^[a-z0-9-]+[a-z0-9]-reviews\.csv$/);
  });
});
