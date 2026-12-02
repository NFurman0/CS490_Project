import { describe, expect, it, vi } from 'vitest';
import { MAX_EVIDENCE_ITEMS, MAX_EXCERPT_LENGTH, selectEvidence } from './qa-evidence.js';

function row(id: string, text: string, rating = 4) {
  return {
    id,
    text,
    rating,
    reviewerName: `Reviewer ${id}`,
    publishedAt: '2026-10-01',
    reviewUrl: `https://maps.google.com/review/${id}`,
  };
}

const rows = [
  row('r1', 'The oat latte is excellent and the staff are friendly.', 5),
  row('r2', 'Wi-Fi drops constantly; impossible to work here.', 2),
  row('r3', 'Customer service was slow when it got busy.', 3),
];

const grounded = (evidence: { reviewId: string; quote: string }[]) => ({
  outcome: 'grounded_answer' as const,
  evidence,
});

describe('selectEvidence', () => {
  it('keeps a verbatim quote and takes every other field from the persisted review', () => {
    const [item] = selectEvidence(
      grounded([{ reviewId: 'r1', quote: 'oat latte is excellent' }]),
      rows,
    );

    expect(item).toEqual({
      reviewId: 'r1',
      excerpt: 'oat latte is excellent',
      excerptTruncated: true,
      quoteVerified: true,
      rating: 5,
      reviewerName: 'Reviewer r1',
      publishedAt: '2026-10-01',
      reviewUrl: 'https://maps.google.com/review/r1',
    });
  });

  it('returns the persisted wording when the quote differs only in case or spacing', () => {
    const [item] = selectEvidence(
      grounded([{ reviewId: 'r2', quote: 'wi-fi   DROPS constantly' }]),
      rows,
    );

    expect(item!.excerpt).toBe('Wi-Fi drops constantly');
    expect(item!.quoteVerified).toBe(true);
  });

  it('never shows a fabricated quote: it falls back to the review text itself', () => {
    const [item] = selectEvidence(
      grounded([{ reviewId: 'r3', quote: 'the manager apologized and refunded us' }]),
      rows,
    );

    expect(item!.excerpt).toBe('Customer service was slow when it got busy.');
    expect(item!.excerpt).not.toContain('refunded');
    expect(item!.quoteVerified).toBe(false);
    expect(item!.excerptTruncated).toBe(false);
  });

  it('drops IDs that were not supplied for this question, such as another target or user', () => {
    const warn = vi.fn();

    const evidence = selectEvidence(
      grounded([
        { reviewId: 'r1', quote: 'friendly' },
        { reviewId: 'someone-elses-review', quote: 'secret phrase' },
      ]),
      rows,
      { warn },
      'target-1',
    );

    expect(evidence.map((item) => item.reviewId)).toEqual(['r1']);
    expect(warn).toHaveBeenCalledWith(
      { targetId: 'target-1', unknownIds: 1, unverifiedQuotes: 0, kept: 1 },
      expect.any(String),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret phrase');
  });

  it('shows each review once, in the order the model cited them', () => {
    const evidence = selectEvidence(
      grounded([
        { reviewId: 'r2', quote: 'Wi-Fi drops' },
        { reviewId: 'r1', quote: 'friendly' },
        { reviewId: 'r2', quote: 'impossible to work here' },
      ]),
      rows,
    );

    expect(evidence.map((item) => item.reviewId)).toEqual(['r2', 'r1']);
  });

  it(`shows at most ${MAX_EVIDENCE_ITEMS} reviews`, () => {
    const many = Array.from({ length: 8 }, (_, i) => row(`m${i}`, `Review ${i} text.`));

    const evidence = selectEvidence(
      grounded(many.map((r) => ({ reviewId: r.id, quote: '' }))),
      many,
    );

    expect(evidence).toHaveLength(MAX_EVIDENCE_ITEMS);
  });

  it('shortens a long review at a word boundary, keeping an exact prefix of the text', () => {
    const long = row('long', `${'great coffee '.repeat(40)}end.`);

    const [item] = selectEvidence(grounded([{ reviewId: 'long', quote: '' }]), [long]);

    expect(item!.excerpt.length).toBeLessThanOrEqual(MAX_EXCERPT_LENGTH);
    expect(long.text.startsWith(item!.excerpt)).toBe(true);
    expect(item!.excerpt.endsWith(' ')).toBe(false);
    expect(item!.excerptTruncated).toBe(true);
  });

  it.each(['insufficient_evidence', 'out_of_scope_refusal'] as const)(
    'returns no evidence for %s, even if the model cited reviews',
    (outcome) => {
      expect(
        selectEvidence({ outcome, evidence: [{ reviewId: 'r1', quote: 'friendly' }] }, rows),
      ).toEqual([]);
    },
  );

  it('treats regex characters in a quote as plain text', () => {
    const special = row('s', 'Price was $5.99 (a deal?) [really]');

    const [item] = selectEvidence(grounded([{ reviewId: 's', quote: '$5.99 (a deal?)' }]), [
      special,
    ]);

    expect(item!.excerpt).toBe('$5.99 (a deal?)');
  });
});
