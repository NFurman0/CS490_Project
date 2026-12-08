import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SUGGESTED_QUICK_QUESTIONS } from '@reviewlens/shared';
import { QuickQuestionsPage } from './QuickQuestionsPage';

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));

vi.mock('../../../lib/api-context', () => ({
  useApi: () => api,
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <QuickQuestionsPage />
    </MemoryRouter>,
  );
}

function unsetQuestions() {
  return {
    questions: [],
    isSetUp: false,
    suggestions: [...SUGGESTED_QUICK_QUESTIONS],
  };
}

function setUpQuestions(questions: string[]) {
  return { questions, isSetUp: true, suggestions: [...SUGGESTED_QUICK_QUESTIONS] };
}

describe('QuickQuestionsPage', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.put.mockReset();
  });

  it('shows suggested questions to a new user and saves them to turn the feature on', async () => {
    api.get.mockResolvedValue(unsetQuestions());
    api.put.mockResolvedValue(setUpQuestions([...SUGGESTED_QUICK_QUESTIONS]));
    renderPage();

    expect(await screen.findByText('Not set up yet')).toBeInTheDocument();
    for (const [index, question] of SUGGESTED_QUICK_QUESTIONS.entries()) {
      expect(screen.getByLabelText(`Question ${index + 1}`)).toHaveValue(question);
    }

    fireEvent.click(screen.getByRole('button', { name: 'Save and turn on' }));

    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith('/api/quick-questions', {
        questions: [...SUGGESTED_QUICK_QUESTIONS],
      });
    });
    expect(await screen.findByText('Quick Questions are now on.')).toBeInTheDocument();
    expect(screen.queryByText('Not set up yet')).not.toBeInTheDocument();
  });

  it('edits, reorders, removes, adds, and saves questions', async () => {
    api.get.mockResolvedValue(setUpQuestions(['First?', 'Second?', 'Third?']));
    api.put.mockImplementation(async (_path: string, body: { questions: string[] }) =>
      setUpQuestions(body.questions),
    );
    renderPage();

    fireEvent.change(await screen.findByLabelText('Question 1'), {
      target: { value: 'Edited?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Move question 3 up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove question 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a question' }));
    fireEvent.change(screen.getByLabelText('Question 3'), { target: { value: 'New?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith('/api/quick-questions', {
        questions: ['Edited?', 'Second?', 'New?'],
      });
    });
    expect(await screen.findByText('Your questions have been saved.')).toBeInTheDocument();
  });

  it('shows inline validation for blank, duplicate, and overly long questions without saving', async () => {
    api.get.mockResolvedValue(setUpQuestions(['Saved?']));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Add a question' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Enter a question.')).toBeInTheDocument();
    expect(api.put).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Question 2'), { target: { value: ' Saved? ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getAllByText('Each question must be different.')).toHaveLength(2);
    expect(api.put).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Question 2'), { target: { value: 'x'.repeat(1001) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByText('Questions can be at most 1000 characters.')).toBeInTheDocument();
    expect(api.put).not.toHaveBeenCalled();
  });

  it('prevents adding more than five questions', async () => {
    api.get.mockResolvedValue(setUpQuestions(['One?', 'Two?', 'Three?', 'Four?', 'Five?']));
    renderPage();

    expect(await screen.findByLabelText('Question 5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a question' })).toBeDisabled();
    expect(screen.getByText('5 of 5 questions')).toBeInTheDocument();
  });

  it('resets to suggestions only after confirmation', async () => {
    api.get.mockResolvedValue(setUpQuestions(['Custom?']));
    api.put.mockResolvedValue(setUpQuestions([...SUGGESTED_QUICK_QUESTIONS]));
    const confirm = vi.spyOn(window, 'confirm');
    confirm.mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderPage();

    const reset = await screen.findByRole('button', { name: 'Reset to suggestions' });
    fireEvent.click(reset);
    expect(api.put).not.toHaveBeenCalled();

    fireEvent.click(reset);
    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith('/api/quick-questions', {
        questions: [...SUGGESTED_QUICK_QUESTIONS],
      });
    });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(
      await screen.findByText('Your questions have been reset to the suggestions.'),
    ).toBeInTheDocument();
  });
});
