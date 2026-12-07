import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { LoadingState } from '../../../components/ui/LoadingState';
import { ApiError } from '../../../lib/api-client';
import { useApi } from '../../../lib/api-context';
import { FALLBACK_MESSAGE } from '../../../lib/errors';
import {
  ANALYSIS_TARGETS_CHANGED_EVENT,
  listAnalysisTargets,
  type AnalysisTargetSummary,
} from '../../targets/api';

export function WorkspaceHomePage() {
  const client = useApi();
  const [targets, setTargets] = useState<AnalysisTargetSummary[] | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let requestId = 0;
    function loadTargets() {
      const currentRequestId = ++requestId;
      setErrorMessage(null);
      listAnalysisTargets(client).then(
        (results) => {
          if (currentRequestId === requestId) setTargets(results);
        },
        (error: unknown) => {
          if (currentRequestId !== requestId) return;
          setTargets(null);
          setErrorMessage(error instanceof ApiError ? error.message : FALLBACK_MESSAGE);
        },
      );
    }

    loadTargets();
    window.addEventListener(ANALYSIS_TARGETS_CHANGED_EVENT, loadTargets);
    return () => {
      requestId += 1;
      window.removeEventListener(ANALYSIS_TARGETS_CHANGED_EVENT, loadTargets);
    };
  }, [client]);

  return (
    <section className="target-list-page">
      <h1>Saved analyses</h1>
      {targets === null && !errorMessage && <LoadingState label="Loading your targets…" />}
      {errorMessage && (
        <p className="form-error-summary" role="alert">
          {errorMessage}
        </p>
      )}
      {targets?.length === 0 && !errorMessage && (
        <p className="target-list-empty">You haven’t created any targets yet.</p>
      )}
      {targets && targets.length > 0 && (
        <ul className="target-list">
          {targets.map((target) => (
            <li className="target-list-item" key={target.id}>
              <h2>
                <Link to={`/analysis-targets/${target.id}`}>{target.name}</Link>
              </h2>
              <p>
                <strong>Review platform:</strong> Google Maps
              </p>
              <p>
                <strong>Source URL:</strong>{' '}
                <a href={target.sourceUrl} rel="noopener noreferrer" target="_blank">
                  {target.sourceUrl}
                </a>
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
