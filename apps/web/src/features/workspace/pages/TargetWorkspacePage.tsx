import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { IngestionRunResponse, ReviewSummary } from '@reviewlens/shared';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { LoadingState } from '../../../components/ui/LoadingState';
import { ApiError } from '../../../lib/api-client';
import { useApi } from '../../../lib/api-context';
import { FALLBACK_MESSAGE, ingestionMessageFor } from '../../../lib/errors';
import { ExportAnalysisButton } from '../../exports/components/ExportAnalysisButton';
import { getLatestIngestionRun, startIngestionRun } from '../../ingestion/api';
import { askQuestion, clearQaHistory, getQaHistory, type QaHistoryEntry } from '../../qa/api';
import { RelevantReviews } from '../../qa/components/RelevantReviews';
import { QuickQuestionPicker } from '../../qa/components/QuickQuestionPicker';
import { SupportingReviews } from '../../qa/components/SupportingReviews';
import { getReviewSummary } from '../../reviews/api';
import { ReviewBrowser } from '../../reviews/components/ReviewBrowser';
import { EditedReviewBadge } from '../../reviews/components/EditedReviewBadge';
import {
  ANALYSIS_TARGETS_CHANGED_EVENT,
  deleteAnalysisTarget,
  getAnalysisTarget,
  type AnalysisTargetSummary,
} from '../../targets/api';
import { ActiveTargetHeader } from '../../targets/components/ActiveTargetHeader';
import { AnalysisNameActions } from '../../targets/components/AnalysisNameActions';

interface WorkspaceData {
  targetId: string;
  target: AnalysisTargetSummary;
  run: IngestionRunResponse | null;
  statusError: string | null;
  summary: ReviewSummary | null;
  summaryError: string | null;
}

interface PageError {
  targetId: string;
  message: string;
}

interface QuestionDraft {
  visitId: string;
  value: string;
  touched: boolean;
  selected: string[];
}

interface QaPageError {
  visitId: string;
  message: string;
}

const QA_TARGET_MISMATCH_MESSAGE =
  'ReviewLens couldn’t confirm this answer is for this target. Please try again.';
const QA_HISTORY_REFRESH_MESSAGE =
  'Could not refresh saved questions. Reload this page to see the latest edit warnings.';

function mergeRefreshedHistory(
  saved: QaHistoryEntry[],
  visible: readonly QaHistoryEntry[],
): QaHistoryEntry[] {
  // A question asked while this GET was in flight may not be in its response.
  // Prefer the server's updated warnings for known entries, then keep newer local answers.
  const savedIds = new Set(saved.map((entry) => entry.id));
  return [...saved, ...visible.filter((entry) => !savedIds.has(entry.id))];
}

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : FALLBACK_MESSAGE;
}

// S2-017: name the dataset the server says it answered from. A refusal gets
// a plain-language heading; its answer text explains the active-review limit.
function qaOutcomeLabel(outcome: QaHistoryEntry['outcome'], targetName: string): string {
  switch (outcome) {
    case 'grounded_answer':
      return `Answer from ${targetName}’s reviews`;
    case 'insufficient_evidence':
      return `Not enough evidence in ${targetName}’s reviews`;
    case 'out_of_scope_refusal':
      return 'Sorry, I can’t answer that';
    case 'no_review_data':
      return `No reviews available for ${targetName}`;
  }
}

function statusLabel(run: IngestionRunResponse | null): string {
  if (!run) return 'No ingestion attempt yet';
  if (run.status === 'running') return 'In progress';
  if (run.status === 'succeeded') return run.errorCode ? 'Partially succeeded' : 'Succeeded';
  return 'Failed';
}

function currentDatasetLabel(workspace: WorkspaceData): string {
  if (!workspace.summary) {
    return workspace.summaryError
      ? 'Current accumulated dataset: unavailable.'
      : 'Checking the current accumulated dataset…';
  }

  const reviewNoun = workspace.summary.reviewCount === 1 ? 'review' : 'reviews';
  const rating =
    workspace.summary.averageRating === null
      ? 'no average rating yet'
      : `${workspace.summary.averageRating.toFixed(1)} average rating`;
  const prefix = workspace.summaryError
    ? 'Last confirmed current dataset'
    : 'Current accumulated dataset';
  return `${prefix}: ${workspace.summary.reviewCount} saved ${reviewNoun}, ${rating}.`;
}

function qaAvailabilityMessage(workspace: WorkspaceData): string | null {
  if (workspace.summaryError) return 'Could not confirm saved reviews. Try again later.';
  if (!workspace.summary) return 'Checking saved reviews before questions are available…';
  // A failed latest attempt can still leave an earlier saved dataset available for Q&A.
  if (workspace.summary.reviewCount > 0) return null;
  if (workspace.statusError)
    return 'There are no saved reviews yet. Check the ingestion state and start ingestion to add reviews.';
  if (workspace.run?.status === 'running')
    return 'There are no saved reviews yet. Ingestion is in progress; questions will be available once reviews are saved.';
  if (workspace.run?.status === 'failed')
    return 'There are no saved reviews yet. The latest ingestion attempt failed. Retry with Start ingestion.';
  return 'There are no saved reviews yet. Use Start ingestion to add reviews before asking questions.';
}

export function TargetWorkspacePage() {
  const { targetId } = useParams();
  const { key: locationKey } = useLocation();
  const navigate = useNavigate();
  const client = useApi();
  const [workspace, setWorkspace] = useState<WorkspaceData | null>(null);
  const [loadError, setLoadError] = useState<PageError | null>(null);
  const [startingTargetId, setStartingTargetId] = useState<string | null>(null);
  const [startError, setStartError] = useState<PageError | null>(null);
  const [reviewRevision, setReviewRevision] = useState(0);
  const [questionDraft, setQuestionDraft] = useState<QuestionDraft | null>(null);
  const [askingVisitId, setAskingVisitId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState('');
  const [qaHistory, setQaHistory] = useState<{
    visitId: string;
    entries: QaHistoryEntry[];
  } | null>(null);
  const [qaHistoryLoadingVisitId, setQaHistoryLoadingVisitId] = useState<string | null>(null);
  const [qaError, setQaError] = useState<QaPageError | null>(null);
  const [clearConfirmationVisitId, setClearConfirmationVisitId] = useState<string | null>(null);
  const [clearingVisitId, setClearingVisitId] = useState<string | null>(null);
  const [clearError, setClearError] = useState<QaPageError | null>(null);
  const [clearedVisitId, setClearedVisitId] = useState<string | null>(null);
  const navigationEpoch = useRef(0);
  const summaryEpoch = useRef(0);
  const qaHistoryEpoch = useRef(0);
  const qaVisitId = `${locationKey}:${targetId ?? ''}`;

  // React may reuse this page for another target while its earlier requests are in flight.
  // Never render a previous target's details or errors while the new target loads.
  const currentWorkspace = workspace?.targetId === targetId ? workspace : null;
  const currentLoadError = !targetId
    ? 'Analysis target not found.'
    : loadError?.targetId === targetId
      ? loadError.message
      : null;
  const isLoading = !currentWorkspace && !currentLoadError;
  const isStarting = startingTargetId === targetId;
  const currentQuestion =
    questionDraft && questionDraft.visitId === qaVisitId
      ? questionDraft
      : { visitId: qaVisitId, value: '', touched: false, selected: [] };
  const questionError =
    currentQuestion.touched && !currentQuestion.value.trim()
      ? 'Enter a question about this target’s reviews.'
      : null;
  const isAsking = askingVisitId === qaVisitId;
  const isClearing = clearingVisitId === qaVisitId;
  const isConfirmingClear = clearConfirmationVisitId === qaVisitId;
  const currentClearError = clearError?.visitId === qaVisitId ? clearError.message : null;
  const currentQaHistory = qaHistory?.visitId === qaVisitId ? qaHistory : null;
  const currentQaEntries = currentQaHistory?.entries ?? [];
  const isQaHistoryLoading = qaHistoryLoadingVisitId === qaVisitId && currentQaHistory === null;
  const currentQaError = qaError && qaError.visitId === qaVisitId ? qaError.message : null;
  const qaEnabled =
    (currentWorkspace?.summary?.reviewCount ?? 0) > 0 && !currentWorkspace?.summaryError;
  const qaAvailability = currentWorkspace ? qaAvailabilityMessage(currentWorkspace) : null;
  const askDisabled = !qaEnabled || !currentQaHistory || isAsking || isClearing;

  useEffect(() => {
    if (!targetId) return;
    const requestedId = targetId;
    const requestedVisitId = qaVisitId;
    let active = true;

    async function loadWorkspace() {
      try {
        const target = await getAnalysisTarget(client, requestedId);
        // A previous visit may finish loading after the new target started its
        // history request; it must not invalidate that new request's epoch.
        if (!active) return;
        const requestedHistoryEpoch = ++qaHistoryEpoch.current;
        setQaHistoryLoadingVisitId(requestedVisitId);
        setQaError((current) => (current?.visitId === requestedVisitId ? null : current));
        void getQaHistory(client, requestedId)
          .then((entries) => {
            if (active && requestedHistoryEpoch === qaHistoryEpoch.current)
              setQaHistory({ visitId: requestedVisitId, entries });
          })
          .catch((error: unknown) => {
            if (active && requestedHistoryEpoch === qaHistoryEpoch.current) {
              setQaHistory({ visitId: requestedVisitId, entries: [] });
              setQaError({ visitId: requestedVisitId, message: errorMessage(error) });
            }
          })
          .finally(() => {
            if (active)
              setQaHistoryLoadingVisitId((current) =>
                current === requestedVisitId ? null : current,
              );
          });
        let run: IngestionRunResponse | null = null;
        let statusError: string | null = null;
        try {
          run = await getLatestIngestionRun(client, requestedId);
        } catch {
          // The target itself loaded successfully; keep its workspace usable
          // without claiming a missing run means there have been no attempts.
          statusError = 'Could not load the current ingestion state. Try again.';
        }
        if (active)
          setWorkspace({
            targetId: requestedId,
            target,
            run,
            statusError,
            summary: null,
            summaryError: null,
          });
        const requestedSummaryEpoch = summaryEpoch.current;
        let summary: ReviewSummary | null = null;
        let summaryError: string | null = null;
        try {
          summary = await getReviewSummary(client, requestedId);
        } catch {
          summaryError = 'Could not load the saved review summary. Try again.';
        }
        if (active && requestedSummaryEpoch === summaryEpoch.current)
          setWorkspace((current) =>
            current?.targetId === requestedId ? { ...current, summary, summaryError } : current,
          );
      } catch (error) {
        if (active) {
          setLoadError({
            targetId: requestedId,
            message:
              error instanceof ApiError && error.status === 404
                ? 'Analysis target not found.'
                : errorMessage(error),
          });
        }
      }
    }

    void loadWorkspace();
    return () => {
      active = false;
      // Incrementing even when navigating away and back to the same target ID
      // invalidates responses from the previous visit, not just other targets.
      navigationEpoch.current += 1;
    };
  }, [client, qaVisitId, targetId]);

  async function handleStartIngestion() {
    if (!targetId || isStarting) return;
    const requestedId = targetId;
    // Remember which saved run was visible before the POST. A 500 can occur
    // after a new run was persisted, so the refresh must distinguish new state
    // from the older run rather than treating every successful GET as new work.
    const previousRunId = currentWorkspace?.run?.id;
    const epoch = navigationEpoch.current;
    const requestedVisitId = qaVisitId;
    const isCurrent = () => navigationEpoch.current === epoch;
    // Ignore a slower initial summary read once a new ingestion has started.
    summaryEpoch.current += 1;
    setStartingTargetId(requestedId);
    setStartError(null);
    // The latest attempt is pending, but previously saved reviews stay usable.
    try {
      const run = await startIngestionRun(client, requestedId);
      if (isCurrent()) {
        setWorkspace((current) =>
          current?.targetId === requestedId ? { ...current, run, statusError: null } : current,
        );
      }
    } catch (error) {
      if (isCurrent()) {
        setStartError({ targetId: requestedId, message: errorMessage(error) });
        // The POST may have persisted a failure before returning 500. Hide any
        // older run until the owned latest-run read confirms what happened.
        setWorkspace((current) =>
          current?.targetId === requestedId
            ? { ...current, run: null, statusError: 'Checking the latest ingestion state…' }
            : current,
        );
        try {
          const run = await getLatestIngestionRun(client, requestedId);
          if (isCurrent()) {
            setWorkspace((current) =>
              current?.targetId === requestedId
                ? run?.id === previousRunId && previousRunId
                  ? {
                      ...current,
                      run: null,
                      // Same ID means the GET found only the older run; it cannot
                      // establish whether this POST created or completed a new one.
                      // Hide that old success as attempt feedback, not its saved reviews.
                      statusError:
                        'The latest saved run is from before this request. The outcome of this attempt could not be confirmed. Try again.',
                    }
                  : { ...current, run, statusError: null }
                : current,
            );
          }
        } catch {
          if (isCurrent()) {
            setWorkspace((current) =>
              current?.targetId === requestedId
                ? {
                    ...current,
                    run: null,
                    statusError: 'Could not confirm the latest ingestion state. Try again.',
                  }
                : current,
            );
          }
        }
      }
    } finally {
      if (isCurrent()) {
        // The saved review merge has settled. Re-read owned Q&A history now so
        // older answers get their edit warnings without waiting for a new question.
        // Keep visible answers while it loads; a second refresh invalidates this GET.
        const requestedHistoryEpoch = ++qaHistoryEpoch.current;
        void getQaHistory(client, requestedId).then(
          (entries) => {
            if (!isCurrent() || requestedHistoryEpoch !== qaHistoryEpoch.current) return;
            setQaHistory((current) => ({
              visitId: requestedVisitId,
              entries: mergeRefreshedHistory(
                entries,
                current?.visitId === requestedVisitId ? current.entries : [],
              ),
            }));
            setQaError((current) =>
              current?.visitId === requestedVisitId &&
              current.message === QA_HISTORY_REFRESH_MESSAGE
                ? null
                : current,
            );
          },
          () => {
            if (isCurrent() && requestedHistoryEpoch === qaHistoryEpoch.current)
              setQaError({ visitId: requestedVisitId, message: QA_HISTORY_REFRESH_MESSAGE });
          },
        );
        try {
          const summary = await getReviewSummary(client, requestedId);
          if (isCurrent()) {
            setWorkspace((current) =>
              current?.targetId === requestedId
                ? { ...current, summary, summaryError: null }
                : current,
            );
            // Reload the browser after the merge without temporarily hiding it.
            setReviewRevision((revision) => revision + 1);
          }
        } catch {
          if (isCurrent())
            setWorkspace((current) =>
              current?.targetId === requestedId
                ? {
                    ...current,
                    summaryError: 'Could not refresh the saved review summary. Try again.',
                  }
                : current,
            );
        }
      }
      setStartingTargetId((current) => (current === requestedId ? null : current));
    }
  }

  async function handleDeleteAnalysis(id: string) {
    const epoch = navigationEpoch.current;
    await deleteAnalysisTarget(client, id);
    window.dispatchEvent(new Event(ANALYSIS_TARGETS_CHANGED_EVENT));
    if (navigationEpoch.current === epoch) void navigate('/analysis-targets', { replace: true });
  }

  async function handleAskQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!targetId || askDisabled) return;
    const typed = currentQuestion.value.trim();
    const questions = typed ? [typed] : currentQuestion.selected;
    if (!questions.length) {
      setQuestionDraft({ ...currentQuestion, touched: true });
      return;
    }

    const requestedId = targetId;
    const epoch = navigationEpoch.current;
    const isCurrent = () => navigationEpoch.current === epoch;
    setAskingVisitId(qaVisitId);
    setBatchProgress('');
    setClearedVisitId(null);
    setQaError(null);
    const errors: string[] = [];
    function reportFailure(question: string, message: string) {
      errors.push(typed ? message : `“${question}” — ${message}`);
      setQaError({ visitId: qaVisitId, message: errors.join(' ') });
    }
    for (const [index, question] of questions.entries()) {
      if (!isCurrent()) return;
      if (!typed) setBatchProgress(`Asking ${index + 1} of ${questions.length}…`);
      try {
        const answer = await askQuestion(client, requestedId, question);
        if (!isCurrent()) return;
        if (answer.target.id !== requestedId) {
          reportFailure(question, QA_TARGET_MISMATCH_MESSAGE);
          continue;
        }
        setQaHistory((current) => ({
          visitId: qaVisitId,
          entries: [
            ...(current?.visitId === qaVisitId ? current.entries : []),
            { ...answer, question },
          ],
        }));
      } catch (error) {
        if (!isCurrent()) return;
        reportFailure(question, errorMessage(error));
      }
    }
    setAskingVisitId(null);
    if (!typed) setQuestionDraft({ ...currentQuestion, selected: [], touched: false });
  }

  async function handleClearHistory() {
    if (!targetId || !isConfirmingClear || isAsking || isClearing) return;
    const epoch = navigationEpoch.current;
    const isCurrent = () => navigationEpoch.current === epoch;
    setClearingVisitId(qaVisitId);
    setClearError(null);
    try {
      await clearQaHistory(client, targetId);
      if (!isCurrent()) return;
      setQaHistory({ visitId: qaVisitId, entries: [] });
      setClearConfirmationVisitId(null);
      setClearedVisitId(qaVisitId);
    } catch (error) {
      if (isCurrent()) setClearError({ visitId: qaVisitId, message: errorMessage(error) });
    } finally {
      setClearingVisitId((current) => (current === qaVisitId ? null : current));
    }
  }

  return (
    <section className="target-workspace-page">
      <Link className="workspace-back-link" to="/analysis-targets">
        ← All analysis targets
      </Link>
      {isLoading && <LoadingState label="Loading target workspace…" />}
      {currentLoadError && (
        <p className="form-error-summary" role="alert">
          {currentLoadError}
        </p>
      )}
      {currentWorkspace && (
        <>
          <ActiveTargetHeader
            surface="Analysis target workspace"
            target={currentWorkspace.target}
          />
          <div className="workspace-grid">
            <section className="workspace-panel" aria-label="Target details">
              <div className="workspace-panel-heading">
                <h2>Target details</h2>
                <ExportAnalysisButton targetId={currentWorkspace.target.id} />
              </div>
              <AnalysisNameActions
                key={currentWorkspace.target.id}
                target={currentWorkspace.target}
                onDelete={handleDeleteAnalysis}
                onSaved={(target) =>
                  setWorkspace((current) =>
                    current?.targetId === target.id ? { ...current, target } : current,
                  )
                }
              />
              <dl className="workspace-details">
                <div>
                  <dt>Review platform</dt>
                  <dd>Google Maps</dd>
                </div>
                <div>
                  <dt>Source reference</dt>
                  <dd>
                    <a
                      href={currentWorkspace.target.sourceUrl}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      {currentWorkspace.target.sourceUrl}
                    </a>
                  </dd>
                </div>
              </dl>
            </section>
            <section className="workspace-panel" aria-label="Saved review summary">
              <h2>Saved review summary</h2>
              {currentWorkspace.summaryError && (
                <p className="form-error-summary" role="alert">
                  {currentWorkspace.summary
                    ? `${currentWorkspace.summaryError} Showing the last confirmed summary.`
                    : currentWorkspace.summaryError}
                </p>
              )}
              {/* Keep the last confirmed dataset visible if the refresh read fails. */}
              {currentWorkspace.summary ? (
                <dl className="workspace-details">
                  <div>
                    <dt>Reviews in active dataset</dt>
                    <dd>{currentWorkspace.summary.reviewCount}</dd>
                  </div>
                  <div>
                    <dt>Average rating</dt>
                    <dd>
                      {currentWorkspace.summary.averageRating === null
                        ? 'No rating yet'
                        : `${currentWorkspace.summary.averageRating.toFixed(1)} out of 5`}
                    </dd>
                  </div>
                </dl>
              ) : (
                <LoadingState label="Loading saved review summary…" />
              )}
            </section>
            <section className="workspace-panel" aria-label="Review ingestion">
              <h2>Review ingestion</h2>
              <p className="workspace-panel-target">
                Reviews for <strong>{currentWorkspace.target.name}</strong>
              </p>
              {/* A run reports only this attempt's inserts and edits. Repeat the
                  independently read saved total here so zero new rows never looks
                  like an empty promoted dataset. */}
              <p>{currentDatasetLabel(currentWorkspace)}</p>
              {currentWorkspace.statusError ? (
                <p className="form-error-summary" role="alert">
                  {currentWorkspace.statusError}
                </p>
              ) : (
                <>
                  <p>
                    <strong>Latest ingestion attempt:</strong>{' '}
                    {isStarting ? 'In progress' : statusLabel(currentWorkspace.run)}
                  </p>
                  {/* The count is inserted rows for this run, not raw source records or a lifetime total. */}
                  {!isStarting && currentWorkspace.run?.status === 'succeeded' && (
                    <>
                      <p>{`${currentWorkspace.run.reviewCount} reviews saved in this run.`}</p>
                      {currentWorkspace.run.editedCount == null ? (
                        <p className="field-hint">
                          Edited review count was not recorded for this earlier run.
                        </p>
                      ) : (
                        <p>{`${currentWorkspace.run.editedCount} reviews edited in this run.`}</p>
                      )}
                    </>
                  )}
                  {!isStarting && currentWorkspace.run && currentWorkspace.run.skippedCount > 0 && (
                    <p>
                      {currentWorkspace.run.skippedCount} source records skipped because they could
                      not be processed. They were not saved by this attempt and do not add to the
                      review summary or Q&A dataset.
                    </p>
                  )}
                  {/* A later-page error warns about collection, but does not undo saved reviews. */}
                  {!isStarting &&
                    currentWorkspace.run?.status === 'succeeded' &&
                    currentWorkspace.run.errorCode && (
                      <p className="form-error-summary" role="alert">
                        Collection stopped early.{' '}
                        {ingestionMessageFor(currentWorkspace.run.errorCode)}
                      </p>
                    )}
                  {!isStarting &&
                    currentWorkspace.run?.status === 'failed' &&
                    ((currentWorkspace.summary?.reviewCount ?? 0) > 0 ? (
                      // A failed attempt has no promoted rows, but the independently
                      // confirmed accumulated dataset remains the current usable data.
                      <div className="ingestion-preserved-alert" role="alert">
                        <svg
                          aria-hidden="true"
                          focusable="false"
                          viewBox="0 0 20 20"
                          width="20"
                          height="20"
                          fill="none"
                        >
                          <circle cx="10" cy="10" r="8" fill="currentColor" opacity="0.18" />
                          <path
                            d="m7 7 6 6m0-6-6 6"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                          />
                        </svg>
                        <div>
                          <strong>Re-ingestion failed.</strong> Your previous data remains
                          available.
                          <p>{ingestionMessageFor(currentWorkspace.run.errorCode)}</p>
                        </div>
                      </div>
                    ) : (
                      <p className="form-error-summary" role="alert">
                        {ingestionMessageFor(currentWorkspace.run.errorCode)}
                      </p>
                    ))}
                </>
              )}
              {startError && startError.targetId === targetId && (
                <p className="form-error-summary" role="alert">
                  {startError.message}
                </p>
              )}
              <button
                className="button"
                disabled={isStarting}
                onClick={() => void handleStartIngestion()}
                type="button"
              >
                {isStarting
                  ? 'Fetching Latest Reviews…'
                  : currentWorkspace.run || (currentWorkspace.summary?.reviewCount ?? 0) > 0
                    ? 'Fetch Latest Reviews'
                    : 'Start ingestion'}
              </button>
            </section>
            <section className="workspace-panel workspace-qa" aria-label="Review Q&A">
              <h2>Ask about your reviews</h2>
              <p>
                Ask a question about <strong>{currentWorkspace.target.name}</strong>. ReviewLens
                answers using this target’s ingested reviews.
              </p>
              {qaAvailability && (
                <p className="field-hint" id="qa-availability" role="status">
                  {qaAvailability}
                </p>
              )}
              {isQaHistoryLoading && <LoadingState label="Loading saved questions…" />}
              <form className="qa-form" onSubmit={(event) => void handleAskQuestion(event)}>
                <div className="form-field">
                  <label htmlFor="qa-question">Your question</label>
                  <textarea
                    aria-describedby={
                      [qaAvailability && 'qa-availability', questionError && 'qa-question-error']
                        .filter(Boolean)
                        .join(' ') || undefined
                    }
                    aria-invalid={questionError ? 'true' : undefined}
                    className="form-input qa-question"
                    id="qa-question"
                    onChange={(event) =>
                      setQuestionDraft({
                        visitId: qaVisitId,
                        value: event.currentTarget.value,
                        touched: true,
                        selected: [],
                      })
                    }
                    rows={4}
                    value={currentQuestion.value}
                    disabled={askDisabled}
                  />
                  {questionError && (
                    <p className="field-error" id="qa-question-error" role="alert">
                      {questionError}
                    </p>
                  )}
                </div>
                <QuickQuestionPicker
                  key={qaVisitId}
                  visible={!currentQuestion.value.length}
                  disabled={askDisabled}
                  selected={currentQuestion.selected}
                  onSelect={(selected) =>
                    setQuestionDraft({ ...currentQuestion, selected, touched: false })
                  }
                />
                <button
                  className="button button-primary"
                  disabled={
                    askDisabled ||
                    (!currentQuestion.value.trim() && !currentQuestion.selected.length)
                  }
                  type="submit"
                >
                  {isAsking
                    ? 'Asking…'
                    : currentQuestion.selected.length > 1
                      ? `Ask ${currentQuestion.selected.length} questions`
                      : 'Ask question'}
                </button>
              </form>
              {isAsking && (
                <LoadingState label={batchProgress || 'ReviewLens is analyzing your question…'} />
              )}
              {currentQaError && (
                <p className="form-error-summary" role="alert">
                  {currentQaError}
                </p>
              )}
              <button
                className="button"
                type="button"
                disabled={
                  currentQaEntries.length === 0 || isAsking || isClearing || isConfirmingClear
                }
                onClick={() => {
                  setClearConfirmationVisitId(qaVisitId);
                  setClearError(null);
                }}
              >
                Clear Q&A history
              </button>
              {isConfirmingClear && (
                <div role="group" aria-label="Confirm clearing Q&A history">
                  <p>
                    Delete all saved questions and answers for {currentWorkspace.target.name}? This
                    cannot be undone.
                  </p>
                  <button
                    className="button"
                    type="button"
                    disabled={isAsking || isClearing}
                    onClick={() => void handleClearHistory()}
                  >
                    {isClearing ? 'Clearing history…' : 'Confirm clear history'}
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={isClearing}
                    onClick={() => {
                      setClearConfirmationVisitId(null);
                      setClearError(null);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}
              {currentClearError && (
                <p className="form-error-summary" role="alert">
                  {currentClearError}
                </p>
              )}
              {clearedVisitId === qaVisitId && <p role="status">Q&A history cleared.</p>}
              {currentQaEntries.length > 0 && (
                <ol aria-label="Question history" className="qa-history" aria-live="polite">
                  {[...currentQaEntries].reverse().map((entry, index) => (
                    <li key={entry.id || `${entry.createdAt}:${index}`}>
                      <p className="qa-question-history">
                        <strong>You asked:</strong> {entry.question}
                      </p>
                      <section aria-label="ReviewLens response" className="qa-response">
                        <div className="qa-response-heading">
                          <h3>{qaOutcomeLabel(entry.outcome, entry.target.name)}</h3>
                          {entry.hasEditedReview && <EditedReviewBadge answerMayDiffer />}
                        </div>
                        <p className="qa-answer">{entry.answer}</p>
                        {entry.context.truncated && (
                          <p className="field-hint">
                            Based on {entry.context.reviewsUsed} of {entry.reviewCount} reviews.
                          </p>
                        )}
                        {entry.outcome === 'grounded_answer' && (
                          <>
                            <SupportingReviews evidence={entry.evidence ?? []} />
                            <RelevantReviews
                              reviews={entry.relevantReviews ?? []}
                              quotedCount={entry.evidence?.length ?? 0}
                            />
                          </>
                        )}
                      </section>
                    </li>
                  ))}
                </ol>
              )}
            </section>
            {/* Keep saved reviews and their filters visible; refresh the mounted browser after the merge. */}
            {currentWorkspace.summary && (
              <div className="workspace-panel workspace-reviews">
                <ReviewBrowser
                  key={currentWorkspace.target.id}
                  targetId={currentWorkspace.target.id}
                  targetName={currentWorkspace.target.name}
                  refreshRevision={reviewRevision}
                />
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
