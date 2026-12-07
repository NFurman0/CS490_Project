import { fireEvent, render, screen, within } from '@testing-library/react';
import type { DatasetReview, ReviewDatasetFilters, ReviewDatasetPage } from '@reviewlens/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../lib/api-client';
import { ReviewBrowser } from './ReviewBrowser';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
const dataset = vi.hoisted(() => ({ get: vi.fn(), export: vi.fn() }));

vi.mock('../../../lib/api-context', () => ({ useApi: () => api }));
vi.mock('../api', () => ({ getReviewDataset: dataset.get, exportReviewsCsv: dataset.export }));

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

function pageOf(
  page: number,
  reviews: DatasetReview[],
  totalCount: number,
  filtered: { filters: ReviewDatasetFilters; unfilteredCount: number } = {
    filters: {},
    unfilteredCount: totalCount,
  },
): ReviewDatasetPage {
  return {
    target,
    reviews,
    page,
    pageSize: 2,
    totalCount,
    totalPages: Math.ceil(totalCount / 2),
    ...filtered,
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
    expect(dataset.get).toHaveBeenCalledWith(api, target.id, 1, {});
  });

  it('labels a review whose source text was edited without labeling its unchanged neighbor', async () => {
    dataset.get.mockResolvedValue(pageOf(1, [review(1, { wasEdited: true }), review(2)], 2));
    renderBrowser();
    const list = await screen.findByRole('list', { name: 'All saved reviews' });
    const items = within(list).getAllByRole('listitem');
    expect(within(items[0]!).getByText('This review has been edited')).toBeInTheDocument();
    expect(
      within(items[0]!).getByText('This review has been edited').querySelector('svg'),
    ).toHaveAttribute('aria-hidden', 'true');
    expect(within(items[1]!).queryByText('This review has been edited')).not.toBeInTheDocument();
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
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 2, {});

    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Review number 1')).toBeInTheDocument();
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 1, {});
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
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 1, {});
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
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 1, {});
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
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 2, {});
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

describe('ReviewBrowser filters', () => {
  const toggle = () => screen.getByRole('button', { name: /^Filters/ });
  const panel = () => screen.getByRole('form', { name: 'Filter reviews' });
  const choose = (label: string, value: string) =>
    fireEvent.change(within(panel()).getByLabelText(label), { target: { value } });
  const clickInPanel = (name: string) =>
    fireEvent.click(within(panel()).getByRole('button', { name }));
  const chips = () => screen.queryByRole('list', { name: 'Active filters' });

  beforeEach(() => {
    dataset.get.mockReset();
  });

  it('keeps the filters behind a collapsed Filters button until opened', async () => {
    dataset.get.mockResolvedValue(pageOf(1, [review(1), review(2)], 6));
    renderBrowser();
    await screen.findByText('Showing 1–2 of 6 reviews');

    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('form', { name: 'Filter reviews' })).not.toBeInTheDocument();
    expect(chips()).not.toBeInTheDocument();

    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    expect(within(panel()).getByLabelText('Minimum')).toHaveValue('');
  });

  it('shows pending selections without changing results until Apply', async () => {
    dataset.get.mockResolvedValue(pageOf(1, [review(1), review(2)], 6));
    renderBrowser();
    await screen.findByText('Showing 1–2 of 6 reviews');

    fireEvent.click(toggle());
    choose('Minimum', '4');

    expect(within(panel()).getByLabelText('Minimum')).toHaveValue('4');
    expect(chips()).not.toBeInTheDocument();
    expect(dataset.get).toHaveBeenCalledTimes(1);
  });

  it('applies rating and date filters from page 1 and shows them as chips', async () => {
    const applied = { minRating: 4, maxRating: 5, startDate: '2026-01-01', endDate: '2026-03-31' };
    dataset.get
      .mockResolvedValueOnce(pageOf(1, [review(1), review(2)], 6))
      .mockResolvedValueOnce(pageOf(2, [review(3), review(4)], 6))
      .mockResolvedValueOnce(
        pageOf(1, [review(5, { rating: 5 })], 1, { filters: applied, unfilteredCount: 6 }),
      );
    renderBrowser();
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByText('Review number 3');

    fireEvent.click(toggle());
    choose('Minimum', '4');
    choose('Maximum', '5');
    choose('From', '2026-01-01');
    choose('To', '2026-03-31');
    clickInPanel('Apply');

    expect(await screen.findByText('Review number 5')).toBeInTheDocument();
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 1, applied);
    expect(screen.getByText('Showing 1–1 of 1 matching review (6 in total)')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Filter reviews' })).not.toBeInTheDocument();
    expect(toggle()).toHaveAccessibleName('Filters, 2 active');
    expect(toggle()).toHaveFocus();
    const active = within(chips()!);
    expect(active.getByText('4–5 stars')).toBeInTheDocument();
    expect(active.getByText('Jan 1, 2026 – Mar 31, 2026')).toBeInTheDocument();
  });

  it('pages through the filtered results with the filters kept', async () => {
    const applied = { maxRating: 2 };
    dataset.get
      .mockResolvedValueOnce(pageOf(1, [review(1), review(2)], 9))
      .mockResolvedValueOnce(
        pageOf(1, [review(1), review(2)], 3, { filters: applied, unfilteredCount: 9 }),
      )
      .mockResolvedValueOnce(pageOf(2, [review(3)], 3, { filters: applied, unfilteredCount: 9 }));
    renderBrowser();
    await screen.findByText('Showing 1–2 of 9 reviews');

    fireEvent.click(toggle());
    choose('Maximum', '2');
    clickInPanel('Apply');
    await screen.findByText('Page 1 of 2');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    expect(await screen.findByText('Review number 3')).toBeInTheDocument();
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 2, applied);
  });

  it('cancels pending changes, by button or Escape, without a new request', async () => {
    dataset.get.mockResolvedValue(pageOf(1, [review(1)], 1));
    renderBrowser();
    await screen.findByText('Review number 1');

    fireEvent.click(toggle());
    choose('Minimum', '3');
    choose('From', '2026-05-01');
    clickInPanel('Cancel');
    expect(screen.queryByRole('form', { name: 'Filter reviews' })).not.toBeInTheDocument();
    expect(toggle()).toHaveFocus();

    fireEvent.click(toggle());
    expect(within(panel()).getByLabelText('Minimum')).toHaveValue('');
    expect(within(panel()).getByLabelText('From')).toHaveValue('');
    choose('Maximum', '2');
    fireEvent.keyDown(within(panel()).getByLabelText('Maximum'), { key: 'Escape' });

    expect(screen.queryByRole('form', { name: 'Filter reviews' })).not.toBeInTheDocument();
    expect(chips()).not.toBeInTheDocument();
    expect(dataset.get).toHaveBeenCalledTimes(1);
  });

  it('removes one filter from its chip and keeps the others', async () => {
    const both = { minRating: 4, startDate: '2026-01-01' };
    dataset.get
      .mockResolvedValueOnce(pageOf(1, [review(1), review(2)], 6))
      .mockResolvedValueOnce(pageOf(1, [review(1)], 1, { filters: both, unfilteredCount: 6 }))
      .mockResolvedValueOnce(
        pageOf(1, [review(1)], 2, { filters: { startDate: '2026-01-01' }, unfilteredCount: 6 }),
      );
    renderBrowser();
    await screen.findByText('Showing 1–2 of 6 reviews');

    fireEvent.click(toggle());
    choose('Minimum', '4');
    choose('From', '2026-01-01');
    clickInPanel('Apply');
    fireEvent.click(await screen.findByRole('button', { name: 'Remove filter: 4+ stars' }));

    expect(await screen.findByText('Showing 1–1 of 2 matching reviews (6 in total)')).toBeVisible();
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 1, {
      minRating: undefined,
      maxRating: undefined,
      startDate: '2026-01-01',
    });
    expect(within(chips()!).queryByText('4+ stars')).not.toBeInTheDocument();
    expect(within(chips()!).getByText('From Jan 1, 2026')).toBeInTheDocument();
  });

  it('clears all filters and returns to the complete dataset', async () => {
    const applied = { minRating: 5 };
    dataset.get
      .mockResolvedValueOnce(pageOf(1, [review(1), review(2)], 6))
      .mockResolvedValueOnce(pageOf(1, [review(1)], 1, { filters: applied, unfilteredCount: 6 }))
      .mockResolvedValueOnce(pageOf(1, [review(1), review(2)], 6));
    renderBrowser();
    await screen.findByText('Showing 1–2 of 6 reviews');

    fireEvent.click(toggle());
    choose('Minimum', '5');
    clickInPanel('Apply');
    await screen.findByText('Showing 1–1 of 1 matching review (6 in total)');
    fireEvent.click(within(chips()!).getByRole('button', { name: 'Clear all' }));

    expect(await screen.findByText('Showing 1–2 of 6 reviews')).toBeInTheDocument();
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 1, {});
    expect(chips()).not.toBeInTheDocument();
    expect(toggle()).toHaveAccessibleName('Filters');
  });

  it('says no reviews match, not that ingestion failed, and offers to clear', async () => {
    const applied = { startDate: '2030-01-01' };
    dataset.get
      .mockResolvedValueOnce(pageOf(1, [review(1)], 4))
      .mockResolvedValueOnce(pageOf(1, [], 0, { filters: applied, unfilteredCount: 4 }))
      .mockResolvedValueOnce(pageOf(1, [review(1)], 4));
    renderBrowser();
    await screen.findByText('Review number 1');

    fireEvent.click(toggle());
    choose('From', '2030-01-01');
    clickInPanel('Apply');

    expect(await screen.findByText('No reviews match the selected filters.')).toBeInTheDocument();
    expect(screen.getByText(/My coffee shop still has 4 saved reviews\./)).toBeInTheDocument();
    expect(screen.queryByText(/No saved reviews yet/)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(await screen.findByText('Review number 1')).toBeInTheDocument();
    expect(dataset.get).toHaveBeenLastCalledWith(api, target.id, 1, {});
  });

  it('blocks a backwards range with the API’s message and sends nothing', async () => {
    dataset.get.mockResolvedValue(pageOf(1, [review(1)], 1));
    renderBrowser();
    await screen.findByText('Review number 1');

    fireEvent.click(toggle());
    choose('Minimum', '5');
    choose('Maximum', '2');
    choose('From', '2026-12-31');
    choose('To', '2026-01-01');
    clickInPanel('Apply');

    expect(within(panel()).getByLabelText('Minimum')).toHaveAttribute('aria-invalid', 'true');
    expect(
      screen.getByText('Minimum rating cannot be higher than maximum rating.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Start date cannot be after end date.')).toBeInTheDocument();
    expect(dataset.get).toHaveBeenCalledTimes(1);
  });

  it('hides the filters when there are no saved reviews to filter', async () => {
    dataset.get.mockResolvedValue(pageOf(1, [], 0));
    renderBrowser();

    await screen.findByText(/No saved reviews yet/);
    expect(screen.queryByRole('button', { name: /^Filters/ })).not.toBeInTheDocument();
  });
});
