import { describe, expect, it, vi } from 'vitest';
import { selectRelevantReviews } from './qa-relevant.js';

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
  row('r3', 'Friendly baristas, but the Wi-Fi is unreliable.', 3),
  row('r4', 'Parking is easy on weekdays.', 4),
];

const grounded = (relevantReviewIds: string[]) => ({
  outcome: 'grounded_answer' as const,
  relevantReviewIds,
});

const ids = (reviews: { reviewId: string }[]) => reviews.map((review) => review.reviewId);

describe('selectRelevantReviews', () => {
  it('returns the full persisted review for each relevant ID, never model text', () => {
    const [review] = selectRelevantReviews(grounded(['r2']), rows, []);

    expect(review).toEqual({
      reviewId: 'r2',
      text: 'Wi-Fi drops constantly; impossible to work here.',
      rating: 2,
      reviewerName: 'Reviewer r2',
      publishedAt: '2026-10-01',
      reviewUrl: 'https://maps.google.com/review/r2',
      cited: false,
    });
  });

  it('lists quoted evidence first and marks it as cited', () => {
    const relevant = selectRelevantReviews(grounded(['r2', 'r3', 'r1']), rows, [
      { reviewId: 'r1' },
    ]);

    expect(ids(relevant)).toEqual(['r1', 'r2', 'r3']);
    expect(relevant.map((review) => review.cited)).toEqual([true, false, false]);
  });

  it('includes quoted evidence even when the model left it out of the relevant list', () => {
    const relevant = selectRelevantReviews(grounded(['r3']), rows, [{ reviewId: 'r2' }]);

    expect(ids(relevant)).toEqual(['r2', 'r3']);
  });

  it('drops IDs not supplied for this question, logging only counts', () => {
    const warn = vi.fn();

    const relevant = selectRelevantReviews(
      grounded(['r2', 'review-of-another-user', 'invented-id']),
      rows,
      [],
      { warn },
      'target-1',
    );

    expect(ids(relevant)).toEqual(['r2']);
    expect(warn).toHaveBeenCalledWith(
      { targetId: 'target-1', unknownIds: 2, kept: 1 },
      expect.any(String),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('review-of-another-user');
  });

  it('lists each review once', () => {
    const relevant = selectRelevantReviews(grounded(['r2', 'r1', 'r2']), rows, [
      { reviewId: 'r1' },
    ]);

    expect(ids(relevant)).toEqual(['r1', 'r2']);
  });

  it.each(['insufficient_evidence', 'out_of_scope_refusal'] as const)(
    'returns nothing for %s, even if the model listed reviews',
    (outcome) => {
      expect(
        selectRelevantReviews({ outcome, relevantReviewIds: ['r1', 'r2'] }, rows, [
          { reviewId: 'r1' },
        ]),
      ).toEqual([]);
    },
  );

  it('returns nothing when no review was identified', () => {
    expect(selectRelevantReviews(grounded([]), rows, [])).toEqual([]);
  });
});
