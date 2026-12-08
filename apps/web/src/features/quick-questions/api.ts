import type { QuickQuestions } from '@reviewlens/shared';
import type { ApiClient } from '../../lib/api-client';

const QUICK_QUESTIONS_PATH = '/api/quick-questions';

export function getQuickQuestions(client: Pick<ApiClient, 'get'>): Promise<QuickQuestions> {
  return client.get(QUICK_QUESTIONS_PATH);
}

export function saveQuickQuestions(
  client: Pick<ApiClient, 'put'>,
  questions: string[],
): Promise<QuickQuestions> {
  return client.put(QUICK_QUESTIONS_PATH, { questions });
}
