import { useState } from 'react';
import { ApiError, type DownloadedFile } from '../../lib/api-client';
import { FALLBACK_MESSAGE } from '../../lib/errors';
import { saveFile } from '../../lib/save-file';

interface ExportFileButtonProps {
  /** Tooltip and accessible name, e.g. "Export all reviews (CSV)". */
  label: string;
  busyLabel: string;
  /** Used only if the server sends no Content-Disposition name. */
  fallbackFileName: string;
  download: () => Promise<DownloadedFile>;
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
 * Icon button that downloads an export and hands it to the browser's save
 * flow. The label shows as a tooltip on hover and focus, and is the button's
 * accessible name. Failures show the API's safe message, never response text.
 */
export function ExportFileButton({
  label,
  busyLabel,
  fallbackFileName,
  download,
}: ExportFileButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentLabel = busy ? busyLabel : label;

  async function exportFile() {
    setBusy(true);
    setError(null);
    try {
      const { blob, fileName } = await download();
      // The server names the file (S3-BR-029); this is only a safety net.
      saveFile(blob, fileName ?? fallbackFileName);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : FALLBACK_MESSAGE);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="export-file">
      <button
        className="icon-button"
        type="button"
        aria-label={currentLabel}
        aria-busy={busy}
        disabled={busy}
        onClick={exportFile}
      >
        <DownloadIcon />
        {/* Visual only: the aria-label already gives screen readers this text. */}
        <span className="icon-tooltip" aria-hidden="true">
          {currentLabel}
        </span>
      </button>
      {error && (
        <p className="export-file-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
