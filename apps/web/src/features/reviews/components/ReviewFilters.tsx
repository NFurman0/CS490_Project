import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { reviewDatasetFiltersSchema, type ReviewDatasetFilters } from '@reviewlens/shared';
import { formatReviewDate } from '../review-format';

/** What the panel holds while the user edits: text, with '' meaning "any". */
interface FilterDraft {
  minRating: string;
  maxRating: string;
  startDate: string;
  endDate: string;
}

type FieldErrors = Partial<Record<keyof FilterDraft, string>>;

const RATINGS = ['1', '2', '3', '4', '5'];

function toDraft(filters: ReviewDatasetFilters): FilterDraft {
  return {
    minRating: filters.minRating === undefined ? '' : String(filters.minRating),
    maxRating: filters.maxRating === undefined ? '' : String(filters.maxRating),
    startDate: filters.startDate ?? '',
    endDate: filters.endDate ?? '',
  };
}

export function hasFilters(filters: ReviewDatasetFilters): boolean {
  return Object.values(filters).some((value) => value !== undefined);
}

/** "4–5 stars", "4+ stars", "Up to 2 stars", or null when no rating filter is set. */
export function ratingChipLabel({ minRating, maxRating }: ReviewDatasetFilters): string | null {
  const stars = (n: number) => (n === 1 ? 'star' : 'stars');
  if (minRating !== undefined && maxRating !== undefined) {
    return minRating === maxRating
      ? `${minRating} ${stars(minRating)}`
      : `${minRating}–${maxRating} stars`;
  }
  if (minRating !== undefined) return minRating === 5 ? '5 stars' : `${minRating}+ stars`;
  if (maxRating !== undefined) return `Up to ${maxRating} ${stars(maxRating)}`;
  return null;
}

/** "Jan 1, 2026 – Mar 31, 2026", "From Jan 1, 2026", "Until …", or null. */
export function dateChipLabel({ startDate, endDate }: ReviewDatasetFilters): string | null {
  const start = formatReviewDate(startDate ?? null);
  const end = formatReviewDate(endDate ?? null);
  if (start && end) return start === end ? start : `${start} – ${end}`;
  if (start) return `From ${start}`;
  if (end) return `Until ${end}`;
  return null;
}

interface ReviewFiltersProps {
  /** The filters the results currently use. */
  applied: ReviewDatasetFilters;
  onApply: (filters: ReviewDatasetFilters) => void;
}

/**
 * A compact filter bar: a Filters button that opens a panel, and the applied
 * filters as removable chips. The panel edits a draft; nothing changes in the
 * results until Apply, and Cancel (or Escape) closes it without changes.
 */
export function ReviewFilters({ applied, onApply }: ReviewFiltersProps) {
  const id = useId();
  const panelId = `${id}-panel`;
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FilterDraft>(() => toDraft(applied));
  const [errors, setErrors] = useState<FieldErrors>({});

  const ratingChip = ratingChipLabel(applied);
  const dateChip = dateChipLabel(applied);
  const activeCount = (ratingChip ? 1 : 0) + (dateChip ? 1 : 0);

  function openPanel() {
    // Every visit to the panel starts from what is applied.
    setDraft(toDraft(applied));
    setErrors({});
    setOpen(true);
  }

  function closePanel() {
    setOpen(false);
    setErrors({});
    toggleRef.current?.focus();
  }

  function apply(next: ReviewDatasetFilters) {
    onApply(next);
    closePanel();
  }

  function update(field: keyof FilterDraft, value: string) {
    setDraft((current) => ({ ...current, [field]: value }));
    setErrors({});
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The same schema the API uses, so a backwards range gets the same message.
    const parsed = reviewDatasetFiltersSchema.safeParse({
      minRating: draft.minRating || undefined,
      maxRating: draft.maxRating || undefined,
      startDate: draft.startDate || undefined,
      endDate: draft.endDate || undefined,
    });
    if (!parsed.success) {
      const fieldErrors = parsed.error.flatten().fieldErrors as Record<string, string[]>;
      setErrors(
        Object.fromEntries(
          Object.entries(fieldErrors).map(([field, messages]) => [field, messages[0]]),
        ) as FieldErrors,
      );
      return;
    }
    apply(parsed.data);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePanel();
    }
  }

  function removeRating() {
    onApply({ ...applied, minRating: undefined, maxRating: undefined });
    toggleRef.current?.focus();
  }

  function removeDates() {
    onApply({ ...applied, startDate: undefined, endDate: undefined });
    toggleRef.current?.focus();
  }

  function clearAll() {
    onApply({});
    if (open) closePanel();
    else toggleRef.current?.focus();
  }

  function field(name: keyof FilterDraft) {
    const inputId = `${id}-${name}`;
    const errorId = `${inputId}-error`;
    return {
      inputId,
      errorId,
      error: errors[name],
      inputProps: {
        id: inputId,
        className: 'form-input review-filters-input',
        value: draft[name],
        'aria-invalid': errors[name] ? ('true' as const) : undefined,
        'aria-describedby': errors[name] ? errorId : undefined,
        onChange: (event: { currentTarget: { value: string } }) =>
          update(name, event.currentTarget.value),
      },
    };
  }

  function renderField(name: keyof FilterDraft, label: string) {
    const f = field(name);
    const isRating = name === 'minRating' || name === 'maxRating';
    return (
      <div className="review-filters-field">
        <label htmlFor={f.inputId}>{label}</label>
        {isRating ? (
          <select {...f.inputProps}>
            <option value="">Any</option>
            {RATINGS.map((rating) => (
              <option key={rating} value={rating}>
                {rating} {rating === '1' ? 'star' : 'stars'}
              </option>
            ))}
          </select>
        ) : (
          <input type="date" {...f.inputProps} />
        )}
        {f.error && (
          <p className="field-error" id={f.errorId} role="alert">
            {f.error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="review-filters">
      <div className="review-filters-bar">
        <button
          ref={toggleRef}
          className="review-filters-toggle"
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={activeCount > 0 ? `Filters, ${activeCount} active` : undefined}
          onClick={() => (open ? closePanel() : openPanel())}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14">
            <path d="M1.5 3h13M4 8h8M6.5 13h3" stroke="currentColor" strokeWidth="1.6" />
          </svg>
          Filters
          {activeCount > 0 && <span className="review-filters-count">{activeCount}</span>}
        </button>

        {activeCount > 0 && (
          <ul className="review-filters-chips" aria-label="Active filters">
            {ratingChip && (
              <li className="review-filters-chip">
                {ratingChip}
                <button
                  type="button"
                  aria-label={`Remove filter: ${ratingChip}`}
                  onClick={removeRating}
                >
                  ×
                </button>
              </li>
            )}
            {dateChip && (
              <li className="review-filters-chip">
                {dateChip}
                <button
                  type="button"
                  aria-label={`Remove filter: ${dateChip}`}
                  onClick={removeDates}
                >
                  ×
                </button>
              </li>
            )}
            <li>
              <button className="review-filters-clear" type="button" onClick={clearAll}>
                Clear all
              </button>
            </li>
          </ul>
        )}
      </div>

      {open && (
        <form
          id={panelId}
          className="review-filters-panel"
          aria-label="Filter reviews"
          onSubmit={handleSubmit}
          onKeyDown={handleKeyDown}
          noValidate
        >
          <fieldset className="review-filters-group">
            <legend>Rating</legend>
            {renderField('minRating', 'Minimum')}
            {renderField('maxRating', 'Maximum')}
          </fieldset>
          <fieldset className="review-filters-group">
            <legend>Review date</legend>
            {renderField('startDate', 'From')}
            {renderField('endDate', 'To')}
          </fieldset>
          <p className="review-filters-note">Undated reviews are excluded when a date is set.</p>
          <div className="review-filters-footer">
            <button className="button" type="button" onClick={closePanel}>
              Cancel
            </button>
            <button className="button button-primary" type="submit">
              Apply
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
