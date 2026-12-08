import {
  QUICK_QUESTIONS_MAX,
  QA_QUESTION_MAX_LENGTH,
  SUGGESTED_QUICK_QUESTIONS,
} from '@reviewlens/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LoadingState } from '../../../components/ui/LoadingState';
import { ApiError } from '../../../lib/api-client';
import { useApi } from '../../../lib/api-context';
import { FALLBACK_MESSAGE } from '../../../lib/errors';
import { getQuickQuestions, saveQuickQuestions } from '../api';

interface QuestionDraft {
  id: number;
  text: string;
}

function validateQuestions(questions: QuestionDraft[]): Record<number, string> {
  const normalized = questions.map((question) => question.text.trim().toLowerCase());
  const counts = new Map<string, number>();
  for (const text of normalized) {
    if (text) counts.set(text, (counts.get(text) ?? 0) + 1);
  }

  const errors: Record<number, string> = {};
  questions.forEach((question, index) => {
    const text = question.text.trim();
    if (!text) errors[question.id] = 'Enter a question.';
    else if (text.length > QA_QUESTION_MAX_LENGTH) {
      errors[question.id] = `Questions can be at most ${QA_QUESTION_MAX_LENGTH} characters.`;
    } else if ((counts.get(normalized[index]!) ?? 0) > 1) {
      errors[question.id] = 'Each question must be different.';
    }
  });
  return errors;
}

export function QuickQuestionsPage() {
  const client = useApi();
  const nextId = useRef(0);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSetUp, setIsSetUp] = useState(false);
  const [questions, setQuestions] = useState<QuestionDraft[]>([]);
  const [savedQuestions, setSavedQuestions] = useState<string[]>([]);
  const [showValidation, setShowValidation] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  function makeDrafts(texts: string[]): QuestionDraft[] {
    return texts.map((text) => ({ id: nextId.current++, text }));
  }

  useEffect(() => {
    let active = true;
    getQuickQuestions(client).then(
      (data) => {
        if (!active) return;
        setIsSetUp(data.isSetUp);
        setSavedQuestions(data.questions);
        setQuestions(makeDrafts(data.isSetUp ? data.questions : data.suggestions));
        setLoadState('ready');
      },
      (error: unknown) => {
        if (!active) return;
        setLoadError(error instanceof ApiError ? error.message : FALLBACK_MESSAGE);
        setLoadState('error');
      },
    );
    return () => {
      active = false;
    };
  }, [client, loadAttempt]);

  const questionErrors = showValidation ? validateQuestions(questions) : {};
  const currentQuestions = questions.map((question) => question.text);
  const hasChanges = JSON.stringify(currentQuestions) !== JSON.stringify(savedQuestions);

  async function persistQuestions(texts: string[], message: string) {
    setSaving(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const saved = await saveQuickQuestions(
        client,
        texts.map((text) => text.trim()),
      );
      setIsSetUp(saved.isSetUp);
      setSavedQuestions(saved.questions);
      setQuestions(makeDrafts(saved.questions));
      setShowValidation(false);
      setSuccessMessage(message);
    } catch (error) {
      setErrorMessage(error instanceof ApiError ? error.message : FALLBACK_MESSAGE);
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setShowValidation(true);
    setErrorMessage(null);
    const errors = validateQuestions(questions);
    if (Object.keys(errors).length > 0) return;
    await persistQuestions(
      currentQuestions,
      isSetUp ? 'Your questions have been saved.' : 'Quick Questions are now on.',
    );
  }

  function updateQuestion(id: number, text: string) {
    setQuestions((current) =>
      current.map((question) => (question.id === id ? { ...question, text } : question)),
    );
    setSuccessMessage(null);
  }

  function moveQuestion(index: number, direction: -1 | 1) {
    setQuestions((current) => {
      const destination = index + direction;
      if (destination < 0 || destination >= current.length) return current;
      const reordered = [...current];
      [reordered[index], reordered[destination]] = [reordered[destination]!, reordered[index]!];
      return reordered;
    });
    setSuccessMessage(null);
  }

  function removeQuestion(id: number) {
    setQuestions((current) => current.filter((question) => question.id !== id));
    setSuccessMessage(null);
  }

  function addQuestion() {
    if (questions.length >= QUICK_QUESTIONS_MAX) return;
    setQuestions((current) => [...current, { id: nextId.current++, text: '' }]);
    setSuccessMessage(null);
  }

  function resetToSuggestions() {
    if (
      !window.confirm(
        'Reset your questions to the suggested questions? This will replace your saved list.',
      )
    ) {
      return;
    }
    void persistQuestions(
      [...SUGGESTED_QUICK_QUESTIONS],
      'Your questions have been reset to the suggestions.',
    );
  }

  if (loadState === 'loading') return <LoadingState label="Loading your Quick Questions…" />;
  if (loadState === 'error') {
    return (
      <section className="quick-questions-page">
        <h1>Quick Questions</h1>
        <p className="form-error-summary" role="alert">
          {loadError}
        </p>
        <button
          className="button button-primary"
          onClick={() => {
            setLoadError(null);
            setLoadState('loading');
            setLoadAttempt((attempt) => attempt + 1);
          }}
          type="button"
        >
          Try again
        </button>
      </section>
    );
  }

  return (
    <section className="quick-questions-page">
      <header className="page-heading">
        <p className="eyebrow">PERSONALIZE YOUR EXPERIENCE</p>
        <h1>Quick Questions</h1>
        <p>Choose the questions you want close at hand when exploring your reviews.</p>
      </header>

      <form className="target-form quick-questions-form" onSubmit={handleSubmit} noValidate>
        <div className="form-intro">
          <div className="quick-questions-title">
            <h2>Your questions</h2>
            {!isSetUp && <span className="quick-questions-badge">Not set up yet</span>}
          </div>
          <p>
            {isSetUp
              ? 'Edit, reorder, or add questions. You can save up to five.'
              : 'We’ve filled in a few suggestions to get you started. Edit these or add your own.'}
          </p>
        </div>

        <ol className="quick-question-list" aria-label="Your quick questions">
          {questions.map((question, index) => {
            const error = questionErrors[question.id];
            const inputId = `quick-question-${question.id}`;
            const errorId = `${inputId}-error`;
            return (
              <li className="quick-question-item" key={question.id}>
                <div className="form-field quick-question-field">
                  <label htmlFor={inputId}>Question {index + 1}</label>
                  <input
                    className="form-input"
                    id={inputId}
                    aria-describedby={error ? errorId : undefined}
                    aria-invalid={Boolean(error)}
                    onChange={(event) => updateQuestion(question.id, event.target.value)}
                    value={question.text}
                  />
                  {error && (
                    <p className="field-error" id={errorId} role="alert">
                      {error}
                    </p>
                  )}
                  <p className="field-hint">
                    {question.text.length}/{QA_QUESTION_MAX_LENGTH} characters
                  </p>
                </div>
                <div
                  role="group"
                  className="quick-question-actions"
                  aria-label={`Actions for question ${index + 1}`}
                >
                  <button
                    aria-label={`Move question ${index + 1} up`}
                    className="button"
                    disabled={index === 0}
                    onClick={() => moveQuestion(index, -1)}
                    type="button"
                  >
                    Move up
                  </button>
                  <button
                    aria-label={`Move question ${index + 1} down`}
                    className="button"
                    disabled={index === questions.length - 1}
                    onClick={() => moveQuestion(index, 1)}
                    type="button"
                  >
                    Move down
                  </button>
                  <button
                    aria-label={`Remove question ${index + 1}`}
                    className="button button-danger"
                    onClick={() => removeQuestion(question.id)}
                    type="button"
                  >
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ol>

        <div className="quick-questions-add-row">
          <p className="field-hint">
            {questions.length} of {QUICK_QUESTIONS_MAX} questions
          </p>
          <button
            className="button"
            disabled={questions.length >= QUICK_QUESTIONS_MAX}
            onClick={addQuestion}
            type="button"
          >
            Add a question
          </button>
        </div>

        {errorMessage && (
          <p className="form-error-summary" role="alert">
            {errorMessage}
          </p>
        )}
        {successMessage && (
          <p className="status-success" role="status">
            {successMessage}
          </p>
        )}

        <div className="form-actions">
          <button
            className="button button-primary"
            disabled={saving || (isSetUp && !hasChanges)}
            type="submit"
          >
            {saving ? 'Saving…' : isSetUp ? 'Save changes' : 'Save and turn on'}
          </button>
          {isSetUp && (
            <button
              className="button button-danger"
              disabled={saving}
              onClick={resetToSuggestions}
              type="button"
            >
              Reset to suggestions
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
