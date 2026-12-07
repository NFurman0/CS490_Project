import { quickQuestionsResponseSchema, SUGGESTED_QUICK_QUESTIONS } from '@reviewlens/shared';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createQuickQuestionsRepository } from '../../src/modules/quick-questions/quick-questions.repository.js';
import {
  createQuickQuestionsRouter,
  QUICK_QUESTIONS_PATH,
} from '../../src/modules/quick-questions/quick-questions.routes.js';
import { createQuickQuestionsService } from '../../src/modules/quick-questions/quick-questions.service.js';
import { createUsersRepository } from '../../src/modules/users/users.repository.js';
import { createTestApp } from '../helpers/test-app.js';
import { hasTestDatabase, resetDatabase, testPrisma } from '../helpers/test-database.js';

const url = `/api${QUICK_QUESTIONS_PATH}`;

function appAs(clerkUserId: string | null) {
  const service = createQuickQuestionsService(createQuickQuestionsRepository(testPrisma));
  return createTestApp({
    as: clerkUserId,
    users: createUsersRepository(testPrisma),
    extraRouters: [{ path: QUICK_QUESTIONS_PATH, router: createQuickQuestionsRouter(service) }],
  });
}

async function getQuickQuestions(clerkUserId: string) {
  const res = await request(appAs(clerkUserId)).get(url).expect(200);
  return quickQuestionsResponseSchema.parse(res.body).data;
}

async function save(clerkUserId: string, questions: string[]) {
  const res = await request(appAs(clerkUserId)).put(url).send({ questions }).expect(200);
  return quickQuestionsResponseSchema.parse(res.body).data;
}

async function userId(clerkUserId: string) {
  const user = await testPrisma.user.findUniqueOrThrow({ where: { clerkUserId } });
  return user.id;
}

describe.skipIf(!hasTestDatabase)('Quick questions API (database)', () => {
  beforeEach(resetDatabase);

  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('reports a new user as not set up, returns the suggestions and creates no quick questions', async () => {
    const data = await getQuickQuestions('clerk_a');

    expect(data).toEqual({
      questions: [],
      isSetUp: false,
      suggestions: [...SUGGESTED_QUICK_QUESTIONS],
    });
    const user = await testPrisma.user.findUniqueOrThrow({ where: { clerkUserId: 'clerk_a' } });
    expect(user.quickQuestionsSetUpAt).toBeNull();
    expect(await testPrisma.quickQuestion.count()).toBe(0);
  });

  it('reads saved questions back in order, and a second save replaces the whole list', async () => {
    const saved = await save('clerk_a', ['  Third?', 'First?', 'Second?']);
    expect(saved.questions).toEqual(['Third?', 'First?', 'Second?']);
    expect(saved.isSetUp).toBe(true);
    expect((await getQuickQuestions('clerk_a')).questions).toEqual(['Third?', 'First?', 'Second?']);

    await save('clerk_a', ['Only one?']);

    expect((await getQuickQuestions('clerk_a')).questions).toEqual(['Only one?']);
    expect(await testPrisma.quickQuestion.count()).toBe(1);
  });

  it('stores an empty save as set up with no questions', async () => {
    await save('clerk_a', ['Temporary?']);

    const data = await save('clerk_a', []);

    expect(data).toMatchObject({ questions: [], isSetUp: true });
    expect(await getQuickQuestions('clerk_a')).toMatchObject({ questions: [], isSetUp: true });
    expect(await testPrisma.quickQuestion.count()).toBe(0);
  });

  it.each([
    ['too many questions', { questions: ['1?', '2?', '3?', '4?', '5?', '6?'] }],
    ['a blank question', { questions: ['Fine?', '  '] }],
    ['a question that is too long', { questions: ['a'.repeat(1001)] }],
    ['duplicate questions', { questions: ['Same?', 'same?'] }],
    ['a client-supplied owner', { questions: ['Mine?'], ownerId: 'someone-else' }],
  ])(
    'rejects %s with the standard validation error and keeps the previous list',
    async (_label, body) => {
      await save('clerk_a', ['Keep me?']);

      const res = await request(appAs('clerk_a')).put(url).send(body).expect(400);

      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(await getQuickQuestions('clerk_a')).toMatchObject({
        questions: ['Keep me?'],
        isSetUp: true,
      });
    },
  );

  it('keeps the previous list when the replacing write fails partway', async () => {
    await save('clerk_a', ['Keep me?']);
    const repository = createQuickQuestionsRepository(testPrisma);

    // Postgres rejects NUL bytes in text, so the insert fails after the delete ran.
    await expect(repository.replace(await userId('clerk_a'), ['Bad\u0000text?'])).rejects.toThrow();

    expect((await getQuickQuestions('clerk_a')).questions).toEqual(['Keep me?']);
  });

  it.each([
    ['GET', (app: ReturnType<typeof appAs>) => request(app).get(url)],
    ['PUT', (app: ReturnType<typeof appAs>) => request(app).put(url).send({ questions: [] })],
  ])('rejects an unauthenticated %s', async (_method, send) => {
    const res = await send(appAs(null)).expect(401);

    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    expect(await testPrisma.quickQuestion.count()).toBe(0);
  });

  it("keeps each user's list private: no user can read or change another user's quick questions", async () => {
    await save('clerk_a', ['A only?']);

    expect(await getQuickQuestions('clerk_b')).toMatchObject({ questions: [], isSetUp: false });

    await save('clerk_b', ['B only?']);
    // Even naming A as the owner cannot reach A's list.
    await request(appAs('clerk_b'))
      .put(url)
      .send({ questions: ['Hijack?'], ownerId: await userId('clerk_a') })
      .expect(400);

    expect((await getQuickQuestions('clerk_a')).questions).toEqual(['A only?']);
    expect((await getQuickQuestions('clerk_b')).questions).toEqual(['B only?']);
  });

  it("deletes a user's quick questions when the user is deleted", async () => {
    await save('clerk_a', ['Gone soon?', 'Me too?']);
    await save('clerk_b', ['Still here?']);

    await testPrisma.user.delete({ where: { clerkUserId: 'clerk_a' } });

    const remaining = await testPrisma.quickQuestion.findMany();
    expect(remaining.map((question) => question.text)).toEqual(['Still here?']);
  });
});
