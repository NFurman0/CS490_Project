import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../lib/api-client';
import { ExportAnalysisButton } from './ExportAnalysisButton';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), download: vi.fn() }));
const files = vi.hoisted(() => ({ saveFile: vi.fn() }));

vi.mock('../../../lib/api-context', () => ({ useApi: () => api }));
vi.mock('../../../lib/save-file', () => files);

const markdown = new Blob(['# Cafe A\n'], { type: 'text/markdown' });
const LABEL = 'Export analysis (Markdown)';

describe('ExportAnalysisButton', () => {
  beforeEach(() => {
    api.download.mockReset();
    files.saveFile.mockReset();
  });

  it("downloads the active analysis's report and saves it under the server's name", async () => {
    api.download.mockResolvedValue({ blob: markdown, fileName: 'cafe-a-analysis-2026-12-06.md' });
    render(<ExportAnalysisButton targetId="target 1" />);

    fireEvent.click(screen.getByRole('button', { name: LABEL }));

    expect(await screen.findByRole('button', { name: LABEL })).toBeEnabled();
    expect(api.download).toHaveBeenCalledWith('/api/analysis-targets/target%201/export');
    expect(files.saveFile).toHaveBeenCalledWith(markdown, 'cafe-a-analysis-2026-12-06.md');
  });

  it('falls back to a ReviewLens name when the server sends none', async () => {
    api.download.mockResolvedValue({ blob: markdown, fileName: null });
    render(<ExportAnalysisButton targetId="target-1" />);

    fireEvent.click(screen.getByRole('button', { name: LABEL }));

    await screen.findByRole('button', { name: LABEL });
    expect(files.saveFile).toHaveBeenCalledWith(markdown, 'reviewlens-analysis.md');
  });

  it('shows a safe error and saves nothing when the export fails', async () => {
    api.download.mockRejectedValue(new ApiError(404, 'This analysis could not be found.'));
    render(<ExportAnalysisButton targetId="target-1" />);

    fireEvent.click(screen.getByRole('button', { name: LABEL }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This analysis could not be found.');
    expect(files.saveFile).not.toHaveBeenCalled();
  });
});
