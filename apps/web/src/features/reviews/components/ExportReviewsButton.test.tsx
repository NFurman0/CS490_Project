import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../lib/api-client';
import { ExportReviewsButton } from './ExportReviewsButton';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), download: vi.fn() }));
const reviewsApi = vi.hoisted(() => ({ exportReviewsCsv: vi.fn() }));
const files = vi.hoisted(() => ({ saveFile: vi.fn() }));

vi.mock('../../../lib/api-context', () => ({ useApi: () => api }));
vi.mock('../api', () => reviewsApi);
vi.mock('../../../lib/save-file', () => files);

const csv = new Blob(['rating\r\n'], { type: 'text/csv' });

describe('ExportReviewsButton', () => {
  beforeEach(() => {
    reviewsApi.exportReviewsCsv.mockReset();
    files.saveFile.mockReset();
  });

  it("exports the active target's reviews and saves them under the server's name", async () => {
    reviewsApi.exportReviewsCsv.mockResolvedValue({
      blob: csv,
      fileName: 'cafe-a-reviews-2026-12-06.csv',
    });
    render(<ExportReviewsButton targetId="target-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Export all reviews (CSV)' }));

    expect(await screen.findByRole('button', { name: 'Export all reviews (CSV)' })).toBeEnabled();
    expect(reviewsApi.exportReviewsCsv).toHaveBeenCalledWith(api, 'target-1');
    expect(files.saveFile).toHaveBeenCalledWith(csv, 'cafe-a-reviews-2026-12-06.csv');
  });

  it('falls back to a ReviewLens name when the server sends none', async () => {
    reviewsApi.exportReviewsCsv.mockResolvedValue({ blob: csv, fileName: null });
    render(<ExportReviewsButton targetId="target-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Export all reviews (CSV)' }));

    await screen.findByRole('button', { name: 'Export all reviews (CSV)' });
    expect(files.saveFile).toHaveBeenCalledWith(csv, 'reviewlens-reviews.csv');
  });

  it('disables itself while the file is prepared', async () => {
    let finish!: (value: unknown) => void;
    reviewsApi.exportReviewsCsv.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<ExportReviewsButton targetId="target-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Export all reviews (CSV)' }));

    expect(screen.getByRole('button', { name: 'Preparing CSV…' })).toBeDisabled();
    finish({ blob: csv, fileName: 'x.csv' });
    expect(await screen.findByRole('button', { name: 'Export all reviews (CSV)' })).toBeEnabled();
  });

  it('shows a safe error and saves nothing when the export fails', async () => {
    reviewsApi.exportReviewsCsv.mockRejectedValue(
      new ApiError(404, 'This analysis could not be found.'),
    );
    render(<ExportReviewsButton targetId="target-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Export all reviews (CSV)' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This analysis could not be found.');
    expect(files.saveFile).not.toHaveBeenCalled();
  });

  it('is an icon whose accessible name matches its tooltip', () => {
    render(<ExportReviewsButton targetId="target-1" />);

    const button = screen.getByRole('button', { name: 'Export all reviews (CSV)' });
    expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    // The tooltip is visual only, so screen readers do not hear the label twice.
    const tooltip = button.querySelector('.icon-tooltip');
    expect(tooltip).toHaveTextContent('Export all reviews (CSV)');
    expect(tooltip).toHaveAttribute('aria-hidden', 'true');
  });
});
