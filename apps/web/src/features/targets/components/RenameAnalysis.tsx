import { analysisTargetNameSchema } from '@reviewlens/shared';
import { useState, type FormEvent } from 'react';
import { ApiError } from '../../../lib/api-client';
import { useApi } from '../../../lib/api-context';
import { FALLBACK_MESSAGE } from '../../../lib/errors';
import {
  ANALYSIS_TARGETS_CHANGED_EVENT,
  renameAnalysisTarget,
  type AnalysisTargetSummary,
} from '../api';

interface Props {
  target: AnalysisTargetSummary;
  onSaved: (target: AnalysisTargetSummary) => void;
}

export function RenameAnalysis({ target, onSaved }: Props) {
  const client = useApi();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (draft === null) {
    return (
      <button className="button" type="button" onClick={() => setDraft(target.name)}>
        Rename analysis
      </button>
    );
  }
  const parsed = analysisTargetNameSchema.safeParse(draft);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!parsed.success || saving) return;
    setSaving(true);
    setError('');
    try {
      const updated = await renameAnalysisTarget(client, target.id, parsed.data);
      onSaved(updated);
      window.dispatchEvent(new Event(ANALYSIS_TARGETS_CHANGED_EVENT));
      setDraft(null);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : FALLBACK_MESSAGE);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} aria-label="Rename analysis">
      <div className="form-field">
        <label htmlFor="analysis-name">Analysis name</label>
        <input
          id="analysis-name"
          className="form-input"
          value={draft}
          maxLength={200}
          disabled={saving}
          onChange={(event) => setDraft(event.target.value)}
          aria-invalid={!parsed.success}
          aria-describedby={parsed.success ? undefined : 'analysis-name-error'}
        />
        {!parsed.success && (
          <p className="field-error" id="analysis-name-error">
            {parsed.error.issues[0]?.message}
          </p>
        )}
      </div>
      {error && (
        <p className="form-error-summary" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button
          type="submit"
          className="button button-primary"
          disabled={!parsed.success || saving}
        >
          {saving ? 'Saving…' : 'Save name'}
        </button>
        <button
          type="button"
          className="button"
          disabled={saving}
          onClick={() => {
            setDraft(null);
            setError('');
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
