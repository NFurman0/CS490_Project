import { useState } from 'react';
import { ApiError } from '../../../lib/api-client';
import { useApi } from '../../../lib/api-context';
import { FALLBACK_MESSAGE } from '../../../lib/errors';
import { saveFile } from '../../../lib/save-file';
import { exportReviewsCsv } from '../api';

interface ExportReviewsButtonProps {
  targetId: string;
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" width="1.25em" height="1.25em" aria-hidden="true" focusable="false">
      <path
        d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Icon button that downloads the active analysis's whole current review
 * dataset as CSV. The label shows as a tooltip on hover and focus,
 * and is the button's accessible name.
 */
export function ExportReviewsButton({ targetId }: ExportReviewsButtonProps) {
  const client = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = busy ? 'Preparing CSV…' : 'Export all reviews (CSV)';

  async function exportCsv() {
    setBusy(true);
    setError(null);
    try {
      const { blob, fileName } = await exportReviewsCsv(client, targetId);
      // The server names the file (S3-BR-029); this is only a safety net.
      saveFile(blob, fileName ?? 'reviewlens-reviews.csv');
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : FALLBACK_MESSAGE);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="review-export">
      <button
        className="icon-button"
        type="button"
        aria-label={label}
        aria-busy={busy}
        disabled={busy}
        onClick={exportCsv}
      >
        <DownloadIcon />
        {/* Visual only: the aria-label already gives screen readers this text. */}
        <span className="icon-tooltip" aria-hidden="true">
          {label}
        </span>
      </button>
      {error && (
        <p className="review-export-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
