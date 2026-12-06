import { ExportFileButton } from '../../../components/ui/ExportFileButton';
import { useApi } from '../../../lib/api-context';
import { exportAnalysisMarkdown } from '../api';

interface ExportAnalysisButtonProps {
  targetId: string;
}

/** Downloads the saved analysis as a human-readable Markdown report. */
export function ExportAnalysisButton({ targetId }: ExportAnalysisButtonProps) {
  const client = useApi();
  return (
    <ExportFileButton
      label="Export analysis (Markdown)"
      busyLabel="Preparing Markdown…"
      fallbackFileName="reviewlens-analysis.md"
      download={() => exportAnalysisMarkdown(client, targetId)}
    />
  );
}
