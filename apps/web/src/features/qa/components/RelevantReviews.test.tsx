import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { QaRelevantReview } from '../api';
import { RelevantReviews } from './RelevantReviews';

function relevant(id: string, overrides: Partial<QaRelevantReview> = {}): QaRelevantReview {
  return {
    reviewId: id,
    text: `Full text of review ${id}.`,
    rating: 4,
    reviewerName: `Reviewer ${id}`,
    publishedAt: '2026-10-01',
    reviewUrl: `https://maps.google.com/review/${id}`,
    cited: false,
    ...overrides,
  };
}

const reviews = [
  relevant('r1', { cited: true, text: 'Wi-Fi drops constantly; impossible to work here.' }),
  relevant('r2', { text: 'The Wi-Fi was slow all afternoon.', rating: 2 }),
  relevant('r3', { text: 'Lovely latte, but the Wi-Fi kept disconnecting.', reviewerName: null }),
];

describe('RelevantReviews', () => {
  it('starts collapsed, offering to show the full set', () => {
    render(<RelevantReviews reviews={reviews} quotedCount={1} />);

    const toggle = screen.getByRole('button', { name: 'Show all 3 relevant reviews' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('The Wi-Fi was slow all afternoon.')).not.toBeInTheDocument();
  });

  it('expands to every relevant review with full text and details, quoted ones marked', () => {
    render(<RelevantReviews reviews={reviews} quotedCount={1} />);

    fireEvent.click(screen.getByRole('button', { name: 'Show all 3 relevant reviews' }));

    const toggle = screen.getByRole('button', { name: 'Hide relevant reviews' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const list = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Quoted above');
    expect(items[0]).toHaveTextContent('Wi-Fi drops constantly; impossible to work here.');
    expect(items[1]).not.toHaveTextContent('Quoted above');
    expect(within(items[1]!).getByLabelText('Rated 2 out of 5')).toBeInTheDocument();
    expect(items[2]).toHaveTextContent('Anonymous reviewer');
    expect(within(items[2]!).getByRole('link', { name: 'View on Google Maps' })).toHaveAttribute(
      'href',
      'https://maps.google.com/review/r3',
    );
  });

  it('collapses again', () => {
    render(<RelevantReviews reviews={reviews} quotedCount={1} />);

    fireEvent.click(screen.getByRole('button', { name: 'Show all 3 relevant reviews' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide relevant reviews' }));

    expect(screen.getByRole('button', { name: 'Show all 3 relevant reviews' })).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });

  it('shows nothing when there is no larger set than the quoted reviews', () => {
    const { container } = render(<RelevantReviews reviews={reviews.slice(0, 2)} quotedCount={2} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing when no relevant reviews were identified', () => {
    const { container } = render(<RelevantReviews reviews={[]} quotedCount={0} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('uses singular wording for one review', () => {
    render(<RelevantReviews reviews={[relevant('r1')]} quotedCount={0} />);

    expect(screen.getByRole('button', { name: 'Show the 1 relevant review' })).toBeInTheDocument();
  });

  it('does not link an unsafe review URL', () => {
    render(
      <RelevantReviews
        reviews={[relevant('r1', { reviewUrl: 'javascript:alert(1)' })]}
        quotedCount={0}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Show the 1 relevant review' }));

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
