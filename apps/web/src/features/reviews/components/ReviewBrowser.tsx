import { useEffect, useId, useRef, useState } from 'react';
import type { ReviewDatasetFilters, ReviewDatasetPage } from '@reviewlens/shared';
import { LoadingState } from '../../../components/ui/LoadingState';
import { ApiError } from '../../../lib/api-client';
import { useApi } from '../../../lib/api-context';
import { FALLBACK_MESSAGE } from '../../../lib/errors';
import { getReviewDataset } from '../api';
import { ExportReviewsButton } from './ExportReviewsButton';
import { hasFilters, ReviewFilters } from './ReviewFilters';
import { ReviewMeta } from './ReviewMeta';

interface ReviewBrowserProps {
  targetId: string;
  targetName: string;
  /** A completed ingestion refreshes the current page without resetting applied filters. */
  refreshRevision?: number;
}

type PageResult =
  { requestKey: string; data: ReviewDatasetPage } | { requestKey: string; error: string };

function rangeLabel(
  { page, pageSize, totalCount, unfilteredCount, reviews }: ReviewDatasetPage,
  filtered: boolean,
): string {
  const first = (page - 1) * pageSize + 1;
  const last = first + reviews.length - 1;
  if (!filtered) {
    const noun = totalCount === 1 ? 'review' : 'reviews';
    return `Showing ${first}–${last} of ${totalCount} ${noun}`;
  }
  const noun = totalCount === 1 ? 'matching review' : 'matching reviews';
  return `Showing ${first}–${last} of ${totalCount} ${noun} (${unfilteredCount} in total)`;
}

/**
 * Every review in the active analysis's current saved dataset, one
 * page at a time, newest first. The API supplies the distinct dataset, so the
 * total here matches the review summary. Everything shown is stored data.
 */
export function ReviewBrowser({ targetId, targetName, refreshRevision = 0 }: ReviewBrowserProps) {
  const client = useApi();
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusAfterLoad = useRef(false);
  const [page, setPage] = useState(1);
  // Applied filters only: the form keeps its own draft until Apply.
  const [filters, setFilters] = useState<ReviewDatasetFilters>({});
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<PageResult | null>(null);
  // The last page shown stays visible (but inert) while the next one loads.
  const [shown, setShown] = useState<{ targetId: string; data: ReviewDatasetPage } | null>(null);
  const filterKey = JSON.stringify(filters);
  // Revision invalidates the current request while leaving the browser mounted:
  // applied S3-016 filters and the selected page survive a new ingestion attempt.
  const requestKey = `${targetId}:${page}:${attempt}:${filterKey}:${refreshRevision}`;
  const filtered = hasFilters(filters);

  useEffect(() => {
    let active = true;
    getReviewDataset(client, targetId, page, filters).then(
      (data) => {
        if (!active) return;
        setResult({ requestKey, data });
        setShown({ targetId, data });
      },
      (error: unknown) => {
        if (!active) return;
        setResult({
          requestKey,
          error: error instanceof ApiError ? error.message : FALLBACK_MESSAGE,
        });
      },
    );
    return () => {
      active = false;
    };
  }, [client, targetId, page, filters, requestKey]);

  const current = result?.requestKey === requestKey ? result : null;
  const isLoading = !current;
  const error = current && 'error' in current ? current.error : null;
  const data = shown?.targetId === targetId ? shown.data : null;

  useEffect(() => {
    // After Previous/Next, start the reader at the top of the new page.
    if (current && 'data' in current && focusAfterLoad.current) {
      focusAfterLoad.current = false;
      headingRef.current?.focus();
    }
  }, [current]);

  function goTo(nextPage: number) {
    focusAfterLoad.current = true;
    // Asking again for the page already requested (after an error) retries it.
    if (nextPage === page) setAttempt((n) => n + 1);
    else setPage(nextPage);
  }

  /** New filters start again at page 1 of the matching reviews. */
  function applyFilters(next: ReviewDatasetFilters) {
    setFilters(next);
    setPage(1);
  }

  const clearFilters = () => applyFilters({});

  return (
    <section className="review-browser" aria-labelledby={headingId}>
      <div className="review-browser-heading">
        <h2 id={headingId} ref={headingRef} tabIndex={-1}>
          All saved reviews
        </h2>
        {data && data.unfilteredCount > 0 && <ExportReviewsButton targetId={targetId} />}
      </div>
      <p className="field-hint">
        Every review in {targetName}’s current dataset, newest first. These are the same reviews
        used for the summary and Q&A.
      </p>

      {/* Filtering an empty dataset has nothing to narrow, so the bar waits for reviews. */}
      {data && (data.unfilteredCount > 0 || filtered) && (
        <ReviewFilters applied={filters} onApply={applyFilters} />
      )}

      {isLoading && !data && <LoadingState label="Loading saved reviews…" />}

      {error && (
        <div className="review-browser-error">
          <p className="form-error-summary" role="alert">
            {error}
          </p>
          <button className="button" type="button" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </div>
      )}

      {data && data.unfilteredCount === 0 && (
        <p>No saved reviews yet. Start ingestion to collect reviews for {targetName}.</p>
      )}

      {/* Not an ingestion problem: the reviews are saved, just none match. */}
      {data && data.unfilteredCount > 0 && data.totalCount === 0 && (
        <div className="review-browser-no-match">
          <p>No reviews match the selected filters.</p>
          <p className="field-hint">
            {targetName} still has {data.unfilteredCount} saved{' '}
            {data.unfilteredCount === 1 ? 'review' : 'reviews'}.{' '}
            <button className="review-filters-clear" type="button" onClick={clearFilters}>
              Clear all filters
            </button>
          </p>
        </div>
      )}

      {data && data.totalCount > 0 && data.reviews.length === 0 && (
        <p>
          This page has no reviews.{' '}
          <button className="button" type="button" onClick={() => goTo(1)}>
            Go to the first page
          </button>
        </p>
      )}

      {data && data.reviews.length > 0 && (
        <>
          <p className="review-browser-range" aria-live="polite">
            {rangeLabel(data, hasFilters(data.filters))}
          </p>
          <ol className="review-browser-list" aria-busy={isLoading} aria-labelledby={headingId}>
            {data.reviews.map((review) => (
              <li className="review-browser-item" key={review.id}>
                <ReviewMeta
                  rating={review.rating}
                  reviewerName={review.reviewerName}
                  publishedAt={review.publishedAt}
                  reviewUrl={review.reviewUrl}
                  wasEdited={review.wasEdited}
                />
                <p className="review-browser-text">{review.text}</p>
              </li>
            ))}
          </ol>
        </>
      )}

      {data && data.totalPages > 1 && data.reviews.length > 0 && (
        <nav className="review-browser-pages" aria-label="Review pages">
          <button
            className="button"
            type="button"
            disabled={isLoading || data.page <= 1}
            onClick={() => goTo(data.page - 1)}
          >
            Previous
          </button>
          <span>
            Page {data.page} of {data.totalPages}
          </span>
          {isLoading && <span className="field-hint">Loading…</span>}
          <button
            className="button"
            type="button"
            disabled={isLoading || data.page >= data.totalPages}
            onClick={() => goTo(data.page + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </section>
  );
}
