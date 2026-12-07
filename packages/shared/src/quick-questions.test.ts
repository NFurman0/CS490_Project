import { describe, expect, it } from 'vitest';
import { QA_QUESTION_MAX_LENGTH } from './qa.js';
import {
  QUICK_QUESTIONS_MAX,
  saveQuickQuestionsRequestSchema,
  SUGGESTED_QUICK_QUESTIONS,
} from './quick-questions.js';

describe('saveQuickQuestionsRequestSchema', () => {
  it('accepts a list, trimming each question and keeping its order', () => {
    expect(saveQuickQuestionsRequestSchema.parse({ questions: ['  Second?  ', 'First?'] })).toEqual(
      { questions: ['Second?', 'First?'] },
    );
  });

  it('accepts an empty list', () => {
    expect(saveQuickQuestionsRequestSchema.parse({ questions: [] })).toEqual({ questions: [] });
  });

  it.each([
    [
      'more than the maximum',
      { questions: Array.from({ length: QUICK_QUESTIONS_MAX + 1 }, (_, i) => `Q${i}?`) },
    ],
    ['a blank question', { questions: ['Fine?', '   '] }],
    ['a question over the length limit', { questions: ['a'.repeat(QA_QUESTION_MAX_LENGTH + 1)] }],
    ['duplicates that differ only in case and spacing', { questions: ['Hi?', '  hi?'] }],
    ['a missing list', {}],
    ['client-supplied ownership fields', { questions: ['Hi?'], ownerId: 'someone-else' }],
  ])('rejects %s', (_label, body) => {
    expect(saveQuickQuestionsRequestSchema.safeParse(body).success).toBe(false);
  });

  it('accepts the suggested questions as a list', () => {
    expect(
      saveQuickQuestionsRequestSchema.safeParse({ questions: [...SUGGESTED_QUICK_QUESTIONS] })
        .success,
    ).toBe(true);
  });
});
