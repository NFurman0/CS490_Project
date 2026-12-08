/**
 * Removes review IDs from the model's answer text.
 *
 * Reviews are sent to the model with their database IDs so it can cite them in
 * the structured `evidence` and `relevantReviewIds` fields. The system prompt
 * tells it not to repeat those IDs in the answer, but a prompt cannot guarantee
 * that, so this is the safety net
 *
 * Any UUID-shaped token is removed, not only exact supplied IDs, because the
 * model sometimes miscopies an ID by a character. Plain answer text never
 * contains UUIDs, so nothing meaningful is lost.
 */

/** A UUID, allowing a miscopied final group of 8 to 12 hex digits. */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{8,12}';

/** Stands in for a removed ID while the surrounding text is tidied. */
const MARK = '\u0000';

const ID_PATTERN = new RegExp(`(?:\\bids?\\s*[:#]?\\s*)?\\b${UUID}\\b`, 'gi');

/** Words that introduce a citation, such as "e.g." in "(e.g., <id>, <id>)". */
const LEAD_IN = String.raw`(?:e\.g\.|i\.e\.|eg|see|such as|for example)`;

/** Inside brackets, a citation may also be labelled, as in "(reviews <id>)". */
const BRACKET_LEAD_IN = String.raw`(?:${LEAD_IN}|reviews?|cited|supplied)`;

export interface CleanedAnswer {
  answer: string;
  removedIds: number;
}

/** Shown if the answer consisted of nothing but review IDs. */
export const ID_ONLY_ANSWER_FALLBACK = 'See the supporting reviews below.';

export function removeReviewIds(answer: string): CleanedAnswer {
  let removedIds = 0;
  let text = answer.replace(ID_PATTERN, () => {
    removedIds += 1;
    return MARK;
  });
  if (removedIds === 0) return { answer, removedIds };

  text = text
    // A list of IDs ("<id>, <id> and <id>") becomes one marker.
    .replace(
      new RegExp(`${MARK}(?:(?:\\s*(?:[,;/&]|\\band\\b|\\bor\\b))+\\s*${MARK})+`, 'gi'),
      MARK,
    )
    // A bracket holding only a citation, such as "(e.g., <id>)", is dropped whole.
    .replace(new RegExp(`\\s*[([]\\s*(?:${BRACKET_LEAD_IN}[\\s,:.]*)*${MARK}\\s*[)\\]]`, 'gi'), '')
    // An inline citation drops its lead-in and the punctuation before it.
    .replace(new RegExp(`[\\s,;:]*(?:\\b${LEAD_IN}[\\s,:.]*)?${MARK}`, 'gi'), '')
    .replace(new RegExp(MARK, 'g'), '')
    // Tidy what is left: empty brackets, doubled spaces and stray punctuation.
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([,.;:!?)\]])/g, '$1')
    .replace(/([,;:])(?=[.!?])/g, '')
    .replace(/,{2,}/g, ',')
    .trim();

  return { answer: text.length > 0 ? text : ID_ONLY_ANSWER_FALLBACK, removedIds };
}
