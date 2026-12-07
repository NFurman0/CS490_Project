import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { QaEvidence } from '../api';
import { SupportingReviews } from './SupportingReviews';

function evidence(overrides: Partial<QaEvidence> = {}): QaEvidence {
  return {
    reviewId: 'r1',
    excerpt: 'The oat latte is excellent',
    excerptTruncated: false,
    rating: 5,
    reviewerName: 'Sam',
    publishedAt: '2026-10-01',
    reviewUrl: 'https://maps.google.com/review/r1',
    ...overrides,
  };
}

describe('SupportingReviews', () => {
  it('shows each excerpt with its rating, reviewer, date, and source link', () => {
    render(
      <SupportingReviews
        evidence={[
          evidence(),
          evidence({ reviewId: 'r2', excerpt: 'Wi-Fi drops', rating: 2, reviewerName: 'Ana' }),
        ]}
      />,
    );

    const items = within(screen.getByRole('region', { name: 'Supporting reviews' })).getAllByRole(
      'listitem',
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('“The oat latte is excellent”');
    expect(items[0]).toHaveTextContent('Sam · Oct 1, 2026');
    expect(within(items[0]!).getByLabelText('Rated 5 out of 5')).toBeInTheDocument();
    expect(within(items[0]!).getByRole('link', { name: 'View on Google Maps' })).toHaveAttribute(
      'href',
      'https://maps.google.com/review/r1',
    );
    expect(items[1]).toHaveTextContent('Ana');
  });

  it('marks a shortened excerpt and handles missing reviewer and date', () => {
    render(
      <SupportingReviews
        evidence={[evidence({ excerptTruncated: true, reviewerName: null, publishedAt: null })]}
      />,
    );

    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('“The oat latte is excellent …”');
    expect(item).toHaveTextContent('Anonymous reviewer');
  });

  it('does not present today’s rating as an original rating for a legacy answer', () => {
    render(<SupportingReviews evidence={[evidence({ rating: null })]} />);
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('The oat latte is excellent');
    expect(item).toHaveTextContent('Rating at answer time unavailable');
    expect(within(item).queryByLabelText(/Rated .* out of 5/)).not.toBeInTheDocument();
  });

  it.each(['javascript:alert(1)', 'http://maps.google.com/review/r1', 'not a url'])(
    'does not link an unsafe or non-https review URL (%s)',
    (reviewUrl) => {
      render(<SupportingReviews evidence={[evidence({ reviewUrl })]} />);

      expect(screen.queryByRole('link')).not.toBeInTheDocument();
    },
  );

  it('says so when no review could be matched to the answer', () => {
    render(<SupportingReviews evidence={[]} />);

    expect(screen.queryByRole('region', { name: 'Supporting reviews' })).not.toBeInTheDocument();
    expect(screen.getByText(/couldn’t match this answer to specific reviews/)).toBeInTheDocument();
  });
});
