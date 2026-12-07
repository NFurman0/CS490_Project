import { describe, expect, it } from 'vitest';
import { exportFileName, exportMetadata } from './export-files.js';

const exportedAt = new Date('2026-12-06T15:30:00.000Z');

describe('exportFileName', () => {
  it.each([
    ['Blue Bottle Mint Plaza', 'reviews', 'blue-bottle-mint-plaza-reviews-2026-12-06.csv'],
    ['Blue Bottle Mint Plaza', 'analysis', 'blue-bottle-mint-plaza-analysis-2026-12-06.md'],
    ['Café Olé — Downtown!', 'reviews', 'cafe-ole-downtown-reviews-2026-12-06.csv'],
    ['  ../../etc/passwd  ', 'reviews', 'etc-passwd-reviews-2026-12-06.csv'],
    ['☕☕☕', 'analysis', 'analysis-analysis-2026-12-06.md'],
  ] as const)('names %j (%s) as %s', (name, kind, expected) => {
    expect(exportFileName(name, kind, exportedAt)).toBe(expected);
  });

  it('dates the file in UTC', () => {
    // 11:30 pm in New York is already the next day in UTC.
    const lateEvening = new Date('2026-12-06T23:30:00-05:00');
    expect(exportFileName('Cafe A', 'reviews', lateEvening)).toBe('cafe-a-reviews-2026-12-07.csv');
  });

  it('keeps long names to a readable length', () => {
    const fileName = exportFileName('a very long place name '.repeat(10), 'reviews', exportedAt);
    expect(fileName.length).toBeLessThanOrEqual(83);
    expect(fileName).toMatch(/^[a-z0-9-]+[a-z0-9]-reviews-\d{4}-\d{2}-\d{2}\.csv$/);
  });
});

describe('exportMetadata', () => {
  it('describes the analysis source and export time, without owner or internal IDs', () => {
    const target = {
      id: 'internal-target-id',
      ownerId: 'internal-owner-id',
      name: 'Blue Bottle Mint Plaza',
      platform: 'GOOGLE_MAPS' as const,
      sourceUrl: 'https://maps.google.com/?cid=123',
    };

    const metadata = exportMetadata(target, exportedAt);

    expect(metadata).toEqual({
      analysisName: 'Blue Bottle Mint Plaza',
      platform: 'Google Maps',
      sourceUrl: 'https://maps.google.com/?cid=123',
      exportedAt: '2026-12-06T15:30:00.000Z',
    });
    expect(JSON.stringify(metadata)).not.toMatch(/internal-/);
  });
});
