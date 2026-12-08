import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../lib/api-client';
import { TargetWorkspacePage } from './TargetWorkspacePage';
import { WorkspaceHomePage } from './WorkspaceHomePage';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const reviewSummary = vi.hoisted(() => ({ get: vi.fn() }));
const reviewDataset = vi.hoisted(() => ({ get: vi.fn() }));
const qaHistory = vi.hoisted(() => ({ get: vi.fn() }));
const quickQuestions = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('../../../lib/api-context', () => ({
  useApi: () => api,
}));
vi.mock('../../reviews/api', () => ({
  getReviewSummary: reviewSummary.get,
  getReviewDataset: reviewDataset.get,
}));
vi.mock('../../qa/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../qa/api')>();
  return { ...actual, getQaHistory: qaHistory.get, loadQuickQuestions: quickQuestions.get };
});

const target = {
  id: 'target-1',
  name: 'My coffee shop',
  platform: 'google_maps' as const,
  sourceUrl: 'https://maps.google.com/?cid=123',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const succeededRun = {
  id: 'run-1',
  targetId: target.id,
  status: 'succeeded' as const,
  errorCode: null,
  reviewCount: 12,
  editedCount: 0,
  skippedCount: 0,
  startedAt: '2026-01-02T00:00:00.000Z',
  completedAt: '2026-01-02T00:01:00.000Z',
};

const emptySummary = {
  target: { id: target.id, name: target.name, platform: 'google_maps' },
  reviewCount: 0,
  averageRating: null,
};

const savedQuestion = (id: string, hasEditedReview = false, about = target) => ({
  id,
  question: 'What changed?',
  createdAt: '2026-12-01T00:00:00.000Z',
  target: { id: about.id, name: about.name, platform: 'google_maps' },
  outcome: 'grounded_answer',
  answer: `${id} saved answer.`,
  reviewCount: 1,
  context: { reviewsUsed: 1, truncated: false },
  evidence: [],
  relevantReviews: [],
  hasEditedReview,
});

function renderPage(targetId = target.id) {
  return render(
    <MemoryRouter initialEntries={[`/analysis-targets/${targetId}`]}>
      <Routes>
        <Route path="analysis-targets" element={<WorkspaceHomePage />} />
        <Route
          path="analysis-targets/:targetId"
          element={
            <>
              <Link to="/analysis-targets/target-2">Other target</Link>
              <TargetWorkspacePage />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe('TargetWorkspacePage', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.post.mockReset();
    api.patch.mockReset();
    api.delete.mockReset();
    reviewSummary.get.mockReset();
    reviewDataset.get.mockReset();
    qaHistory.get.mockReset();
    qaHistory.get.mockResolvedValue([]);
    quickQuestions.get
      .mockReset()
      .mockResolvedValue({ isSetUp: false, questions: [], suggestions: [] });
    reviewDataset.get.mockResolvedValue({
      target: { id: target.id, name: target.name, platform: 'google_maps' },
      reviews: [],
      page: 1,
      pageSize: 20,
      totalCount: 0,
      totalPages: 0,
      filters: {},
      unfilteredCount: 0,
    });
    reviewSummary.get.mockResolvedValue({
      target: { id: target.id, name: target.name, platform: 'google_maps' },
      reviewCount: 12,
      averageRating: 4.25,
    });
  });

  describe('saved quick questions', () => {
    const questions = ['How is the coffee?', 'What about service?'];
    function openWorkspace(options = { isSetUp: true, questions }) {
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
      quickQuestions.get.mockResolvedValue(options);
      renderPage();
    }

    it('sends the selection sequentially in saved order and shows the newest answer first', async () => {
      let finishFirst!: (value: ReturnType<typeof savedQuestion>) => void;
      api.post
        .mockReturnValueOnce(
          new Promise((resolve) => {
            finishFirst = resolve;
          }),
        )
        .mockResolvedValueOnce(savedQuestion('second'));
      openWorkspace();
      const picker = within(await screen.findByRole('group', { name: 'Quick questions' }));
      const first = picker.getByRole('button', { name: questions[0] });
      fireEvent.click(picker.getByRole('button', { name: questions[1] }));
      fireEvent.click(first);
      fireEvent.click(screen.getByRole('button', { name: 'Ask 2 questions' }));
      expect(first).toBeDisabled();
      expect(screen.getByText('Asking 1 of 2…')).toBeInTheDocument();
      expect(api.post.mock.calls).toEqual([
        ['/api/analysis-targets/target-1/qa', { question: questions[0] }],
      ]);
      await act(async () => finishFirst(savedQuestion('first')));
      await screen.findByText('second saved answer.');
      expect(api.post.mock.calls[1]).toEqual([
        '/api/analysis-targets/target-1/qa',
        { question: questions[1] },
      ]);
      const history = within(screen.getByRole('list', { name: 'Question history' })).getAllByRole(
        'listitem',
      );
      expect(history).toHaveLength(2);
      // Requests keep the saved order, while S3-025 intentionally renders newest answers first.
      expect(history[0]).toHaveTextContent(questions[1]!);
      expect(history[1]).toHaveTextContent(questions[0]!);
    });

    it('clears selected buttons when the user types, including after the input is emptied', async () => {
      openWorkspace();
      fireEvent.click(await screen.findByRole('button', { name: questions[0] }));
      const input = screen.getByRole('textbox', { name: 'Your question' });
      fireEvent.change(input, { target: { value: 'My own question' } });
      expect(screen.queryByRole('group', { name: 'Quick questions' })).toBeNull();
      fireEvent.change(input, { target: { value: '' } });
      expect(screen.getByRole('button', { name: questions[0] })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      expect(screen.getByRole('button', { name: 'Ask question' })).toBeDisabled();
    });

    it('names the failed question and still saves the next answer', async () => {
      api.post
        .mockRejectedValueOnce(new Error('provider failed'))
        .mockResolvedValueOnce(savedQuestion('second'));
      openWorkspace();
      for (const question of questions)
        fireEvent.click(await screen.findByRole('button', { name: question }));
      fireEvent.click(screen.getByRole('button', { name: 'Ask 2 questions' }));
      await screen.findByText('second saved answer.');
      expect(screen.getByRole('alert')).toHaveTextContent(questions[0]!);
    });

    it('shows the setup prompt for a new user', async () => {
      openWorkspace({ isSetUp: false, questions: [] });
      expect(await screen.findByRole('link', { name: 'Set up quick questions' })).toHaveAttribute(
        'href',
        '/quick-questions',
      );
      expect(screen.queryByRole('group', { name: 'Quick questions' })).toBeNull();
    });

    it('keeps an intentionally empty saved list distinct from first-time setup', async () => {
      openWorkspace({ isSetUp: true, questions: [] });
      const input = await screen.findByRole('textbox', { name: 'Your question' });
      await waitFor(() => expect(input).toBeEnabled());
      expect(screen.queryByText(/Set up quick questions/)).toBeNull();
      expect(screen.getByRole('link', { name: 'Edit quick questions' })).toHaveAttribute(
        'href',
        '/quick-questions',
      );
      expect(screen.queryByRole('group', { name: 'Quick questions' })).toBeNull();
    });

    it('stops the remaining batch when the user changes analysis', async () => {
      let finish!: (value: ReturnType<typeof savedQuestion>) => void;
      api.post.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      openWorkspace();
      for (const question of questions)
        fireEvent.click(await screen.findByRole('button', { name: question }));
      fireEvent.click(screen.getByRole('button', { name: 'Ask 2 questions' }));
      api.get
        .mockResolvedValueOnce({ ...target, id: 'target-2', name: 'Second cafe' })
        .mockResolvedValueOnce(null);
      fireEvent.click(screen.getByRole('link', { name: 'Other target' }));
      await screen.findByRole('heading', { name: 'Second cafe' });
      await act(async () => finish(savedQuestion('first')));
      expect(api.post).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('first saved answer.')).toBeNull();
    });

    it('disables quick questions when there are no saved reviews', async () => {
      reviewSummary.get.mockResolvedValue(emptySummary);
      openWorkspace();
      expect(await screen.findByRole('button', { name: questions[0] })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Ask question' })).toBeDisabled();
    });

    it('keeps typed Q&A working if the saved list cannot load', async () => {
      quickQuestions.get.mockRejectedValueOnce(new Error('unavailable'));
      api.post.mockResolvedValueOnce(savedQuestion('typed'));
      openWorkspace();
      await screen.findByText(/Quick questions could not be loaded/);
      fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), {
        target: { value: 'Typed question?' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));
      expect(await screen.findByText('typed saved answer.')).toBeVisible();
    });
  });

  it.each([
    ['failed', { ...succeededRun, status: 'failed', reviewCount: 0, errorCode: 'PROVIDER_ERROR' }],
    ['succeeded with zero new reviews', { ...succeededRun, reviewCount: 0 }],
  ])('uses the saved count rather than a latest run that %s', async (_label, run) => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(run);
    renderPage();

    const summary = await screen.findByRole('region', { name: 'Saved review summary' });
    expect(summary).toHaveTextContent('Reviews in active dataset12');
    expect(summary).toHaveTextContent('Average rating4.3 out of 5');
    expect(reviewSummary.get).toHaveBeenCalledWith(api, target.id);
    expect(screen.getByText(run.status === 'failed' ? 'Failed' : 'Succeeded')).toBeInTheDocument();
    const question = screen.getByRole('textbox', { name: 'Your question' });
    expect(question).toBeEnabled();
    fireEvent.change(question, { target: { value: 'What do customers like?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/api/analysis-targets/target-1/qa', {
        question: 'What do customers like?',
      }),
    );
  });

  // S3-010 keeps accumulated data separate from the latest attempt in the same
  // ingestion panel, where users decide whether another fetch is necessary.
  it('shows the accumulated dataset beside a zero-insert successful attempt', async () => {
    api.get
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce({ ...succeededRun, reviewCount: 0, editedCount: 0 });
    renderPage();

    const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
    expect(ingestion).toHaveTextContent(
      'Current accumulated dataset: 12 saved reviews, 4.3 average rating.',
    );
    expect(ingestion).toHaveTextContent('0 reviews saved in this run.');
  });

  it('updates the ingestion panel from per-run inserts to the refreshed accumulated total', async () => {
    reviewSummary.get
      .mockResolvedValueOnce({ ...emptySummary, reviewCount: 2, averageRating: 4 })
      .mockResolvedValueOnce({ ...emptySummary, reviewCount: 3, averageRating: 4.5 });
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post.mockResolvedValueOnce({ ...succeededRun, id: 'run-2', reviewCount: 1 });
    renderPage();

    const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
    expect(ingestion).toHaveTextContent('Current accumulated dataset: 2 saved reviews');
    fireEvent.click(within(ingestion).getByRole('button', { name: 'Fetch Latest Reviews' }));

    await waitFor(() =>
      expect(ingestion).toHaveTextContent(
        'Current accumulated dataset: 3 saved reviews, 4.5 average rating.',
      ),
    );
    expect(ingestion).toHaveTextContent('1 reviews saved in this run.');
  });

  it('keeps the confirmed accumulated dataset visible while a refresh is pending', async () => {
    let complete!: (run: typeof succeededRun) => void;
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post.mockImplementationOnce(() => new Promise((resolve) => (complete = resolve)));
    renderPage();

    const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
    fireEvent.click(within(ingestion).getByRole('button', { name: 'Fetch Latest Reviews' }));
    expect(ingestion).toHaveTextContent(
      'Current accumulated dataset: 12 saved reviews, 4.3 average rating.',
    );
    expect(ingestion).toHaveTextContent('Latest ingestion attempt: In progress');
    expect(ingestion).not.toHaveTextContent('12 reviews saved in this run.');
    complete({ ...succeededRun, id: 'run-2', reviewCount: 0 });
    await screen.findByText('0 reviews saved in this run.');
  });

  it('shows a failed latest attempt separately from the still-current saved dataset', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce({
      ...succeededRun,
      status: 'failed',
      reviewCount: 0,
      errorCode: 'PROVIDER_ERROR',
    });
    renderPage();

    const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
    expect(ingestion).toHaveTextContent(
      'Current accumulated dataset: 12 saved reviews, 4.3 average rating.',
    );
    expect(ingestion).toHaveTextContent('Latest ingestion attempt: Failed');
    expect(ingestion).toHaveTextContent('The review service could not provide results.');
  });

  // S3-012 keeps failed-attempt feedback and the last known-good dataset visible
  // together, so a zero-row failed run cannot be mistaken for an empty workspace.
  it('shows a safe retained-data alert while summary, browser, Q&A, and retry remain usable', async () => {
    reviewDataset.get.mockResolvedValue({
      target: { id: target.id, name: target.name, platform: 'google_maps' },
      reviews: [
        {
          id: 'saved-review',
          text: 'The prior saved review remains browsable.',
          rating: 5,
          reviewerName: 'Saved reviewer',
          publishedAt: '2026-01-01',
          reviewUrl: null,
        },
      ],
      page: 1,
      pageSize: 20,
      totalCount: 1,
      totalPages: 1,
      unfilteredCount: 1,
      filters: {},
    });
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post
      .mockResolvedValueOnce({
        ...succeededRun,
        id: 'failed-refresh',
        status: 'failed',
        errorCode: 'PROVIDER_ERROR',
        reviewCount: 0,
        providerDetails: 'SerpApi key rejected',
        databaseDetails: 'Prisma connection string',
      })
      .mockResolvedValueOnce(savedQuestion('answer-after-failure'));
    renderPage();

    const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
    const browser = await screen.findByRole('region', { name: 'All saved reviews' });
    expect(browser).toHaveTextContent('The prior saved review remains browsable.');
    fireEvent.click(within(ingestion).getByRole('button', { name: 'Fetch Latest Reviews' }));

    const alert = await within(ingestion).findByRole('alert');
    expect(alert).toHaveTextContent('Re-ingestion failed. Your previous data remains available.');
    expect(alert).toHaveTextContent(
      'The review service could not provide results. Please try again later.',
    );
    expect(alert.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(ingestion).toHaveTextContent('Current accumulated dataset: 12 saved reviews');
    expect(browser).toHaveTextContent('The prior saved review remains browsable.');
    expect(within(ingestion).getByRole('button', { name: 'Fetch Latest Reviews' })).toBeEnabled();

    const question = screen.getByRole('textbox', { name: 'Your question' });
    expect(question).toBeEnabled();
    fireEvent.change(question, { target: { value: 'Can I still use my saved reviews?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    expect(api.post).toHaveBeenLastCalledWith('/api/analysis-targets/target-1/qa', {
      question: 'Can I still use my saved reviews?',
    });
    expect(
      screen.queryByText(/SerpApi key rejected|Prisma connection string/),
    ).not.toBeInTheDocument();
  });

  it('does not claim previous data remains after a first-ever failed ingestion', async () => {
    reviewSummary.get.mockResolvedValue(emptySummary);
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.post.mockResolvedValueOnce({
      ...succeededRun,
      id: 'first-failure',
      status: 'failed',
      errorCode: 'PROVIDER_TIMEOUT',
      reviewCount: 0,
    });
    renderPage();

    const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
    fireEvent.click(within(ingestion).getByRole('button', { name: 'Start ingestion' }));
    expect(await within(ingestion).findByRole('alert')).toHaveTextContent(
      'The review source timed out. Please try again later.',
    );
    expect(ingestion).not.toHaveTextContent('Your previous data remains available');
    expect(within(ingestion).getByRole('button', { name: 'Fetch Latest Reviews' })).toBeEnabled();
  });

  it('does not show a failed re-ingestion alert for a successful partial refresh', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post.mockResolvedValueOnce({
      ...succeededRun,
      id: 'partial-refresh',
      errorCode: 'PROVIDER_TIMEOUT',
      reviewCount: 1,
    });
    renderPage();

    const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
    fireEvent.click(within(ingestion).getByRole('button', { name: 'Fetch Latest Reviews' }));
    expect(await within(ingestion).findByRole('alert')).toHaveTextContent(
      'Collection stopped early',
    );
    expect(ingestion).toHaveTextContent('Partially succeeded');
    expect(ingestion).not.toHaveTextContent('Re-ingestion failed');
    expect(ingestion).not.toHaveTextContent('Your previous data remains available');
  });

  it('removes the failed re-ingestion alert after a later retry succeeds', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post
      .mockResolvedValueOnce({
        ...succeededRun,
        id: 'failed-refresh',
        status: 'failed',
        errorCode: 'PROVIDER_QUOTA_EXHAUSTED',
        reviewCount: 0,
      })
      .mockResolvedValueOnce({ ...succeededRun, id: 'successful-retry', reviewCount: 0 });
    renderPage();

    const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
    fireEvent.click(within(ingestion).getByRole('button', { name: 'Fetch Latest Reviews' }));
    expect(
      await within(ingestion).findByText(/Your previous data remains available/),
    ).toBeInTheDocument();

    fireEvent.click(within(ingestion).getByRole('button', { name: 'Fetch Latest Reviews' }));
    await waitFor(() => expect(ingestion).toHaveTextContent('Latest ingestion attempt: Succeeded'));
    expect(ingestion).not.toHaveTextContent('Re-ingestion failed');
    expect(ingestion).not.toHaveTextContent('Your previous data remains available');
  });

  it('labels an accumulated total as last confirmed when its refresh fails', async () => {
    reviewSummary.get
      .mockResolvedValueOnce({ ...emptySummary, reviewCount: 3, averageRating: 4 })
      .mockRejectedValueOnce(new ApiError(503, 'Unavailable'));
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post.mockResolvedValueOnce({ ...succeededRun, id: 'run-2', reviewCount: 0 });
    renderPage();

    const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
    fireEvent.click(within(ingestion).getByRole('button', { name: 'Fetch Latest Reviews' }));
    await waitFor(() =>
      expect(ingestion).toHaveTextContent(
        'Last confirmed current dataset: 3 saved reviews, 4.0 average rating.',
      ),
    );
    expect(ingestion).not.toHaveTextContent('Current accumulated dataset: 0');
  });

  it('renames the loaded workspace while preserving its summary and current question', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.patch.mockResolvedValue({ ...target, name: 'Lunch spots' });
    renderPage();
    const question = await screen.findByRole('textbox', { name: 'Your question' });
    fireEvent.change(question, { target: { value: 'How are the portions?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename analysis' }));
    const name = screen.getByRole('textbox', { name: 'Analysis name' });
    expect(name).toHaveValue(target.name);
    fireEvent.change(name, { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: 'Save name' })).toBeDisabled();
    fireEvent.change(name, { target: { value: '  Lunch spots  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByRole('heading', { name: 'Lunch spots' })).toBeInTheDocument();
    expect(api.patch).toHaveBeenCalledWith('/api/analysis-targets/target-1', {
      name: 'Lunch spots',
    });
    expect(question).toHaveValue('How are the portions?');
    expect(screen.getByRole('region', { name: 'Saved review summary' })).toHaveTextContent(
      '4.3 out of 5',
    );
  });

  it('keeps the saved name on a failed rename and lets the user cancel the draft', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.patch.mockRejectedValue(new ApiError(503, 'Try again later.'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Rename analysis' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Analysis name' }), {
      target: { value: 'Edited' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again later.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: target.name })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('saves a separate named copy with a link to its new workspace', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.post.mockResolvedValueOnce({ ...target, id: 'copy-id', name: 'Second study' });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Save as' }));
    const submit = screen.getByRole('button', { name: 'Save copy' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Analysis name' }), {
      target: { value: ' Second study ' },
    });
    fireEvent.click(submit);
    expect(await screen.findByRole('link', { name: 'Open Second study' })).toHaveAttribute(
      'href',
      '/analysis-targets/copy-id',
    );
    expect(api.post).toHaveBeenCalledWith('/api/analysis-targets/target-1/copies', {
      name: 'Second study',
    });
    expect(screen.getByRole('heading', { name: target.name })).toBeInTheDocument();
  });

  it('asks before deleting and leaves the analysis intact on cancel', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Delete analysis' }));
    const confirmation = screen.getByRole('form', { name: 'Confirm analysis deletion' });
    expect(confirmation).toHaveTextContent(target.name);
    expect(confirmation).toHaveTextContent('saved reviews, ingestion history, and Q&A history');
    expect(api.delete).not.toHaveBeenCalled();

    fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('form', { name: 'Confirm analysis deletion' })).toBeNull();
    expect(screen.getByRole('heading', { name: target.name })).toBeInTheDocument();
    expect(api.delete).not.toHaveBeenCalled();
  });

  it('shows a delete failure and returns to the refreshed list after a successful retry', async () => {
    const other = { ...target, id: 'target-2', name: 'Other coffee shop' };
    api.get
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce([other]);
    api.delete
      .mockRejectedValueOnce(new ApiError(503, 'Try again later.'))
      .mockResolvedValueOnce(undefined);
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Delete analysis' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again later.');
    expect(screen.getByRole('heading', { name: target.name })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
    expect(await screen.findByRole('link', { name: other.name })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Saved analyses' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: target.name })).toBeNull();
    expect(api.delete.mock.calls).toEqual([
      ['/api/analysis-targets/target-1'],
      ['/api/analysis-targets/target-1'],
    ]);
  });

  it('refreshes the saved list if the user opens it while deletion is pending', async () => {
    let finishDeletion!: () => void;
    api.get
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce([target])
      .mockResolvedValueOnce([]);
    api.delete.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDeletion = resolve;
        }),
    );
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Delete analysis' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
    expect(screen.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
    fireEvent.click(screen.getByRole('link', { name: /All analysis targets/ }));
    expect(await screen.findByRole('link', { name: target.name })).toBeInTheDocument();

    await act(async () => finishDeletion());
    expect(await screen.findByText('You haven’t created any targets yet.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: target.name })).toBeNull();
  });

  it('leaves a different analysis open if deletion finishes after switching', async () => {
    const other = { ...target, id: 'target-2', name: 'Other coffee shop' };
    let finishDeletion!: () => void;
    api.get
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(other)
      .mockResolvedValueOnce(null);
    api.delete.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDeletion = resolve;
        }),
    );
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Delete analysis' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
    fireEvent.click(screen.getByRole('link', { name: 'Other target' }));
    expect(await screen.findByRole('heading', { name: other.name })).toBeInTheDocument();

    await act(async () => finishDeletion());
    expect(screen.getByRole('heading', { name: other.name })).toBeInTheDocument();
    expect(api.delete).toHaveBeenCalledExactlyOnceWith('/api/analysis-targets/target-1');
  });

  it('shows zero and no rating for an empty saved dataset', async () => {
    reviewSummary.get.mockResolvedValueOnce(emptySummary);
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    renderPage();

    const summary = await screen.findByRole('region', { name: 'Saved review summary' });
    expect(summary).toHaveTextContent('Reviews in active dataset0');
    expect(summary).toHaveTextContent('No rating yet');
    const qa = screen.getByRole('region', { name: 'Review Q&A' });
    expect(qa).toHaveTextContent('Use Start ingestion to add reviews');
    expect(within(qa).getByRole('textbox', { name: 'Your question' })).toBeDisabled();
    expect(within(qa).getByRole('button', { name: 'Ask question' })).toBeDisabled();
    fireEvent.submit(within(qa).getByRole('button', { name: 'Ask question' }).closest('form')!);
    expect(api.post).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Start ingestion' })).toBeEnabled();
  });

  it.each([
    [
      'failed',
      { ...succeededRun, status: 'failed', reviewCount: 0, errorCode: 'PROVIDER_ERROR' },
      'latest ingestion attempt failed',
    ],
    [
      'running',
      { ...succeededRun, status: 'running', reviewCount: 0, completedAt: null },
      'Ingestion is in progress',
    ],
    [
      'succeeded with no saved reviews',
      { ...succeededRun, reviewCount: 0 },
      'Use Start ingestion to add reviews',
    ],
  ])(
    'keeps Q&A unavailable for an empty dataset when the run is %s',
    async (_label, run, guidance) => {
      reviewSummary.get.mockResolvedValueOnce(emptySummary);
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(run);
      renderPage();

      const qa = await screen.findByRole('region', { name: 'Review Q&A' });
      await waitFor(() => expect(qa).toHaveTextContent(guidance));
      expect(within(qa).getByRole('textbox', { name: 'Your question' })).toBeDisabled();
      fireEvent.submit(within(qa).getByRole('button', { name: 'Ask question' }).closest('form')!);
      expect(api.post).not.toHaveBeenCalled();
      if (run.status === 'failed') {
        expect(qa).toHaveTextContent('Retry with Start ingestion');
        expect(screen.getByRole('region', { name: 'Review ingestion' })).toHaveTextContent(
          'The review service could not provide results.',
        );
      }
    },
  );

  it('refreshes the saved summary after ingestion succeeds', async () => {
    reviewSummary.get.mockResolvedValueOnce(emptySummary).mockResolvedValueOnce({
      target: { id: target.id, name: target.name, platform: 'google_maps' },
      reviewCount: 2,
      averageRating: 3.5,
    });
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.post.mockResolvedValueOnce(succeededRun);
    renderPage();

    await screen.findByText('No rating yet');
    expect(screen.getByRole('textbox', { name: 'Your question' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Start ingestion' }));
    expect(await screen.findByText('3.5 out of 5')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('12 reviews saved in this run.')).toBeInTheDocument();
    expect(reviewSummary.get).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('textbox', { name: 'Your question' })).toBeEnabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), {
      target: { value: 'What changed?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/api/analysis-targets/target-1/qa', {
        question: 'What changed?',
      }),
    );
  });

  it('does not present a saved-review count when its request fails', async () => {
    reviewSummary.get.mockRejectedValueOnce(new ApiError(503, 'Internal error'));
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load the saved review summary. Try again.',
    );
    expect(screen.queryByText('12')).not.toBeInTheDocument();
    expect(screen.queryByText('Internal error')).not.toBeInTheDocument();
    const qa = screen.getByRole('region', { name: 'Review Q&A' });
    expect(qa).toHaveTextContent('Could not confirm saved reviews');
    expect(qa).not.toHaveTextContent('There are no saved reviews yet');
    expect(within(qa).getByRole('textbox', { name: 'Your question' })).toBeDisabled();
    fireEvent.submit(within(qa).getByRole('button', { name: 'Ask question' }).closest('form')!);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('keeps the last saved reviews available while the saved summary refreshes', async () => {
    let finishSummary!: (value: typeof emptySummary) => void;
    reviewSummary.get
      .mockResolvedValueOnce({ ...emptySummary, reviewCount: 1 })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishSummary = resolve;
          }),
      );
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.post.mockResolvedValueOnce(succeededRun);
    renderPage();

    await screen.findByText('Reviews in active dataset');
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Your question' })).toBeEnabled(),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), {
      target: { value: 'Can I ask this?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));
    const qa = screen.getByRole('region', { name: 'Review Q&A' });
    await waitFor(() => expect(reviewSummary.get).toHaveBeenCalledTimes(2));
    expect(qa).not.toHaveTextContent('There are no saved reviews yet');
    expect(within(qa).getByRole('textbox', { name: 'Your question' })).toBeEnabled();
    expect(screen.getByRole('region', { name: 'Saved review summary' })).toHaveTextContent(
      'Reviews in active dataset1',
    );
    fireEvent.submit(within(qa).getByRole('button', { name: 'Ask question' }).closest('form')!);
    expect(api.post).toHaveBeenCalledTimes(2);
    finishSummary(emptySummary);
    await waitFor(() => expect(qa).toHaveTextContent('There are no saved reviews yet'));
    expect(within(qa).getByRole('button', { name: 'Ask question' })).toBeDisabled();
  });

  it('shows the Q&A section but does not assume zero while the initial summary loads', async () => {
    let finishSummary!: (value: typeof emptySummary) => void;
    reviewSummary.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSummary = resolve;
        }),
    );
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    renderPage();

    const qa = await screen.findByRole('region', { name: 'Review Q&A' });
    expect(qa).toHaveTextContent('Checking saved reviews');
    expect(qa).not.toHaveTextContent('There are no saved reviews yet');
    expect(within(qa).getByRole('textbox', { name: 'Your question' })).toBeDisabled();
    fireEvent.submit(within(qa).getByRole('button', { name: 'Ask question' }).closest('form')!);
    expect(api.post).not.toHaveBeenCalled();
    finishSummary(emptySummary);
    await waitFor(() => expect(qa).toHaveTextContent('Use Start ingestion'));
  });

  it('keeps Q&A disabled and ingestion retry available after an unsuccessful attempt', async () => {
    reviewSummary.get.mockResolvedValue(emptySummary);
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.post.mockResolvedValueOnce({
      ...succeededRun,
      status: 'failed',
      reviewCount: 0,
      errorCode: 'PROVIDER_ERROR',
    });
    renderPage();

    await screen.findByText('No rating yet');
    fireEvent.click(screen.getByRole('button', { name: 'Start ingestion' }));
    const qa = screen.getByRole('region', { name: 'Review Q&A' });
    await waitFor(() => expect(qa).toHaveTextContent('Retry with Start ingestion'));
    expect(within(qa).getByRole('textbox', { name: 'Your question' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Fetch Latest Reviews' })).toBeEnabled();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('reloads saved reviews even when an ingestion request reports failure', async () => {
    reviewSummary.get
      .mockResolvedValueOnce({
        target: { id: target.id, name: target.name, platform: 'google_maps' },
        reviewCount: 1,
        averageRating: 5,
      })
      .mockResolvedValueOnce({
        target: { id: target.id, name: target.name, platform: 'google_maps' },
        reviewCount: 2,
        averageRating: 3,
      });
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    api.post.mockRejectedValueOnce(new ApiError(500, 'Something went wrong on our side.'));
    renderPage();

    await screen.findByText('5.0 out of 5');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));
    expect(screen.getByText('5.0 out of 5')).toBeInTheDocument();
    expect(await screen.findByText('3.0 out of 5')).toBeInTheDocument();
    expect(reviewSummary.get).toHaveBeenCalledTimes(2);
  });

  it('shows a pending refresh without hiding saved reviews or allowing a second click', async () => {
    let complete!: (run: typeof succeededRun) => void;
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    renderPage();
    await screen.findByText('4.3 out of 5');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));
    expect(screen.getByRole('button', { name: 'Fetching Latest Reviews…' })).toBeDisabled();
    expect(screen.getByRole('region', { name: 'Review ingestion' })).toHaveTextContent(
      'Latest ingestion attempt: In progress',
    );
    expect(screen.queryByText('12 reviews saved in this run.')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Saved review summary' })).toHaveTextContent(
      'Reviews in active dataset12',
    );
    expect(screen.getByRole('region', { name: 'All saved reviews' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Fetching Latest Reviews…' }));
    expect(api.post).toHaveBeenCalledTimes(1);
    complete({ ...succeededRun, id: 'run-2', reviewCount: 0 });
    expect(await screen.findByText('0 reviews saved in this run.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Saved review summary' })).toHaveTextContent(
      'Reviews in active dataset12',
    );
  });

  it('keeps saved reviews usable and shows an honest warning after a partial refresh', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post.mockResolvedValueOnce({
      ...succeededRun,
      id: 'run-2',
      reviewCount: 1,
      errorCode: 'PROVIDER_TIMEOUT',
    });
    renderPage();
    await screen.findByText('4.3 out of 5');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));
    expect(await screen.findByText('Partially succeeded')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Collection stopped early');
    expect(screen.getByRole('region', { name: 'Saved review summary' })).toHaveTextContent(
      'Reviews in active dataset12',
    );
    expect(screen.getByRole('textbox', { name: 'Your question' })).toBeEnabled();
  });

  it('shows the last confirmed saved total when the post-refresh summary read fails', async () => {
    reviewSummary.get
      .mockResolvedValueOnce({ ...emptySummary, reviewCount: 3, averageRating: 4 })
      .mockRejectedValueOnce(new ApiError(503, 'Unavailable'));
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post.mockResolvedValueOnce({ ...succeededRun, id: 'run-2', reviewCount: 0 });
    renderPage();
    await screen.findByText('4.0 out of 5');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));
    expect(await screen.findByText(/Showing the last confirmed summary/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Saved review summary' })).toHaveTextContent(
      'Reviews in active dataset3',
    );
    expect(screen.getByRole('region', { name: 'All saved reviews' })).toBeInTheDocument();
  });

  it('shows the active target and its latest ingestion state', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);

    renderPage();

    expect(await screen.findByRole('heading', { name: target.name })).toBeInTheDocument();
    expect(screen.getByText('Google Maps')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: target.sourceUrl })).toHaveAttribute(
      'href',
      target.sourceUrl,
    );
    expect(await screen.findByText('12 reviews saved in this run.')).toBeInTheDocument();
    expect(screen.getByText('Latest ingestion attempt:')).toBeInTheDocument();
    expect(screen.getByText('Succeeded')).toBeInTheDocument();
    expect(api.get).toHaveBeenNthCalledWith(1, '/api/analysis-targets/target-1');
    expect(api.get).toHaveBeenNthCalledWith(
      2,
      '/api/analysis-targets/target-1/ingestion-runs/latest',
    );
  });

  it('shows a per-run saved count for a completed ingestion', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.post.mockResolvedValueOnce(succeededRun);

    renderPage();
    await screen.findByText('No ingestion attempt yet');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));

    expect(await screen.findByText('12 reviews saved in this run.')).toBeInTheDocument();
    expect(screen.getByText('0 reviews edited in this run.')).toBeInTheDocument();
    expect(screen.getByText('Succeeded')).toBeInTheDocument();
  });

  it('shows the new edited count separately from newly saved reviews', async () => {
    api.get
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce({ ...succeededRun, reviewCount: 0, editedCount: 2 });
    renderPage();
    expect(await screen.findByText('0 reviews saved in this run.')).toBeInTheDocument();
    expect(screen.getByText('2 reviews edited in this run.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Saved review summary' })).toHaveTextContent(
      'Reviews in active dataset12',
    );
  });

  it('does not invent a zero edit count for an older successful run', async () => {
    api.get
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce({ ...succeededRun, editedCount: null });
    renderPage();
    expect(
      await screen.findByText('Edited review count was not recorded for this earlier run.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/0 reviews edited in this run/)).not.toBeInTheDocument();
  });

  it('shows newest Q&A first and warns only an older answer with an edited review', async () => {
    const entry = (id: string, hasEditedReview: boolean) => ({
      id,
      question: `${id} question?`,
      createdAt: id === 'old' ? '2026-12-01T00:00:00.000Z' : '2026-12-02T00:00:00.000Z',
      target: { id: target.id, name: target.name, platform: 'google_maps' },
      outcome: 'grounded_answer',
      answer: `${id} saved answer.`,
      reviewCount: 1,
      context: { reviewsUsed: 1, truncated: false },
      evidence: [],
      relevantReviews: [],
      hasEditedReview,
    });
    qaHistory.get.mockResolvedValue([entry('old', true), entry('new', false)]);
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    renderPage();
    const history = await screen.findByRole('list', { name: 'Question history' });
    const items = within(history).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('new question?');
    expect(items[0]).toHaveTextContent('new saved answer.');
    expect(items[1]).toHaveTextContent('old question?');
    expect(items[1]).toHaveTextContent('old saved answer.');
    const responses = within(history).getAllByRole('region', { name: 'ReviewLens response' });
    expect(
      within(responses[0]!).queryByText('This review has been edited. Answer may differ.'),
    ).not.toBeInTheDocument();
    expect(
      within(responses[1]!).getByText('This review has been edited. Answer may differ.'),
    ).toBeInTheDocument();
  });

  it('keeps the rating supplied with an older answer while the current review has new stars', async () => {
    qaHistory.get.mockResolvedValue([
      {
        ...savedQuestion('older', true),
        evidence: [
          {
            reviewId: 'source-review',
            excerpt: 'Earlier opinion.',
            excerptTruncated: false,
            quoteVerified: true,
            rating: 4,
            reviewerName: null,
            publishedAt: null,
            reviewUrl: null,
          },
        ],
      },
    ]);
    reviewDataset.get.mockResolvedValue({
      target: { id: target.id, name: target.name, platform: 'google_maps' },
      reviews: [
        {
          id: 'source-review',
          text: 'Current opinion.',
          rating: 5,
          reviewerName: null,
          publishedAt: null,
          reviewUrl: null,
        },
      ],
      page: 1,
      pageSize: 20,
      totalCount: 1,
      totalPages: 1,
      unfilteredCount: 1,
      filters: {},
    });
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    renderPage();
    const history = await screen.findByRole('list', { name: 'Question history' });
    expect(within(history).getByLabelText('Rated 4 out of 5')).toBeInTheDocument();
    expect(within(history).queryByLabelText('Rated 5 out of 5')).not.toBeInTheDocument();
    expect(
      within(history).getByText('This review has been edited. Answer may differ.'),
    ).toBeInTheDocument();
    const browser = await screen.findByRole('region', { name: 'All saved reviews' });
    expect(within(browser).getByLabelText('Rated 5 out of 5')).toBeInTheDocument();
  });

  it('refreshes older Q&A edit warnings when ingestion finishes, without asking a new question', async () => {
    let finishIngestion!: (run: typeof succeededRun) => void;
    qaHistory.get
      .mockResolvedValueOnce([savedQuestion('earlier')])
      .mockResolvedValueOnce([savedQuestion('earlier', true)]);
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishIngestion = resolve;
        }),
    );
    renderPage();

    expect(await screen.findByText('earlier saved answer.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));
    expect(qaHistory.get).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByText('This review has been edited. Answer may differ.'),
    ).not.toBeInTheDocument();

    finishIngestion({ ...succeededRun, id: 'new-run', reviewCount: 0, editedCount: 1 });
    expect(
      await screen.findByText('This review has been edited. Answer may differ.'),
    ).toBeInTheDocument();
    expect(qaHistory.get).toHaveBeenCalledTimes(2);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(screen.getByText('earlier saved answer.')).toBeInTheDocument();
  });

  it('keeps saved answers visible and reports a safe error if the post-ingestion history read fails', async () => {
    qaHistory.get
      .mockResolvedValueOnce([savedQuestion('earlier')])
      .mockRejectedValueOnce(new ApiError(503, 'Private server details'));
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post.mockResolvedValueOnce({ ...succeededRun, id: 'new-run' });
    renderPage();
    await screen.findByText('earlier saved answer.');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));

    expect(
      await screen.findByText(
        'Could not refresh saved questions. Reload this page to see the latest edit warnings.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('earlier saved answer.')).toBeInTheDocument();
    expect(screen.queryByText('Private server details')).not.toBeInTheDocument();
  });

  it('keeps a newly asked question if it completes during the post-ingestion history read', async () => {
    let finishHistory!: (entries: ReturnType<typeof savedQuestion>[]) => void;
    qaHistory.get.mockResolvedValueOnce([savedQuestion('earlier')]).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishHistory = resolve;
        }),
    );
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
    api.post
      .mockResolvedValueOnce({ ...succeededRun, id: 'new-run' })
      .mockResolvedValueOnce(savedQuestion('newer'));
    renderPage();
    await screen.findByText('earlier saved answer.');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));
    await waitFor(() => expect(qaHistory.get).toHaveBeenCalledTimes(2));

    const question = screen.getByRole('textbox', { name: 'Your question' });
    fireEvent.change(question, { target: { value: 'What changed?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));
    expect(await screen.findByText('newer saved answer.')).toBeInTheDocument();
    finishHistory([savedQuestion('earlier', true)]);
    expect(
      await screen.findByText('This review has been edited. Answer may differ.'),
    ).toBeInTheDocument();
    expect(screen.getByText('newer saved answer.')).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Question history' })).getAllByRole('listitem'),
    ).toHaveLength(2);
  });

  it('ignores an old target’s post-ingestion history response after switching targets', async () => {
    const other = { ...target, id: 'target-2', name: 'Other cafe' };
    let finishOldHistory!: (entries: ReturnType<typeof savedQuestion>[]) => void;
    qaHistory.get.mockImplementation((_client: unknown, id: string) => {
      if (id === other.id) return Promise.resolve([savedQuestion('other', false, other)]);
      if (qaHistory.get.mock.calls.filter((call) => call[1] === target.id).length > 1)
        return new Promise((resolve) => {
          finishOldHistory = resolve;
        });
      return Promise.resolve([savedQuestion('earlier')]);
    });
    api.get.mockImplementation((path: string) => {
      if (path === `/api/analysis-targets/${other.id}`) return Promise.resolve(other);
      if (path.endsWith('/ingestion-runs/latest')) return Promise.resolve(succeededRun);
      return Promise.resolve(target);
    });
    api.post.mockResolvedValueOnce({ ...succeededRun, id: 'new-run' });
    renderPage();
    await screen.findByText('earlier saved answer.');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));
    await waitFor(() => expect(qaHistory.get).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('link', { name: 'Other target' }));
    expect(await screen.findByText('other saved answer.')).toBeInTheDocument();

    finishOldHistory([savedQuestion('earlier', true)]);
    await waitFor(() => expect(screen.getByText('other saved answer.')).toBeInTheDocument());
    expect(screen.queryByText('earlier saved answer.')).not.toBeInTheDocument();
    expect(
      screen.queryByText('This review has been edited. Answer may differ.'),
    ).not.toBeInTheDocument();
  });

  it('shows a persisted running ingestion as in progress', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce({
      ...succeededRun,
      status: 'running',
      reviewCount: 0,
      completedAt: null,
    });

    renderPage();

    expect(await screen.findByText('In progress')).toBeInTheDocument();
    expect(screen.queryByText(/reviews saved in this run/)).not.toBeInTheDocument();
  });

  it('shows skipped records after a partial run without counting them as saved reviews', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce({
      ...succeededRun,
      reviewCount: 2,
      skippedCount: 3,
      errorCode: 'PROVIDER_TIMEOUT',
    });
    renderPage();

    expect(await screen.findByText('2 reviews saved in this run.')).toBeInTheDocument();
    expect(screen.getByText(/3 source records skipped/)).toHaveTextContent(
      'They were not saved by this attempt and do not add to the review summary or Q&A dataset.',
    );
    expect(screen.getByText('Partially succeeded')).toBeInTheDocument();
  });

  it('shows skipped records when no source review could be used', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce({
      ...succeededRun,
      status: 'failed',
      reviewCount: 0,
      skippedCount: 2,
      errorCode: 'SOURCE_NO_REVIEWS',
    });
    renderPage();

    expect(await screen.findByText(/2 source records skipped/)).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.queryByText(/reviews saved in this run/)).not.toBeInTheDocument();
  });

  it.each([
    ['SOURCE_UNRESOLVABLE', 'The Google Maps place link could not be resolved.'],
    ['SOURCE_NO_REVIEWS', 'No usable reviews were found'],
    ['PROVIDER_TIMEOUT', 'The review source timed out.'],
    ['PROVIDER_QUOTA_EXHAUSTED', 'The review service’s search limit was reached.'],
    ['PROVIDER_ERROR', 'The review service could not provide results.'],
    ['PERSISTENCE_ERROR', 'The reviews could not be saved.'],
  ])('reports a failed %s run safely after HTTP 201', async (code, cause) => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.post.mockResolvedValueOnce({
      ...succeededRun,
      status: 'failed',
      errorCode: code,
      reviewCount: 0,
    });

    renderPage();

    expect(await screen.findByText(/No ingestion attempt yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));

    expect(api.post).toHaveBeenCalledWith('/api/analysis-targets/target-1/ingestion-runs', {});
    expect(await screen.findByRole('alert')).toHaveTextContent(cause);
    expect(screen.getByRole('alert')).toHaveTextContent(/try again/i);
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.queryByText(/reviews saved in this run/)).not.toBeInTheDocument();
  });

  it('marks a saved run as partially succeeded when collection stopped early', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce({
      ...succeededRun,
      errorCode: 'PROVIDER_TIMEOUT',
    });

    renderPage();

    expect(await screen.findByText('12 reviews saved in this run.')).toBeInTheDocument();
    expect(screen.getByText('Partially succeeded')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Collection stopped early. The review source timed out.',
    );
    expect(screen.getByRole('textbox', { name: 'Your question' })).toBeEnabled();
  });

  it('does not request ingestion data or show target details when access is denied', async () => {
    api.get.mockRejectedValueOnce(new ApiError(404, 'Analysis target not found.', 'NOT_FOUND'));

    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('Analysis target not found.');
    expect(screen.queryByRole('heading', { name: target.name })).not.toBeInTheDocument();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('keeps the workspace usable when the ingestion state cannot be loaded', async () => {
    api.get.mockResolvedValueOnce(target).mockRejectedValueOnce(new ApiError(500, 'Try again.'));

    renderPage();

    expect(await screen.findByRole('heading', { name: target.name })).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load the current ingestion state. Try again.',
    );
    expect(screen.getByRole('button', { name: 'Fetch Latest Reviews' })).toBeEnabled();
  });

  it('does not claim no ingestion attempt when run status is unavailable and saved reviews are zero', async () => {
    reviewSummary.get.mockResolvedValueOnce(emptySummary);
    api.get.mockResolvedValueOnce(target).mockRejectedValueOnce(new ApiError(500, 'Try again.'));
    renderPage();

    const qa = await screen.findByRole('region', { name: 'Review Q&A' });
    expect(qa).toHaveTextContent('Check the ingestion state and start ingestion');
    expect(qa).not.toHaveTextContent('No ingestion attempt yet');
    expect(within(qa).getByRole('textbox', { name: 'Your question' })).toBeDisabled();
  });

  it('refreshes a persisted failed run after POST 500 instead of presenting an earlier success', async () => {
    api.get
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(succeededRun)
      .mockResolvedValueOnce({
        ...succeededRun,
        id: 'run-2',
        status: 'failed',
        errorCode: 'PERSISTENCE_ERROR',
        reviewCount: 0,
      });
    api.post.mockRejectedValueOnce(new ApiError(500, 'Something went wrong on our side.'));

    renderPage();
    await screen.findByText('12 reviews saved in this run.');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));

    expect(await screen.findByText('Failed')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    expect(
      screen.getByText('The reviews could not be saved. Please try again later.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Something went wrong on our side.')).toBeInTheDocument();
    expect(screen.queryByText('12 reviews saved in this run.')).not.toBeInTheDocument();
    expect(api.get).toHaveBeenNthCalledWith(
      3,
      '/api/analysis-targets/target-1/ingestion-runs/latest',
    );
  });

  it('does not claim an old success if the refresh after POST failure also fails', async () => {
    api.get
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(succeededRun)
      .mockRejectedValueOnce(new ApiError(500, 'Internal database details'));
    api.post.mockRejectedValueOnce(new ApiError(500, 'Something went wrong on our side.'));

    renderPage();
    await screen.findByText('12 reviews saved in this run.');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));

    expect(
      await screen.findByText('Could not confirm the latest ingestion state. Try again.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('12 reviews saved in this run.')).not.toBeInTheDocument();
    expect(screen.queryByText('Internal database details')).not.toBeInTheDocument();
    expect(screen.getByText('Something went wrong on our side.')).toBeInTheDocument();
  });

  it('does not treat the same older successful run as the outcome of a failed POST', async () => {
    api.get
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(succeededRun)
      .mockResolvedValueOnce(succeededRun);
    api.post.mockRejectedValueOnce(new ApiError(500, 'Something went wrong on our side.'));

    renderPage();
    await screen.findByText('12 reviews saved in this run.');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));

    expect(
      await screen.findByText(
        'The latest saved run is from before this request. The outcome of this attempt could not be confirmed. Try again.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('12 reviews saved in this run.')).not.toBeInTheDocument();
    expect(screen.queryByText('Succeeded')).not.toBeInTheDocument();
    expect(screen.getByText('Something went wrong on our side.')).toBeInTheDocument();
  });

  it('ignores an old target’s refresh when navigation changes during a rejected POST', async () => {
    let finishRefresh!: (value: typeof succeededRun) => void;
    api.get
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(succeededRun)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRefresh = resolve;
          }),
      )
      .mockResolvedValueOnce({ ...target, id: 'target-2', name: 'Second target' })
      .mockResolvedValueOnce(null);
    api.post.mockRejectedValueOnce(new ApiError(500, 'Something went wrong on our side.'));

    renderPage();
    await screen.findByText('12 reviews saved in this run.');
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));
    await screen.findByText('Checking the latest ingestion state…');
    fireEvent.click(screen.getByRole('link', { name: 'Other target' }));

    expect(await screen.findByRole('heading', { name: 'Second target' })).toBeInTheDocument();
    finishRefresh(succeededRun);
    await waitFor(() => expect(screen.getByText('No ingestion attempt yet')).toBeInTheDocument());
    expect(screen.queryByText('12 reviews saved in this run.')).not.toBeInTheDocument();
    expect(screen.queryByText('Something went wrong on our side.')).not.toBeInTheDocument();
  });

  describe('clearing Q&A history (S3-008)', () => {
    const entry = {
      id: 'exchange-1',
      question: 'How is the coffee?',
      createdAt: '2026-12-01T10:00:00.000Z',
      target: { id: target.id, name: target.name, platform: 'google_maps' },
      outcome: 'grounded_answer',
      answer: 'The coffee is excellent.',
      reviewCount: 12,
      context: { reviewsUsed: 12, truncated: false },
      evidence: [],
      relevantReviews: [],
    };

    beforeEach(() => {
      api.get.mockImplementation((path: string) =>
        Promise.resolve(path.endsWith('/ingestion-runs/latest') ? succeededRun : target),
      );
      qaHistory.get.mockResolvedValue([entry]);
    });

    async function confirmClear() {
      fireEvent.click(await screen.findByRole('button', { name: 'Clear Q&A history' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm clear history' }));
    }

    it('requires confirmation, clears after success, and keeps the workspace and summary visible', async () => {
      api.post.mockResolvedValue(null);
      renderPage();
      await screen.findByText(entry.answer);
      fireEvent.click(screen.getByRole('button', { name: 'Clear Q&A history' }));
      expect(api.post).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByText(entry.answer)).toBeInTheDocument();
      await confirmClear();
      expect(await screen.findByText('Q&A history cleared.')).toBeInTheDocument();
      expect(api.post).toHaveBeenCalledExactlyOnceWith(
        '/api/analysis-targets/target-1/qa/clear',
        {},
      );
      expect(screen.queryByRole('list', { name: 'Question history' })).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { name: target.name, level: 1 })).toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Saved review summary' })).toHaveTextContent(
        'Reviews in active dataset12',
      );
      expect(screen.getByRole('button', { name: 'Clear Q&A history' })).toBeDisabled();
      expect(screen.getByRole('textbox', { name: 'Your question' })).toBeEnabled();
    });

    it('preserves visible history after a failed clear and allows retrying', async () => {
      api.post.mockRejectedValueOnce(new ApiError(500, 'Could not clear history.'));
      renderPage();
      await screen.findByText(entry.answer);
      await confirmClear();
      expect(await screen.findByText('Could not clear history.')).toBeInTheDocument();
      expect(screen.getByText(entry.answer)).toBeInTheDocument();
      api.post.mockResolvedValueOnce(null);
      fireEvent.click(screen.getByRole('button', { name: 'Confirm clear history' }));
      expect(await screen.findByText('Q&A history cleared.')).toBeInTheDocument();
    });

    it('prevents asking and repeated clears while a clear request is pending', async () => {
      let finish!: (value: null) => void;
      api.post.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      renderPage();
      await screen.findByText(entry.answer);
      fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), {
        target: { value: 'New question?' },
      });
      await confirmClear();
      expect(screen.getByText(entry.answer)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Ask question' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Clearing history…' })).toBeDisabled();
      finish(null);
      await screen.findByText('Q&A history cleared.');
      expect(screen.getByRole('button', { name: 'Ask question' })).toBeEnabled();
    });

    it('disables clearing while a question is being answered', async () => {
      let finish!: (value: typeof entry) => void;
      api.post.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      renderPage();
      await screen.findByText(entry.answer);
      fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), {
        target: { value: 'New question?' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));
      expect(screen.getByRole('button', { name: 'Clear Q&A history' })).toBeDisabled();
      finish({ ...entry, id: 'exchange-2' });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Clear Q&A history' })).toBeEnabled(),
      );
    });

    it.each(['success', 'failure'])(
      'ignores a late clear %s after switching analyses',
      async (outcome) => {
        let finish!: () => void;
        api.post.mockReturnValue(
          new Promise((resolve, reject) => {
            finish = () =>
              outcome === 'success'
                ? resolve(null)
                : reject(new ApiError(500, 'Old clear failed.'));
          }),
        );
        const second = { ...target, id: 'target-2', name: 'Second target' };
        api.get.mockImplementation((path: string) =>
          Promise.resolve(
            path.endsWith('/ingestion-runs/latest')
              ? null
              : path.endsWith('target-2')
                ? second
                : target,
          ),
        );
        qaHistory.get.mockImplementation((_client: unknown, id: string) =>
          Promise.resolve([
            id === target.id
              ? entry
              : {
                  ...entry,
                  id: 'exchange-b',
                  target: { ...entry.target, id },
                  answer: 'Second target answer.',
                },
          ]),
        );
        renderPage();
        await screen.findByText(entry.answer);
        await confirmClear();
        fireEvent.click(screen.getByRole('link', { name: 'Other target' }));
        await screen.findByText('Second target answer.');
        finish();
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Clear Q&A history' })).toBeEnabled(),
        );
        expect(screen.getByText('Second target answer.')).toBeInTheDocument();
        expect(screen.queryByText('Q&A history cleared.')).not.toBeInTheDocument();
        expect(screen.queryByText('Old clear failed.')).not.toBeInTheDocument();
      },
    );
  });

  describe('switching the active target (S2-017)', () => {
    const secondTarget = {
      ...target,
      id: 'target-2',
      name: 'Second target',
      sourceUrl: 'https://maps.google.com/?cid=456',
    };

    it('restores newest questions first and replaces history when switching targets', async () => {
      const historyEntry = (
        id: string,
        analysisTarget: typeof target,
        question: string,
        answer: string,
        createdAt: string,
      ) => ({
        id,
        question,
        createdAt,
        target: {
          id: analysisTarget.id,
          name: analysisTarget.name,
          platform: 'google_maps',
        },
        outcome: 'grounded_answer' as const,
        answer,
        reviewCount: 1,
        context: { reviewsUsed: 1, truncated: false },
        evidence: [],
        relevantReviews: [],
      });
      const targetAHistory = [
        historyEntry(
          'a-1',
          target,
          'What do customers say about battery life?',
          'Battery life is praised.',
          '2026-12-01T10:00:00.000Z',
        ),
        historyEntry(
          'a-2',
          target,
          'What changed after the update?',
          'Some reviewers noticed a change.',
          '2026-12-01T10:01:00.000Z',
        ),
      ];
      const targetBHistory = [
        historyEntry(
          'b-1',
          secondTarget,
          'How is the customer service?',
          'The response is quick.',
          '2026-12-02T10:00:00.000Z',
        ),
      ];
      api.get.mockImplementation((path: string) => {
        if (path === '/api/analysis-targets/target-2') return Promise.resolve(secondTarget);
        if (path.endsWith('/ingestion-runs/latest')) return Promise.resolve(null);
        return Promise.resolve(target);
      });
      qaHistory.get.mockImplementation((_client: unknown, targetId: string) =>
        Promise.resolve(targetId === target.id ? targetAHistory : targetBHistory),
      );
      reviewSummary.get.mockImplementation((_client: unknown, targetId: string) =>
        Promise.resolve({
          target: {
            id: targetId,
            name: targetId === target.id ? target.name : secondTarget.name,
            platform: 'google_maps',
          },
          reviewCount: 1,
          averageRating: 4,
        }),
      );

      renderPage();

      const historyA = await screen.findByRole('list', { name: 'Question history' });
      expect(
        within(historyA)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual([
        expect.stringContaining(targetAHistory[1]!.question),
        expect.stringContaining(targetAHistory[0]!.question),
      ]);
      expect(
        within(historyA)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual([
        expect.stringContaining('Some reviewers noticed a change.'),
        expect.stringContaining('Battery life is praised.'),
      ]);

      fireEvent.click(screen.getByRole('link', { name: 'Other target' }));

      const historyB = await screen.findByRole('list', { name: 'Question history' });
      expect(await screen.findByRole('heading', { name: secondTarget.name })).toBeInTheDocument();
      expect(within(historyB).getAllByRole('listitem')).toHaveLength(1);
      expect(historyB).toHaveTextContent(targetBHistory[0]!.question);
      expect(historyB).toHaveTextContent('The response is quick.');
      expect(historyB).not.toHaveTextContent(targetAHistory[0]!.question);
      expect(historyB).not.toHaveTextContent('Battery life is praised.');
    });

    it('labels the loaded target as the active target', async () => {
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);

      renderPage();

      const heading = await screen.findByRole('heading', { level: 1, name: target.name });
      const header = heading.closest('header');
      expect(header).not.toBeNull();
      expect(within(header!).getByText('Active target · Google Maps reviews')).toBeInTheDocument();
    });

    it('names the target in the ingestion panel above its saved count', async () => {
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);

      renderPage();

      const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
      expect(ingestion).toHaveTextContent(`Reviews for ${target.name}`);
      expect(
        await within(ingestion).findByText('12 reviews saved in this run.'),
      ).toBeInTheDocument();
    });

    it('says whose dataset it is before the first ingestion', async () => {
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);

      renderPage();

      const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
      expect(ingestion).toHaveTextContent(`Reviews for ${target.name}`);
      expect(await within(ingestion).findByText('No ingestion attempt yet')).toBeInTheDocument();
    });

    it('says whose dataset it is when the ingestion state cannot be loaded', async () => {
      api.get.mockResolvedValueOnce(target).mockRejectedValueOnce(new ApiError(500, 'Try again.'));

      renderPage();

      const ingestion = await screen.findByRole('region', { name: 'Review ingestion' });
      expect(ingestion).toHaveTextContent(`Reviews for ${target.name}`);
      expect(within(ingestion).getByRole('alert')).toHaveTextContent(
        'Could not load the current ingestion state. Try again.',
      );
    });

    async function askAbout(question: string) {
      fireEvent.change(await screen.findByRole('textbox', { name: 'Your question' }), {
        target: { value: question },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));
    }

    it('labels a Q&A answer with the target it was answered from', async () => {
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
      api.post.mockResolvedValueOnce({
        target: { id: target.id, name: target.name, platform: 'google_maps' },
        outcome: 'grounded_answer',
        answer: 'Customers praise the espresso.',
        reviewCount: 12,
        context: { reviewsUsed: 12, truncated: false },
      });

      renderPage();
      await askAbout('What do customers like?');

      const response = await screen.findByRole('region', { name: 'ReviewLens response' });
      expect(
        within(response).getByRole('heading', { name: `Answer from ${target.name}’s reviews` }),
      ).toBeInTheDocument();
      expect(within(response).getByText('Customers praise the espresso.')).toBeInTheDocument();
      api.patch.mockResolvedValueOnce({ ...target, name: 'Espresso study' });
      fireEvent.click(screen.getByRole('button', { name: 'Rename analysis' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Analysis name' }), {
        target: { value: 'Espresso study' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
      expect(await screen.findByRole('heading', { name: 'Espresso study' })).toBeInTheDocument();
      expect(within(response).getByText('Customers praise the espresso.')).toBeInTheDocument();
      expect(api.post).toHaveBeenCalledTimes(1);
    });

    it('shows supporting reviews under a grounded answer', async () => {
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
      api.post.mockResolvedValueOnce({
        target: { id: target.id, name: target.name, platform: 'google_maps' },
        outcome: 'grounded_answer',
        answer: 'Customers praise the espresso.',
        reviewCount: 12,
        context: { reviewsUsed: 12, truncated: false },
        evidence: [
          {
            reviewId: 'r1',
            excerpt: 'Best espresso in town',
            excerptTruncated: false,
            rating: 5,
            reviewerName: 'Sam',
            publishedAt: null,
            reviewUrl: null,
          },
        ],
      });

      renderPage();
      await askAbout('What do customers like?');

      const response = await screen.findByRole('region', { name: 'ReviewLens response' });
      const supporting = within(response).getByRole('region', { name: 'Supporting reviews' });
      expect(supporting).toHaveTextContent('“Best espresso in town”');
      expect(supporting).toHaveTextContent('Sam');
    });

    it('lets the user expand every review relevant to a grounded answer', async () => {
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
      const reviewFields = { rating: 4, reviewerName: 'Sam', publishedAt: null, reviewUrl: null };
      api.post.mockResolvedValueOnce({
        target: { id: target.id, name: target.name, platform: 'google_maps' },
        outcome: 'grounded_answer',
        answer: 'Several reviewers praise the espresso.',
        reviewCount: 12,
        context: { reviewsUsed: 12, truncated: false },
        evidence: [
          {
            reviewId: 'r1',
            excerpt: 'Best espresso in town',
            excerptTruncated: false,
            quoteVerified: true,
            ...reviewFields,
          },
        ],
        relevantReviews: [
          { reviewId: 'r1', text: 'Best espresso in town.', cited: true, ...reviewFields },
          {
            reviewId: 'r2',
            text: 'The espresso is rich and smooth.',
            cited: false,
            ...reviewFields,
          },
        ],
      });

      renderPage();
      await askAbout('What do customers like?');

      const response = await screen.findByRole('region', { name: 'ReviewLens response' });
      expect(
        within(response).queryByText('The espresso is rich and smooth.'),
      ).not.toBeInTheDocument();
      fireEvent.click(
        within(response).getByRole('button', { name: 'Show all 2 relevant reviews' }),
      );
      const relevant = within(response).getByRole('region', { name: 'Relevant reviews' });
      expect(relevant).toHaveTextContent('The espresso is rich and smooth.');
      expect(relevant).toHaveTextContent('Quoted above');
    });

    it('shows no supporting reviews with a refusal', async () => {
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
      api.post.mockResolvedValueOnce({
        target: { id: target.id, name: target.name, platform: 'google_maps' },
        outcome: 'out_of_scope_refusal',
        answer: 'I can only answer questions about these reviews.',
        reviewCount: 12,
        context: { reviewsUsed: 12, truncated: false },
        evidence: [],
      });

      renderPage();
      await askAbout('What is the weather?');

      await screen.findByRole('region', { name: 'ReviewLens response' });
      expect(screen.queryByRole('region', { name: 'Supporting reviews' })).not.toBeInTheDocument();
      expect(screen.queryByText(/couldn’t match this answer/)).not.toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Relevant reviews' })).not.toBeInTheDocument();
    });

    it('does not show an answer that belongs to a different target', async () => {
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
      api.post.mockResolvedValueOnce({
        target: { id: 'someone-elses-target', name: 'Unrelated place', platform: 'google_maps' },
        outcome: 'grounded_answer',
        answer: 'Answer drawn from another dataset.',
        reviewCount: 3,
        context: { reviewsUsed: 3, truncated: false },
      });

      renderPage();
      await askAbout('What do customers like?');

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'ReviewLens couldn’t confirm this answer is for this target. Please try again.',
      );
      expect(screen.queryByRole('region', { name: 'ReviewLens response' })).not.toBeInTheDocument();
      expect(screen.queryByText('Answer drawn from another dataset.')).not.toBeInTheDocument();
      expect(screen.queryByText(/Unrelated place/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Ask question' })).toBeEnabled();
    });

    it('replaces every detail of the previous target after switching', async () => {
      let finishSecondTarget!: (value: typeof secondTarget) => void;
      api.get
        .mockResolvedValueOnce(target)
        .mockResolvedValueOnce(succeededRun)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishSecondTarget = resolve;
            }),
        )
        .mockResolvedValueOnce(null);

      renderPage();
      await screen.findByText('12 reviews saved in this run.');
      fireEvent.click(screen.getByRole('link', { name: 'Other target' }));

      // While Target B loads, nothing from Target A is presented as active.
      expect(screen.getByText('Loading target workspace…')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: target.name })).not.toBeInTheDocument();
      expect(screen.queryByText('12 reviews saved in this run.')).not.toBeInTheDocument();

      finishSecondTarget(secondTarget);

      expect(await screen.findByRole('heading', { name: 'Second target' })).toBeInTheDocument();
      expect(await screen.findByText('No ingestion attempt yet')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: secondTarget.sourceUrl })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: target.sourceUrl })).not.toBeInTheDocument();
      expect(screen.queryByText('12 reviews saved in this run.')).not.toBeInTheDocument();

      // Every surface names Target B, and none still names Target A.
      const ingestion = screen.getByRole('region', { name: 'Review ingestion' });
      const qa = screen.getByRole('region', { name: 'Review Q&A' });
      expect(ingestion).toHaveTextContent('Reviews for Second target');
      expect(within(ingestion).getByText('No ingestion attempt yet')).toBeInTheDocument();
      expect(qa).toHaveTextContent('Ask a question about Second target');
      for (const surface of [ingestion, qa]) {
        expect(surface).not.toHaveTextContent(target.name);
      }
      expect(screen.queryByText(target.name)).not.toBeInTheDocument();
      expect(api.get).toHaveBeenNthCalledWith(3, '/api/analysis-targets/target-2');
      expect(api.get).toHaveBeenNthCalledWith(
        4,
        '/api/analysis-targets/target-2/ingestion-runs/latest',
      );
    });

    it('asks the next question about Target B and shows only B’s summary (S2-018)', async () => {
      const secondRun = {
        ...succeededRun,
        id: 'run-2',
        targetId: secondTarget.id,
        reviewCount: 40,
      };
      api.get
        .mockResolvedValueOnce(target)
        .mockResolvedValueOnce(succeededRun)
        .mockResolvedValueOnce(secondTarget)
        .mockResolvedValueOnce(secondRun);
      api.post
        .mockResolvedValueOnce({
          target: { id: target.id, name: target.name, platform: 'google_maps' },
          outcome: 'grounded_answer',
          answer: 'Reviewers keep mentioning battery life.',
          reviewCount: 12,
          context: { reviewsUsed: 12, truncated: false },
        })
        .mockResolvedValueOnce({
          target: { id: secondTarget.id, name: secondTarget.name, platform: 'google_maps' },
          outcome: 'grounded_answer',
          answer: 'Reviewers keep mentioning customer service.',
          reviewCount: 40,
          context: { reviewsUsed: 25, truncated: true },
        });

      renderPage();
      await askAbout('What do reviewers talk about most?');
      expect(
        await screen.findByText('Reviewers keep mentioning battery life.'),
      ).toBeInTheDocument();

      fireEvent.click(screen.getByRole('link', { name: 'Other target' }));
      expect(await screen.findByRole('heading', { name: 'Second target' })).toBeInTheDocument();
      expect(screen.queryByText('Reviewers keep mentioning battery life.')).not.toBeInTheDocument();
      await askAbout('What do reviewers talk about most?');

      const response = await screen.findByRole('region', { name: 'ReviewLens response' });
      expect(api.post).toHaveBeenLastCalledWith('/api/analysis-targets/target-2/qa', {
        question: 'What do reviewers talk about most?',
      });
      expect(
        within(response).getByRole('heading', { name: 'Answer from Second target’s reviews' }),
      ).toBeInTheDocument();
      expect(
        within(response).getByText('Reviewers keep mentioning customer service.'),
      ).toBeInTheDocument();
      expect(within(response).getByText('Based on 25 of 40 reviews.')).toBeInTheDocument();

      // The ingestion summary is Target B's, and nothing from Target A remains.
      const ingestion = screen.getByRole('region', { name: 'Review ingestion' });
      expect(within(ingestion).getByText('40 reviews saved in this run.')).toBeInTheDocument();
      expect(screen.queryByText('12 reviews saved in this run.')).not.toBeInTheDocument();
      expect(screen.queryByText(/battery life/)).not.toBeInTheDocument();
      expect(screen.queryByText(target.name)).not.toBeInTheDocument();
    });

    it('ignores the previous target’s load when it finishes after the switch', async () => {
      let finishFirstTarget!: (value: typeof target) => void;
      api.get.mockImplementation((path: string) => {
        if (path === '/api/analysis-targets/target-1') {
          return new Promise((resolve) => {
            finishFirstTarget = resolve;
          });
        }
        if (path === '/api/analysis-targets/target-2') return Promise.resolve(secondTarget);
        if (path.endsWith('/target-1/ingestion-runs/latest')) return Promise.resolve(succeededRun);
        return Promise.resolve(null);
      });

      renderPage();
      fireEvent.click(screen.getByRole('link', { name: 'Other target' }));
      expect(await screen.findByRole('heading', { name: 'Second target' })).toBeInTheDocument();

      finishFirstTarget(target);

      // A finished load from the old visit must not start another owned read.
      await waitFor(() => expect(api.get).toHaveBeenCalledTimes(3));
      expect(api.get).not.toHaveBeenCalledWith(
        '/api/analysis-targets/target-1/ingestion-runs/latest',
      );
      expect(screen.getByRole('heading', { name: 'Second target' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: target.name })).not.toBeInTheDocument();
      expect(screen.queryByText('12 reviews saved in this run.')).not.toBeInTheDocument();
    });
  });

  it('shows a safe error when starting ingestion cannot reach the API', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.post.mockRejectedValueOnce(new ApiError(0, 'Can’t reach ReviewLens right now.'));

    renderPage();
    await screen.findByText(/No ingestion attempt yet/);
    fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Can’t reach ReviewLens right now.');
    });
    expect(screen.getByRole('button', { name: 'Fetch Latest Reviews' })).toBeEnabled();
  });

  it('submits a trimmed question for the active target and displays its answer and context note', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.post.mockResolvedValueOnce({
      target: { id: target.id, name: target.name, platform: 'google_maps' },
      outcome: 'grounded_answer',
      answer: 'Customers praise the espresso and friendly service.',
      reviewCount: 412,
      context: { reviewsUsed: 280, truncated: true },
    });

    renderPage();
    const questionField = await screen.findByRole('textbox', { name: 'Your question' });
    fireEvent.change(questionField, { target: { value: '  What do customers like?  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));

    expect(
      await screen.findByRole('heading', { name: 'Answer from My coffee shop’s reviews' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Customers praise the espresso and friendly service.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Based on 280 of 412 reviews.')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith('/api/analysis-targets/target-1/qa', {
      question: 'What do customers like?',
    });
  });

  it('shows required-field feedback as the user types and prevents blank questions', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);

    renderPage();
    const questionField = await screen.findByRole('textbox', { name: 'Your question' });
    expect(screen.getByRole('button', { name: 'Ask question' })).toBeDisabled();

    fireEvent.change(questionField, { target: { value: '   ' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter a question about this target’s reviews.',
    );
    expect(screen.getByRole('button', { name: 'Ask question' })).toBeDisabled();
    expect(api.post).not.toHaveBeenCalled();

    fireEvent.change(questionField, { target: { value: 'What do customers like?' } });
    expect(
      screen.queryByText('Enter a question about this target’s reviews.'),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ask question' })).toBeEnabled();
  });

  it('shows the loading state and disables duplicate questions while a request is pending', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    let finishQuestion!: (answer: {
      target: { id: string; name: string; platform: string };
      outcome: 'insufficient_evidence';
      answer: string;
      reviewCount: number;
      context: { reviewsUsed: number; truncated: boolean };
    }) => void;
    api.post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishQuestion = resolve;
        }),
    );

    renderPage();
    fireEvent.change(await screen.findByRole('textbox', { name: 'Your question' }), {
      target: { value: 'Is parking mentioned?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'ReviewLens is analyzing your question…',
    );
    expect(screen.getByRole('button', { name: 'Asking…' })).toBeDisabled();
    finishQuestion({
      target: { id: target.id, name: target.name, platform: 'google_maps' },
      outcome: 'insufficient_evidence',
      answer: 'The reviews do not mention parking.',
      reviewCount: 12,
      context: { reviewsUsed: 12, truncated: false },
    });
    expect(
      await screen.findByRole('heading', {
        name: 'Not enough evidence in My coffee shop’s reviews',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows a safe error when the Q&A request fails', async () => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.post.mockRejectedValueOnce(new ApiError(503, 'ReviewLens could not answer right now.'));

    renderPage();
    fireEvent.change(await screen.findByRole('textbox', { name: 'Your question' }), {
      target: { value: 'What is most popular?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'ReviewLens could not answer right now.',
    );
    expect(screen.getByRole('button', { name: 'Ask question' })).toBeEnabled();
  });

  it.each([
    ['out_of_scope_refusal', 'Sorry, I can’t answer that'],
    ['no_review_data', 'No reviews available for My coffee shop'],
  ] as const)('labels a %s response', async (outcome, label) => {
    api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    api.post.mockResolvedValueOnce({
      target: { id: target.id, name: target.name, platform: 'google_maps' },
      outcome,
      answer:
        outcome === 'no_review_data'
          ? 'This target has no ingested reviews yet.'
          : 'I can only answer questions based on reviews.',
      reviewCount: 0,
      context: { reviewsUsed: 0, truncated: false },
    });

    renderPage();
    fireEvent.change(await screen.findByRole('textbox', { name: 'Your question' }), {
      target: { value: 'What is the weather?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));

    expect(await screen.findByRole('heading', { name: label })).toBeInTheDocument();
    // Keep the model's scope explanation visible below the friendlier heading.
    if (outcome === 'out_of_scope_refusal') {
      expect(screen.getByText('I can only answer questions based on reviews.')).toBeInTheDocument();
    }
  });

  it('does not show an earlier target response after switching analysis targets', async () => {
    const secondTarget = { ...target, id: 'target-2', name: 'Second target' };
    api.get
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(secondTarget)
      .mockResolvedValueOnce(null);
    let finishQuestion!: (answer: {
      target: { id: string; name: string; platform: string };
      outcome: 'grounded_answer';
      answer: string;
      reviewCount: number;
      context: { reviewsUsed: number; truncated: boolean };
    }) => void;
    api.post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishQuestion = resolve;
        }),
    );

    renderPage();
    fireEvent.change(await screen.findByRole('textbox', { name: 'Your question' }), {
      target: { value: 'What do customers like?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('link', { name: 'Other target' }));

    expect(await screen.findByRole('heading', { name: 'Second target' })).toBeInTheDocument();
    const secondQuestion = screen.getByRole('textbox', { name: 'Your question' });
    expect(secondQuestion).toHaveValue('');
    finishQuestion({
      target: { id: target.id, name: target.name, platform: 'google_maps' },
      outcome: 'grounded_answer',
      answer: 'First target private response.',
      reviewCount: 12,
      context: { reviewsUsed: 12, truncated: false },
    });
    // Let the second target's review browser finish loading, so any status
    // still showing would belong to the first target's question.
    await within(await screen.findByRole('region', { name: 'All saved reviews' })).findByText(
      /No saved reviews yet/,
    );

    expect(screen.queryByText('First target private response.')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  describe('no stale Q&A state after switching targets (S2-019)', () => {
    const secondTarget = { ...target, id: 'target-2', name: 'Second target' };

    function mockBothTargets() {
      api.get
        .mockResolvedValueOnce(target)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(secondTarget)
        .mockResolvedValueOnce(null);
    }

    async function switchToSecondTarget() {
      fireEvent.click(screen.getByRole('link', { name: 'Other target' }));
      expect(await screen.findByRole('heading', { name: 'Second target' })).toBeInTheDocument();
      return screen.getByRole('region', { name: 'Review Q&A' });
    }

    it('starts the new target with an empty question, not the unsent draft', async () => {
      mockBothTargets();
      renderPage();
      const draft = 'Do customers mention the espresso at My coffee shop?';
      fireEvent.change(await screen.findByRole('textbox', { name: 'Your question' }), {
        target: { value: draft },
      });

      const qa = await switchToSecondTarget();

      expect(within(qa).getByRole('textbox', { name: 'Your question' })).toHaveValue('');
      expect(screen.queryByDisplayValue(draft)).not.toBeInTheDocument();
      expect(api.post).not.toHaveBeenCalled();
    });

    it('does not carry Q&A availability or private details from a populated target to an empty one', async () => {
      mockBothTargets();
      reviewSummary.get
        .mockResolvedValueOnce({ ...emptySummary, reviewCount: 12 })
        .mockResolvedValueOnce({
          ...emptySummary,
          target: { ...emptySummary.target, id: secondTarget.id, name: secondTarget.name },
        });
      api.post.mockResolvedValueOnce({
        target: { id: target.id, name: target.name, platform: 'google_maps' },
        outcome: 'grounded_answer',
        answer: 'Only the first target has espresso reviews.',
        reviewCount: 12,
        context: { reviewsUsed: 12, truncated: false },
      });
      renderPage();
      const question = await screen.findByRole('textbox', { name: 'Your question' });
      await waitFor(() => expect(question).toBeEnabled());
      fireEvent.change(question, { target: { value: 'What about espresso?' } });
      fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));
      expect(
        await screen.findByText('Only the first target has espresso reviews.'),
      ).toBeInTheDocument();
      fireEvent.change(question, { target: { value: 'A private draft' } });

      const qa = await switchToSecondTarget();
      expect(within(qa).getByRole('textbox', { name: 'Your question' })).toHaveValue('');
      await waitFor(() => expect(qa).toHaveTextContent('There are no saved reviews yet'));
      expect(within(qa).getByRole('textbox', { name: 'Your question' })).toBeDisabled();
      expect(within(qa).getByRole('button', { name: 'Ask question' })).toBeDisabled();
      expect(screen.getByRole('region', { name: 'Saved review summary' })).toHaveTextContent(
        'Reviews in active dataset0',
      );
      expect(
        screen.queryByText('Only the first target has espresso reviews.'),
      ).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('A private draft')).not.toBeInTheDocument();
      fireEvent.submit(within(qa).getByRole('button', { name: 'Ask question' }).closest('form')!);
      expect(api.post).toHaveBeenCalledTimes(1);
    });

    it('clears the previous target’s Q&A and validation errors', async () => {
      mockBothTargets();
      api.post
        .mockRejectedValueOnce(new ApiError(503, 'ReviewLens could not answer right now.'))
        .mockResolvedValueOnce({
          target: { id: secondTarget.id, name: secondTarget.name, platform: 'google_maps' },
          outcome: 'grounded_answer',
          answer: 'Second target answer.',
          reviewCount: 3,
          context: { reviewsUsed: 3, truncated: false },
        });
      renderPage();
      const question = await screen.findByRole('textbox', { name: 'Your question' });
      fireEvent.change(question, { target: { value: 'What is most popular?' } });
      fireEvent.click(screen.getByRole('button', { name: 'Ask question' }));
      expect(await screen.findByText('ReviewLens could not answer right now.')).toBeInTheDocument();
      // Leave the field blank so Target A also shows its required-field error.
      fireEvent.change(question, { target: { value: '' } });
      expect(screen.getByText('Enter a question about this target’s reviews.')).toBeInTheDocument();

      const qa = await switchToSecondTarget();

      expect(screen.queryByText('ReviewLens could not answer right now.')).not.toBeInTheDocument();
      expect(
        screen.queryByText('Enter a question about this target’s reviews.'),
      ).not.toBeInTheDocument();

      // Target B still works normally after the switch.
      fireEvent.change(within(qa).getByRole('textbox', { name: 'Your question' }), {
        target: { value: 'What is most popular?' },
      });
      fireEvent.click(within(qa).getByRole('button', { name: 'Ask question' }));
      expect(await within(qa).findByText('Second target answer.')).toBeInTheDocument();
      expect(api.post).toHaveBeenLastCalledWith('/api/analysis-targets/target-2/qa', {
        question: 'What is most popular?',
      });
    });
  });

  describe('saved review browser', () => {
    const datasetPage = (texts: string[]) => ({
      target: { id: target.id, name: target.name, platform: 'google_maps' as const },
      reviews: texts.map((text, i) => ({
        id: `00000000-0000-4000-8000-00000000000${i}`,
        text,
        rating: 4,
        reviewerName: 'Sam',
        publishedAt: '2026-01-15',
        reviewUrl: null,
      })),
      page: 1,
      pageSize: 20,
      totalCount: texts.length,
      totalPages: texts.length > 0 ? 1 : 0,
      filters: {},
      unfilteredCount: texts.length,
    });

    it('retains applied rating and date filters when fetching newer reviews', async () => {
      reviewDataset.get.mockImplementation(
        async (
          _client: unknown,
          _id: string,
          _page: number,
          filters: { minRating?: number; startDate?: string },
        ) => ({
          ...datasetPage(['Filtered review.']),
          filters,
          unfilteredCount: 2,
        }),
      );
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
      api.post.mockResolvedValueOnce({ ...succeededRun, id: 'run-2', reviewCount: 0 });
      renderPage();

      await screen.findByText('Filtered review.');
      fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
      fireEvent.change(
        within(screen.getByRole('form', { name: 'Filter reviews' })).getByLabelText('Minimum'),
        { target: { value: '4' } },
      );
      fireEvent.change(
        within(screen.getByRole('form', { name: 'Filter reviews' })).getByLabelText('From'),
        { target: { value: '2026-01-01' } },
      );
      fireEvent.click(
        within(screen.getByRole('form', { name: 'Filter reviews' })).getByRole('button', {
          name: 'Apply',
        }),
      );
      expect(
        await screen.findByRole('button', { name: 'Remove filter: 4+ stars' }),
      ).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Fetch Latest Reviews' }));
      await waitFor(() => expect(reviewDataset.get).toHaveBeenCalledTimes(3));
      expect(reviewDataset.get).toHaveBeenLastCalledWith(api, target.id, 1, {
        minRating: 4,
        startDate: '2026-01-01',
      });
      expect(screen.getByRole('button', { name: 'Remove filter: 4+ stars' })).toBeInTheDocument();
    });

    it("lists the active target's saved reviews below the workspace panels", async () => {
      reviewDataset.get.mockResolvedValue(datasetPage(['Lovely latte.', 'Slow service.']));
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
      renderPage();

      const browser = await screen.findByRole('region', { name: 'All saved reviews' });
      expect(await within(browser).findByText('Lovely latte.')).toBeInTheDocument();
      expect(within(browser).getByText('Slow service.')).toBeInTheDocument();
      expect(within(browser).getByText('Showing 1–2 of 2 reviews')).toBeInTheDocument();
      expect(reviewDataset.get).toHaveBeenCalledWith(api, target.id, 1, {});
    });

    it('reloads the browser after an ingestion attempt so it shows the refreshed dataset', async () => {
      reviewSummary.get.mockResolvedValueOnce(emptySummary).mockResolvedValueOnce({
        target: { id: target.id, name: target.name, platform: 'google_maps' },
        reviewCount: 1,
        averageRating: 4,
      });
      reviewDataset.get
        .mockResolvedValueOnce(datasetPage([]))
        .mockResolvedValueOnce(datasetPage(['Fresh review.']));
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(null);
      api.post.mockResolvedValueOnce(succeededRun);
      renderPage();

      const browser = await screen.findByRole('region', { name: 'All saved reviews' });
      expect(await within(browser).findByText(/No saved reviews yet/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Start ingestion' }));

      await waitFor(() =>
        expect(
          within(screen.getByRole('region', { name: 'All saved reviews' })).getByText(
            'Fresh review.',
          ),
        ).toBeInTheDocument(),
      );
      expect(reviewDataset.get).toHaveBeenCalledTimes(2);
    });

    it('does not load reviews when the saved summary could not be loaded', async () => {
      reviewSummary.get.mockRejectedValueOnce(new ApiError(500, 'Server error'));
      api.get.mockResolvedValueOnce(target).mockResolvedValueOnce(succeededRun);
      renderPage();

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Could not load the saved review summary. Try again.',
      );
      expect(screen.queryByRole('region', { name: 'All saved reviews' })).not.toBeInTheDocument();
      expect(reviewDataset.get).not.toHaveBeenCalled();
    });
  });
});
