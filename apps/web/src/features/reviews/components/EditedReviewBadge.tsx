/** Text carries the warning; the pencil is decorative for screen readers. */
export function EditedReviewBadge({ answerMayDiffer = false }: { answerMayDiffer?: boolean }) {
  return (
    <span className="review-edited-badge">
      <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none">
        <path
          d="M3 11.5 10.9 3.6l1.5 1.5-7.9 7.9L2 14l1-2.5Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path
          d="m10 4.5 1.4-1.4a1 1 0 0 1 1.4 0l.1.1a1 1 0 0 1 0 1.4L11.5 6"
          stroke="currentColor"
          strokeWidth="1.3"
        />
      </svg>
      This review has been edited{answerMayDiffer ? '. Answer may differ.' : ''}
    </span>
  );
}
