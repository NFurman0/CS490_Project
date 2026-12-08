import { describe, expect, it, vi } from 'vitest';
import { askQuestion, clearQaHistory, getQaHistory, loadQuickQuestions } from './api';

it('loads the signed-in user’s quick questions without passing an owner or target', async () => {
  const list = { isSetUp: true, questions: ['How is service?'], suggestions: [] };
  const get = vi.fn().mockResolvedValue(list);
  await expect(loadQuickQuestions({ get })).resolves.toEqual(list);
  expect(get).toHaveBeenCalledWith('/api/quick-questions');
});

it('clears the encoded target history through the authenticated API client', async () => {
  const post = vi.fn().mockResolvedValue(null);
  await clearQaHistory({ post }, 'target/1');
  expect(post).toHaveBeenCalledWith('/api/analysis-targets/target%2F1/qa/clear', {});
});

describe('askQuestion', () => {
  it('posts the question to the active target Q&A endpoint', async () => {
    const answer = {
      id: 'exchange-1',
      question: 'What do customers like?',
      createdAt: '2026-12-01T10:00:00.000Z',
      target: { id: 'target/1', name: 'Coffee shop', platform: 'google_maps' },
      outcome: 'grounded_answer' as const,
      answer: 'Customers praise the coffee.',
      reviewCount: 12,
      context: { reviewsUsed: 12, truncated: false },
    };
    const post = vi.fn().mockResolvedValue(answer);
    const client = { post };

    await expect(askQuestion(client, 'target/1', 'What do customers like?')).resolves.toEqual(
      answer,
    );
    expect(post).toHaveBeenCalledWith('/api/analysis-targets/target%2F1/qa', {
      question: 'What do customers like?',
    });
  });

  describe('getQaHistory', () => {
    it('loads the active target history from its Q&A endpoint', async () => {
      const history = [
        {
          id: 'exchange-1',
          question: 'What do customers like?',
          createdAt: '2026-12-01T10:00:00.000Z',
          target: { id: 'target/1', name: 'Coffee shop', platform: 'google_maps' },
          outcome: 'grounded_answer' as const,
          answer: 'Customers praise the coffee.',
          reviewCount: 12,
          context: { reviewsUsed: 12, truncated: false },
          evidence: [],
          relevantReviews: [],
        },
      ];
      const get = vi.fn().mockResolvedValue(history);

      await expect(getQaHistory({ get }, 'target/1')).resolves.toEqual(history);
      expect(get).toHaveBeenCalledWith('/api/analysis-targets/target%2F1/qa');
    });
  });
});
