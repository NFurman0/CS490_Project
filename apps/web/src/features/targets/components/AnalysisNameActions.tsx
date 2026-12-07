import { analysisTargetNameSchema } from '@reviewlens/shared';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../../../lib/api-client';
import { useApi } from '../../../lib/api-context';
import { FALLBACK_MESSAGE } from '../../../lib/errors';
import {
  ANALYSIS_TARGETS_CHANGED_EVENT,
  copyAnalysisTarget,
  renameAnalysisTarget,
  type AnalysisTargetSummary,
} from '../api';

interface Props {
  target: AnalysisTargetSummary;
  onSaved: (target: AnalysisTargetSummary) => void;
  onDelete: (targetId: string) => Promise<void>;
}

export function AnalysisNameActions({ target, onSaved, onDelete }: Props) {
  const client = useApi();
  const [action, setAction] = useState<'rename' | 'copy' | 'delete'>('rename');
  const [copy, setCopy] = useState<AnalysisTargetSummary | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function start(action: 'rename' | 'copy') {
    setAction(action);
    setCopy(null);
    setDraft(action === 'rename' ? target.name : '');
  }

  if (action === 'delete') {
    async function confirm(event: FormEvent) {
      event.preventDefault();
      if (saving) return;
      setSaving(true);
      setError('');
      try {
        await onDelete(target.id);
      } catch (cause) {
        setError(cause instanceof ApiError ? cause.message : FALLBACK_MESSAGE);
      } finally {
        setSaving(false);
      }
    }

    return (
      <form onSubmit={confirm} aria-label="Confirm analysis deletion">
        <p>
          Permanently delete <strong>{target.name}</strong> and its saved reviews, ingestion
          history, and Q&amp;A history? This can’t be undone.
        </p>
        {error && (
          <p className="form-error-summary" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <button
            type="button"
            className="button"
            autoFocus
            disabled={saving}
            onClick={() => {
              setAction('rename');
              setError('');
            }}
          >
            Cancel
          </button>
          <button type="submit" className="button button-danger" disabled={saving}>
            {saving ? 'Deleting…' : 'Delete permanently'}
          </button>
        </div>
      </form>
    );
  }

  if (draft === null) {
    return (
      <>
        <button className="button" type="button" onClick={() => start('rename')}>
          Rename analysis
        </button>
        <button className="button" type="button" onClick={() => start('copy')}>
          Save as
        </button>
        <button
          className="button button-danger"
          type="button"
          onClick={() => {
            setCopy(null);
            setAction('delete');
          }}
        >
          Delete analysis
        </button>
        {copy && (
          <p role="status">
            Copy saved. <Link to={`/analysis-targets/${copy.id}`}>Open {copy.name}</Link>
          </p>
        )}
      </>
    );
  }
  const parsed = analysisTargetNameSchema.safeParse(draft);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!parsed.success || saving) return;
    setSaving(true);
    setError('');
    try {
      if (action === 'copy') {
        setCopy(await copyAnalysisTarget(client, target.id, parsed.data));
      } else {
        onSaved(await renameAnalysisTarget(client, target.id, parsed.data));
      }
      window.dispatchEvent(new Event(ANALYSIS_TARGETS_CHANGED_EVENT));
      setDraft(null);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : FALLBACK_MESSAGE);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} aria-label={action === 'copy' ? 'Save as' : 'Rename analysis'}>
      {action === 'copy' && (
        <p>
          The copy includes saved reviews and the last completed ingestion outcome. Q&A starts
          fresh.
        </p>
      )}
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
          {saving ? 'Saving…' : action === 'copy' ? 'Save copy' : 'Save name'}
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
