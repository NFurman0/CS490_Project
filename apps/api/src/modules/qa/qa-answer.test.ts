import { describe, expect, it } from 'vitest';
import { ID_ONLY_ANSWER_FALLBACK, removeReviewIds } from './qa-answer.js';

const A = '3cd94175-b5c4-4b79-9e23-b5c6898ee1b3';
const B = '8842e5d3-2e67-4c88-b0e9-d3ea68c3a33e';
const C = '465bea72-b0e4-4ac3-9608-54a8865523ee';

describe('removeReviewIds', () => {
  it('removes a parenthetical list of example IDs, like the reported answer', () => {
    const answer = `Many customers praise the food, describing it as great or amazing (e.g., ${A}, ${B}), highlighting the sandwiches. A few report dry food (e.g., ${C}).`;

    expect(removeReviewIds(answer)).toEqual({
      answer:
        'Many customers praise the food, describing it as great or amazing, highlighting the sandwiches. A few report dry food.',
      removedIds: 3,
    });
  });

  it.each([
    [`Service is slow (${A}).`, 'Service is slow.'],
    [`Service is slow [see ${A} and ${B}].`, 'Service is slow.'],
    [`Service is slow (reviews ${A}; ${B}).`, 'Service is slow.'],
    [`Service is slow (ID: ${A}).`, 'Service is slow.'],
    [`Service is slow, e.g. ${A}, ${B}.`, 'Service is slow.'],
    [`Reviewers such as ${A} mention slow service.`, 'Reviewers mention slow service.'],
    [`Review ${A} mentions slow service.`, 'Review mentions slow service.'],
    [
      `Two reviewers (${A.toUpperCase()}) mention slow service.`,
      'Two reviewers mention slow service.',
    ],
  ])('removes the IDs from %j', (answer, expected) => {
    expect(removeReviewIds(answer).answer).toBe(expected);
  });

  it('removes an ID the model miscopied by a character', () => {
    const miscopied = 'b96fb8de-dab1-4288-9534-d82ee3d033c';
    expect(removeReviewIds(`The lettuce was wilted (e.g., ${miscopied}).`)).toEqual({
      answer: 'The lettuce was wilted.',
      removedIds: 1,
    });
  });

  it('leaves an answer without IDs exactly as it was', () => {
    const answer = 'Customers like the coffee (3 of 10 supplied reviews), e.g. the lattes.  ';
    expect(removeReviewIds(answer)).toEqual({ answer, removedIds: 0 });
  });

  it('keeps numbers, dates and hyphenated words that are not IDs', () => {
    const answer = `Open 24-7 since 2026-01-15, rated 4.5 by 3-4 reviewers (${A}).`;
    expect(removeReviewIds(answer).answer).toBe(
      'Open 24-7 since 2026-01-15, rated 4.5 by 3-4 reviewers.',
    );
  });

  it('falls back to a pointer to the supporting reviews if only IDs were returned', () => {
    expect(removeReviewIds(`${A}, ${B}`)).toEqual({
      answer: ID_ONLY_ANSWER_FALLBACK,
      removedIds: 2,
    });
  });
});
