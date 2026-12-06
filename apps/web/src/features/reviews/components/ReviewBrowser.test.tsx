import { fireEvent, render, screen, within } from '@testing-library/react';
import type { DatasetReview, ReviewDatasetPage } from '@reviewlens/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../lib/api-client';
import { ReviewBrowser } from './ReviewBrowser';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
const dataset = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('../../../lib/api-context', () => ({ useApi: () => api }));
vi.mock('../api', () => ({ getReviewDataset: dataset.get }));

const target = { id: 'target-1', name: 'My coffee shop', platform: 'google_maps' as const };

function review(n: number, overrides: Partial<DatasetReview> = {}): DatasetReview {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    text: `Review number ${n}`,
    rating: 4,
    reviewerName: `Reviewer ${n}`,
    publishedAt: '2026-01-15',
    reviewUrl: `https://www.google.com/maps/reviews/${n}`,
    ...overrides,
  };
}

function pageOf(page: number, reviews: DatasetReview[], totalCount: number): ReviewDatasetPage {
  return {
    target,
    reviews,
    filters: {},
    page,
    pageSize: 2,
    totalCount,
    totalPages: Math.ceil(totalCount / 2),
    unfilteredCount: totalCount,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const renderBrowser = () => render(<ReviewBrowser targetId={target.id} targetName={target.name} />);

describe('ReviewBrowser', () => {
  beforeEach(() => {
    dataset.get.mockReset();
  });

  it('shows the first page with rating, text, reviewer, date and link for each review', async () => {
    dataset.get.mockResolvedValue(
      pageOf(1, [review(1, { rating: 5 }), review(2, { reviewerName: null })], 3),
    );
    renderBrowser();

    const list = await screen.findByRole('list', { name: 'All saved reviews' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Review number 1');
    expect(within(items[0]!).getByLabelText('Rated 5 out of 5')).toBeInTheDocument();
    expect(items[0]).toHaveTextContent('Reviewer 1');
    expect(items[0]).toHaveTextContent('Jan 15, 2026');
    expect(within(items[0]!).getByRole('link', { name: 'View on Google Maps' })).toHaveAttribute(
      'href',
      'https://www.google.com/maps/reviews/1',
    );
    expect(items[1]).toHaveTextContent('Anonymous reviewer');
    expect(screen.getByText('Showing 1–2 of 3 reviews')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    expect(dataset.get).toHaveBeenCalledWith(api, target.id, 1);
  });

  it('moves between pages and puts focus at the top of the new page', async () => {
    dataset.get
      .mockResolvedValueOnce(pageOf(1, [review(1), review(2)], 3))
      .mockResolvedValueOnce(pageOf(2, [review(3)], 3))
      .mockResolvedValueOnce(pageOf(1, [review(1), review(2)], 3));
    renderBrowser();

    const pages = await screen.findByRole('navigation', { name: 'Review pages' });
    expect(within(pages).getByRole('button', { name: 'Previous' })).toBeDisabled();
    fireEvent.click(within(pages).getByRole('button', { name: 'Next' }));

    expect(await screen.findByText('Review number 3')).toBeInTheDocument();
    expect(screen.queryByText('Review number 1')).not.toBeInTheDocument();
    expect(screen.getByText('Showing 3–3 of 3 reviews')).toBeInTheDocument();
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(screen.getByRole('heading', { name: 'All saved reviews' })).toHaveFocus();
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 2);

    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Review number 1')).toBeInTheDocument();
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 1);
  });

  it('keeps the current page visible and disables paging while the next page loads', async () => {
    const next = deferred<ReviewDatasetPage>();
    dataset.get
      .mockResolvedValueOnce(pageOf(1, [review(1), review(2)], 3))
      .mockReturnValueOnce(next.promise);
    renderBrowser();

    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    expect(screen.getByText('Review number 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();

    next.resolve(pageOf(2, [review(3)], 3));
    expect(await screen.findByText('Review number 3')).toBeInTheDocument();
  });

  it('hides paging when every review fits on one page', async () => {
    dataset.get.mockResolvedValue(pageOf(1, [review(1)], 1));
    renderBrowser();

    expect(await screen.findByText('Showing 1–1 of 1 review')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Review pages' })).not.toBeInTheDocument();
  });

  it('says there are no saved reviews for an empty dataset', async () => {
    dataset.get.mockResolvedValue(pageOf(1, [], 0));
    renderBrowser();

    expect(
      await screen.findByText(
        'No saved reviews yet. Start ingestion to collect reviews for My coffee shop.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('offers the first page when a requested page is past the end', async () => {
    dataset.get
      .mockResolvedValueOnce(pageOf(1, [review(1), review(2)], 4))
      .mockResolvedValueOnce(pageOf(2, [], 2))
      .mockResolvedValueOnce(pageOf(1, [review(1), review(2)], 2));
    renderBrowser();

    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Go to the first page' }));
    expect(await screen.findByText('Review number 1')).toBeInTheDocument();
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 1);
  });

  it('shows a safe error and retries the same page', async () => {
    dataset.get
      .mockRejectedValueOnce(new ApiError(503, 'ReviewLens is unavailable. Try again.'))
      .mockResolvedValueOnce(pageOf(1, [review(1)], 1));
    renderBrowser();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'ReviewLens is unavailable. Try again.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Review number 1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(dataset.get).toHaveBeenCalledTimes(2);
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 1);
  });

  it('retries a page that failed to load when the user asks for it again', async () => {
    dataset.get
      .mockResolvedValueOnce(pageOf(1, [review(1), review(2)], 3))
      .mockRejectedValueOnce(new ApiError(503, 'ReviewLens is unavailable. Try again.'))
      .mockResolvedValueOnce(pageOf(2, [review(3)], 3));
    renderBrowser();

    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    // The earlier page stays readable, and Next asks for the failed page again.
    expect(screen.getByText('Review number 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    expect(await screen.findByText('Review number 3')).toBeInTheDocument();
    expect(dataset.get).toHaveBeenCalledTimes(3);
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 2);
  });

  it('uses the generic message for an unexpected error', async () => {
    dataset.get.mockRejectedValue(new TypeError('boom'));
    renderBrowser();

    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveTextContent('boom');
  });

  it('renders review text as text, never as markup', async () => {
    dataset.get.mockResolvedValue(
      pageOf(
        1,
        [
          review(1, {
            text: '<img src=x onerror=alert(1)> tasty',
            reviewUrl: 'javascript:alert(1)',
          }),
        ],
        1,
      ),
    );
    const { container } = renderBrowser();

    expect(await screen.findByText('<img src=x onerror=alert(1)> tasty')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
