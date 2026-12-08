import { ExportFileButton } from '../../../components/ui/ExportFileButton';
import { useApi } from '../../../lib/api-context';
import { exportReviewsCsv } from '../api';

interface ExportReviewsButtonProps {
  targetId: string;
}

/** Downloads the active analysis's whole current review dataset as CSV. */
export function ExportReviewsButton({ targetId }: ExportReviewsButtonProps) {
  const client = useApi();
  return (
    <ExportFileButton
      label="Export all reviews (CSV)"
      busyLabel="Preparing CSV…"
      fallbackFileName="reviewlens-reviews.csv"
      download={() => exportReviewsCsv(client, targetId)}
    />
  );
}
