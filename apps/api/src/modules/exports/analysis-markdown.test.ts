import type { QaHistoryEntry } from '@reviewlens/shared';
import { describe, expect, it } from 'vitest';
import { analysisToMarkdown, type AnalysisExport, type ExportedRun } from './analysis-markdown.js';

const run = (overrides: Partial<ExportedRun> = {}): ExportedRun => ({
  status: 'SUCCEEDED',
  errorCode: null,
  reviewCount: 50,
  skippedCount: 2,
  startedAt: new Date('2026-12-05T14:00:00Z'),
  completedAt: new Date('2026-12-05T14:02:00Z'),
  ...overrides,
});

const evidence = (
  overrides: Partial<QaHistoryEntry['evidence'][number]> = {},
): QaHistoryEntry['evidence'][number] => ({
  reviewId: '11111111-1111-4111-8111-111111111111',
  excerpt: 'The espresso was excellent',
  excerptTruncated: false,
  quoteVerified: true,
  rating: 5,
  reviewerName: 'Ana',
  publishedAt: '2026-01-15',
  reviewUrl: 'https://www.google.com/maps/reviews/1',
  ...overrides,
});

const entry = (overrides: Partial<QaHistoryEntry> = {}): QaHistoryEntry => ({
  id: '22222222-2222-4222-8222-222222222222',
  question: 'How is the coffee?',
  createdAt: '2026-12-05T16:00:00.000Z',
  target: { id: 'target-id', name: 'Blue Bottle', platform: 'GOOGLE_MAPS' },
  outcome: 'grounded_answer',
  answer: 'Reviewers praise the espresso.',
  reviewCount: 40,
  context: { reviewsUsed: 40, truncated: false },
  evidence: [evidence()],
  relevantReviews: [],
  ...overrides,
});

function analysis(overrides: Partial<AnalysisExport> = {}): AnalysisExport {
  return {
    metadata: {
      analysisName: 'Blue Bottle Mint Plaza',
      platform: 'Google Maps',
      sourceUrl: 'https://maps.google.com/?cid=123',
      exportedAt: '2026-12-06T15:30:00.000Z',
    },
    analysisCreatedAt: new Date('2026-11-20T10:00:00Z'),
    dataset: { reviewCount: 40, averageRating: 4.25 },
    latestRun: run(),
    history: [entry()],
    ...overrides,
  };
}

describe('analysisToMarkdown', () => {
  it('writes the name, source, dataset summary and each Q&A with its evidence', () => {
    const second = evidence({
      reviewId: '33333333-3333-4333-8333-333333333333',
      excerpt: 'Good coffee, slow line',
      rating: 3.5,
      reviewerName: 'Bo',
      publishedAt: '2026-02-03T09:00:00-05:00',
      reviewUrl: null,
    });
    const markdown = analysisToMarkdown(
      analysis({ history: [entry({ evidence: [evidence(), second] })] }),
    );

    expect(markdown).toBe(
      [
        '# Blue Bottle Mint Plaza',
        '',
        'ReviewLens analysis export.',
        '',
        '- **Source:** Google Maps, [open place](<https://maps.google.com/?cid=123>)',
        '- **Analysis created:** 2026-11-20 10:00 UTC',
        '- **Exported:** 2026-12-06 15:30 UTC',
        '',
        '## Review dataset',
        '',
        '- **Reviews:** 40 (each review counted once, even if ingested again)',
        '- **Average rating:** 4.3 out of 5',
        '- **Latest ingestion:** Succeeded on 2026-12-05 14:02 UTC, 50 reviews saved, 2 skipped.',
        '',
        '## Questions and answers',
        '',
        '### 1. How is the coffee?',
        '',
        '_Asked 2026-12-05 16:00 UTC · Answered from the reviews_',
        '',
        'Reviewers praise the espresso.',
        '',
        '#### Supporting reviews (2)',
        '',
        '**★★★★★ 5/5** · Ana · Jan 15, 2026 · [View review](<https://www.google.com/maps/reviews/1>)',
        '',
        '> The espresso was excellent',
        '',
        '---',
        '',
        '**★★★★☆ 3.5/5** · Bo · Feb 3, 2026',
        '',
        '> Good coffee, slow line',
        '',
      ].join('\n'),
    );
  });

  it('says so when no question has been asked and nothing was ingested', () => {
    const markdown = analysisToMarkdown(
      analysis({
        history: [],
        latestRun: null,
        dataset: { reviewCount: 0, averageRating: null },
      }),
    );
    expect(markdown).toContain('- **Average rating:** none yet');
    expect(markdown).toContain('- **Latest ingestion:** No ingestion has been run yet.');
    expect(markdown).toContain('_No questions have been asked about this analysis yet._');
  });

  it.each([
    [run({ status: 'RUNNING', completedAt: null }), 'In progress (started 2026-12-05 14:00 UTC).'],
    [
      run({ status: 'FAILED', errorCode: 'PROVIDER_TIMEOUT', reviewCount: 0 }),
      'Failed on 2026-12-05 14:02 UTC: the review source timed out.',
    ],
    [
      run({ errorCode: 'PROVIDER_QUOTA_EXHAUSTED', reviewCount: 1, skippedCount: 0 }),
      'Partially succeeded on 2026-12-05 14:02 UTC, 1 review saved, 0 skipped. It stopped early because the review service’s search limit was reached.',
    ],
  ])('describes the latest ingestion run', (latestRun, expected) => {
    expect(analysisToMarkdown(analysis({ latestRun }))).toContain(
      `- **Latest ingestion:** ${expected}`,
    );
  });

  it('numbers questions oldest first and separates them', () => {
    const markdown = analysisToMarkdown(
      analysis({
        history: [
          entry({ question: 'First?' }),
          entry({ question: 'Second?', outcome: 'out_of_scope_refusal', evidence: [] }),
        ],
      }),
    );
    expect(markdown.indexOf('### 1. First?')).toBeLessThan(markdown.indexOf('### 2. Second?'));
    // `---` only divides reviews; one review each means no rule anywhere.
    expect(markdown).not.toContain('\n---\n');
    expect(markdown).toContain(
      '_Asked 2026-12-05 16:00 UTC · Not answered: outside what ReviewLens answers from reviews_',
    );
  });

  it('notes a trimmed context, a truncated excerpt and an unmatched quote', () => {
    const markdown = analysisToMarkdown(
      analysis({
        history: [
          entry({
            context: { reviewsUsed: 120, truncated: true },
            reviewCount: 300,
            evidence: [evidence({ excerptTruncated: true, quoteVerified: false })],
          }),
        ],
      }),
    );
    expect(markdown).toContain('_Based on 120 of 300 reviews._');
    expect(markdown).toContain('> The espresso was excellent …');
    expect(markdown).toContain(
      '\n_Shows the opening of the review; the quoted passage could not be matched._\n',
    );
  });

  it('leaves out attribution parts and links that are missing or unsafe', () => {
    const markdown = analysisToMarkdown(
      analysis({
        metadata: { ...analysis().metadata, sourceUrl: 'javascript:alert(1)' },
        history: [
          entry({
            evidence: [
              evidence({ reviewerName: null, publishedAt: null, reviewUrl: 'javascript:alert(1)' }),
            ],
          }),
        ],
      }),
    );
    expect(markdown).toContain('- **Source:** Google Maps\n');
    expect(markdown).toContain('\n**★★★★★ 5/5**\n');
    expect(markdown).not.toContain('javascript:');
  });

  it('keeps user, model and review text literal instead of Markdown or HTML', () => {
    const markdown = analysisToMarkdown(
      analysis({
        metadata: { ...analysis().metadata, analysisName: 'Cafe # [1](http://x) <b>' },
        history: [
          entry({
            question: 'Is it *good*?\n# Injected heading',
            answer:
              '# Not a heading\n- not a list\n1. not a list\n<script>alert(1)</script>\n![img](http://x)',
            evidence: [
              evidence({ excerpt: '> not a quote\n[link](http://evil)', reviewerName: '**Bo**' }),
            ],
          }),
        ],
      }),
    );

    expect(markdown).toContain('# Cafe \\# \\[1\\](http://x) \\<b\\>\n');
    expect(markdown).toContain('### 1. Is it \\*good\\*? \\# Injected heading\n');
    expect(markdown).toContain(
      [
        '\\# Not a heading',
        '\\- not a list',
        '1\\. not a list',
        '\\<script\\>alert(1)\\</script\\>',
        '!\\[img\\](http://x)',
      ].join('\n'),
    );
    expect(markdown).toContain('> \\> not a quote\n> \\[link\\](http://evil)\n');
    expect(markdown).toContain('· \\*\\*Bo\\*\\* ·');
    // The only real headings are the ones the export writes.
    expect(markdown.match(/^#{1,6} /gm)).toEqual(['# ', '## ', '## ', '### ', '#### ']);
    // Hostile lines can't become extra review dividers either.
    expect(markdown).not.toMatch(/^---$/m);
  });

  it('holds no internal IDs', () => {
    const markdown = analysisToMarkdown(analysis());
    expect(markdown).not.toContain('target-id');
    expect(markdown).not.toContain('11111111-');
    expect(markdown).not.toContain('22222222-');
  });
});
