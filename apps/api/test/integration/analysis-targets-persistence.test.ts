import { randomUUID } from 'node:crypto';
import { ReviewPlatform } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTargetsRouter } from '../../src/modules/targets/targets.routes.js';
import { createTargetsRepository } from '../../src/modules/targets/targets.repository.js';
import { createTargetsService } from '../../src/modules/targets/targets.service.js';
import { createUsersRepository } from '../../src/modules/users/users.repository.js';
import { createTestApp } from '../helpers/test-app.js';
import { hasTestDatabase, resetDatabase, testPrisma } from '../helpers/test-database.js';

// Use the shared, guarded test client: this suite deletes data before each
// case, so its previous stand-alone Prisma client must not bypass the guard.
const prisma = testPrisma;
const targetsRepository = createTargetsRepository(prisma);
const users = createUsersRepository(prisma);

const validTargetInput = {
  name: "Joe's Pizza",
  sourceUrl: 'https://www.google.com/maps/place/?q=place_id:ChIJN1t_tDeuEmsRUsoyG83frY4',
};

function createTargetsApp({
  as,
  validateSourceUrl,
}: {
  as: string | null;
  validateSourceUrl: (sourceUrl: string) => Promise<boolean>;
}) {
  const service = createTargetsService({ repository: targetsRepository, validateSourceUrl });
  return createTestApp({
    as,
    users,
    extraRouters: [{ path: '/analysis-targets', router: createTargetsRouter(service) }],
  });
}

describe.skipIf(!hasTestDatabase)('AnalysisTarget persistence', () => {
  let ownerAId: string;
  let ownerBId: string;
  let ownerAClerkUserId: string;
  let ownerBClerkUserId: string;

  beforeAll(async () => {
    await prisma.$connect();
  });

  beforeEach(async () => {
    await resetDatabase();
    ownerAClerkUserId = `clerk-${randomUUID()}`;
    ownerBClerkUserId = `clerk-${randomUUID()}`;
    const [ownerA, ownerB] = await Promise.all([
      prisma.user.create({ data: { clerkUserId: ownerAClerkUserId } }),
      prisma.user.create({ data: { clerkUserId: ownerBClerkUserId } }),
    ]);
    ownerAId = ownerA.id;
    ownerBId = ownerB.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('persists required fields and returns a target only for its owner', async () => {
    const target = await targetsRepository.create(ownerAId, {
      name: "Joe's Pizza",
      platform: ReviewPlatform.GOOGLE_MAPS,
      sourceUrl: 'https://maps.google.com/?cid=123456',
    });

    await expect(targetsRepository.findById(ownerAId, target.id)).resolves.toMatchObject({
      id: target.id,
      ownerId: ownerAId,
      name: "Joe's Pizza",
      platform: ReviewPlatform.GOOGLE_MAPS,
      sourceUrl: 'https://maps.google.com/?cid=123456',
      createdAt: expect.any(Date),
    });
    await expect(targetsRepository.findById(ownerBId, target.id)).resolves.toBeNull();
    expect(await prisma.analysisTarget.count()).toBe(1);
  });

  it('lets the owner read a target but gives another user the same 404 as a missing ID', async () => {
    const target = await targetsRepository.create(ownerAId, {
      name: "Joe's Pizza",
      platform: ReviewPlatform.GOOGLE_MAPS,
      sourceUrl: 'https://maps.google.com/?cid=123456',
    });
    const asA = createTargetsApp({
      as: ownerAClerkUserId,
      validateSourceUrl: vi.fn(async () => true),
    });
    const asB = createTargetsApp({
      as: ownerBClerkUserId,
      validateSourceUrl: vi.fn(async () => true),
    });

    const owned = await request(asA).get(`/api/analysis-targets/${target.id}`).expect(200);
    expect(owned.body.data).toMatchObject({
      id: target.id,
      name: target.name,
      platform: 'google_maps',
      sourceUrl: target.sourceUrl,
    });
    expect(owned.body.data).not.toHaveProperty('ownerId');

    const denied = await request(asB).get(`/api/analysis-targets/${target.id}`).expect(404);
    const missing = await request(asB).get(`/api/analysis-targets/${randomUUID()}`).expect(404);
    expect(denied.body.error.code).toBe('NOT_FOUND');
    expect(denied.body.error.message).toBe(missing.body.error.message);
    expect(denied.body).not.toHaveProperty('data');
    expect(JSON.stringify(denied.body)).not.toContain(target.name);
    expect(JSON.stringify(denied.body)).not.toContain(target.sourceUrl);
  });

  it('renames only the display name and keeps the owned target and its reviews intact', async () => {
    const target = await targetsRepository.create(ownerAId, {
      ...validTargetInput,
      platform: ReviewPlatform.GOOGLE_MAPS,
    });
    const review = await prisma.review.create({
      data: { targetId: target.id, text: 'Good pizza', rating: 4 },
    });
    const asOwner = createTargetsApp({
      as: ownerAClerkUserId,
      validateSourceUrl: async () => true,
    });
    const renamed = await request(asOwner)
      .patch(`/api/analysis-targets/${target.id}`)
      .send({ name: '  My lunch spots  ' })
      .expect(200);
    expect(renamed.body.data).toMatchObject({
      id: target.id,
      name: 'My lunch spots',
      sourceUrl: target.sourceUrl,
    });
    expect(await targetsRepository.findById(ownerAId, target.id)).toEqual({
      ...target,
      name: 'My lunch spots',
    });
    expect(await prisma.review.findMany({ where: { targetId: target.id } })).toEqual([review]);
    const recent = await request(asOwner).get('/api/analysis-targets/recent').expect(200);
    expect(recent.body.data[0]).toMatchObject({ id: target.id, name: 'My lunch spots' });
  });

  it('rejects invalid rename requests and protects another owner’s analysis', async () => {
    const target = await targetsRepository.create(ownerAId, {
      ...validTargetInput,
      platform: ReviewPlatform.GOOGLE_MAPS,
    });
    const as = (identity: string | null) =>
      createTargetsApp({ as: identity, validateSourceUrl: async () => true });
    const path = `/api/analysis-targets/${target.id}`;
    for (const body of [
      { name: '  ' },
      { name: 'x'.repeat(201) },
      { name: 'Valid', sourceUrl: 'https://example.com' },
      { name: 'Valid', ownerId: ownerBId },
    ]) {
      await request(as(ownerAClerkUserId)).patch(path).send(body).expect(400);
    }
    const rename = { name: 'New name' };
    await request(as(null)).patch(path).send(rename).expect(401);
    const denied = await request(as(ownerBClerkUserId)).patch(path).send(rename).expect(404);
    const missing = await request(as(ownerBClerkUserId))
      .patch(`/api/analysis-targets/${randomUUID()}`)
      .send(rename)
      .expect(404);
    expect(denied.body.error).toMatchObject({
      code: 'NOT_FOUND',
      message: missing.body.error.message,
    });
    expect(await targetsRepository.findById(ownerAId, target.id)).toEqual(target);
  });

  it('denies another user a delete and leaves the target intact', async () => {
    const target = await targetsRepository.create(ownerAId, {
      name: "Joe's Pizza",
      platform: ReviewPlatform.GOOGLE_MAPS,
      sourceUrl: 'https://maps.google.com/?cid=123456',
    });
    const asA = createTargetsApp({
      as: ownerAClerkUserId,
      validateSourceUrl: vi.fn(async () => true),
    });
    const asB = createTargetsApp({
      as: ownerBClerkUserId,
      validateSourceUrl: vi.fn(async () => true),
    });

    const denied = await request(asB).delete(`/api/analysis-targets/${target.id}`).expect(404);
    expect(denied.body.error.code).toBe('NOT_FOUND');
    expect(denied.body).not.toHaveProperty('data');
    await expect(targetsRepository.findById(ownerAId, target.id)).resolves.toMatchObject({
      id: target.id,
      name: target.name,
    });

    await request(asA).delete(`/api/analysis-targets/${target.id}`).expect(204);
    await request(asA).get(`/api/analysis-targets/${target.id}`).expect(404);
    await request(asA).get('/api/analysis-targets').expect(200, { data: [] });
    await request(asA).get('/api/analysis-targets/recent').expect(200, { data: [] });
  });

  it('requires authentication before reading or deleting a target', async () => {
    const target = await targetsRepository.create(ownerAId, {
      name: "Joe's Pizza",
      platform: ReviewPlatform.GOOGLE_MAPS,
      sourceUrl: 'https://maps.google.com/?cid=123456',
    });
    const signedOut = createTargetsApp({ as: null, validateSourceUrl: vi.fn(async () => true) });

    await request(signedOut).get(`/api/analysis-targets/${target.id}`).expect(401);
    await request(signedOut).delete(`/api/analysis-targets/${target.id}`).expect(401);
    await expect(targetsRepository.findById(ownerAId, target.id)).resolves.not.toBeNull();
  });

  it('treats malformed target IDs as missing targets without querying a UUID column', async () => {
    const app = createTargetsApp({
      as: ownerAClerkUserId,
      validateSourceUrl: vi.fn(async () => true),
    });

    const read = await request(app).get('/api/analysis-targets/not-a-uuid').expect(404);
    const remove = await request(app).delete('/api/analysis-targets/not-a-uuid').expect(404);
    expect(read.body.error.code).toBe('NOT_FOUND');
    expect(remove.body.error.message).toBe(read.body.error.message);
  });

  it('lists only each authenticated owner’s targets in newest-created order', async () => {
    const olderTarget = await prisma.analysisTarget.create({
      data: {
        ownerId: ownerAId,
        name: 'A older target',
        platform: ReviewPlatform.GOOGLE_MAPS,
        sourceUrl: 'https://maps.google.com/?cid=101',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    });
    const newerTarget = await prisma.analysisTarget.create({
      data: {
        ownerId: ownerAId,
        name: 'A newer target',
        platform: ReviewPlatform.GOOGLE_MAPS,
        sourceUrl: 'https://maps.google.com/?cid=102',
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      },
    });
    const userBTarget = await prisma.analysisTarget.create({
      data: {
        ownerId: ownerBId,
        name: 'B private target',
        platform: ReviewPlatform.GOOGLE_MAPS,
        sourceUrl: 'https://maps.google.com/?cid=201',
      },
    });

    const userAResponse = await request(
      createTargetsApp({
        as: ownerAClerkUserId,
        validateSourceUrl: vi.fn(async () => true),
      }),
    ).get('/api/analysis-targets');
    const userBResponse = await request(
      createTargetsApp({
        as: ownerBClerkUserId,
        validateSourceUrl: vi.fn(async () => true),
      }),
    ).get(`/api/analysis-targets?ownerId=${ownerAId}`);

    expect(userAResponse.status).toBe(200);
    expect(userAResponse.body.data.map((target: { id: string }) => target.id)).toEqual([
      newerTarget.id,
      olderTarget.id,
    ]);
    expect(userAResponse.body.data[0]).toMatchObject({
      name: 'A newer target',
      platform: 'google_maps',
      sourceUrl: 'https://maps.google.com/?cid=102',
    });
    expect(userAResponse.body.data.every((target: { ownerId?: string }) => !target.ownerId)).toBe(
      true,
    );

    expect(userBResponse.status).toBe(200);
    expect(userBResponse.body.data).toHaveLength(1);
    expect(userBResponse.body.data[0]).toMatchObject({
      id: userBTarget.id,
      name: 'B private target',
    });
    expect(JSON.stringify(userBResponse.body)).not.toContain('A older target');
    expect(JSON.stringify(userBResponse.body)).not.toContain('A newer target');
    expect(await prisma.analysisTarget.count()).toBe(3);
  });

  it('limits the recent-target endpoint to five of the owner’s newest targets', async () => {
    const targets = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        prisma.analysisTarget.create({
          data: {
            ownerId: ownerAId,
            name: `Target ${index + 1}`,
            platform: ReviewPlatform.GOOGLE_MAPS,
            sourceUrl: `https://maps.google.com/?cid=${index + 1}`,
            createdAt: new Date(`2026-01-0${index + 1}T00:00:00.000Z`),
          },
        }),
      ),
    );

    const response = await request(
      createTargetsApp({
        as: ownerAClerkUserId,
        validateSourceUrl: vi.fn(async () => true),
      }),
    ).get('/api/analysis-targets/recent');

    expect(response.status).toBe(200);
    expect(response.body.data.map((target: { id: string }) => target.id)).toEqual(
      targets
        .slice(1)
        .reverse()
        .map((target) => target.id),
    );
    expect(response.body.data).toHaveLength(5);
  });

  it('requires authentication to list targets', async () => {
    const response = await request(
      createTargetsApp({ as: null, validateSourceUrl: vi.fn(async () => true) }),
    ).get('/api/analysis-targets');

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHENTICATED');
    expect(response.body).not.toHaveProperty('data');
  });

  it('rejects empty required values and a target with no valid owner', async () => {
    const baseTarget = {
      ownerId: ownerAId,
      platform: ReviewPlatform.GOOGLE_MAPS,
      sourceUrl: 'https://maps.google.com/?cid=123456',
    };

    await expect(
      prisma.analysisTarget.create({ data: { ...baseTarget, name: '   ' } }),
    ).rejects.toThrow();
    await expect(
      prisma.analysisTarget.create({
        data: { ...baseTarget, name: "Joe's Pizza", sourceUrl: '  ' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.analysisTarget.create({
        data: {
          ...baseTarget,
          ownerId: randomUUID(),
          name: "Joe's Pizza",
        },
      }),
    ).rejects.toThrow();

    expect(await prisma.analysisTarget.count()).toBe(0);
  });

  it('creates an authenticated user target with server-assigned ownership', async () => {
    const validateSourceUrl = vi.fn(async () => true);
    const app = createTargetsApp({
      as: 'clerk-create-target-a',
      validateSourceUrl,
    });

    const response = await request(app).post('/api/analysis-targets').send(validTargetInput);

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      id: expect.any(String),
      name: validTargetInput.name,
      platform: 'google_maps',
      sourceUrl: validTargetInput.sourceUrl,
      createdAt: expect.any(String),
    });
    expect(response.body.data).not.toHaveProperty('ownerId');
    expect(JSON.stringify(response.body)).not.toContain('clerk-create-target-a');
    expect(validateSourceUrl).toHaveBeenCalledWith(validTargetInput.sourceUrl);
    // Creating a target never starts ingestion; that only happens via S1-019's endpoint.
    expect(await prisma.ingestionRun.count()).toBe(0);

    const owner = await prisma.user.findUnique({
      where: { clerkUserId: 'clerk-create-target-a' },
    });
    expect(owner).not.toBeNull();
    if (!owner) throw new Error('Expected the authenticated user to be persisted.');
    await expect(
      targetsRepository.findById(owner.id, response.body.data.id),
    ).resolves.toMatchObject({
      name: validTargetInput.name,
      ownerId: owner.id,
      platform: ReviewPlatform.GOOGLE_MAPS,
    });
  });

  it('reopens a named analysis from the recent list with the same source, owner, and reviews', async () => {
    const asOwner = createTargetsApp({
      as: ownerAClerkUserId,
      validateSourceUrl: async () => true,
    });
    const input = { ...validTargetInput, name: 'Late-night pizza study' };
    const saved = await request(asOwner).post('/api/analysis-targets').send(input).expect(201);
    const targetId = saved.body.data.id;
    const review = await prisma.review.create({
      data: { targetId, rating: 4, text: 'Open late on weekends.' },
    });

    const recent = await request(asOwner).get('/api/analysis-targets/recent').expect(200);
    expect(recent.body.data).toHaveLength(1);
    const [entry] = recent.body.data;
    expect(entry).toMatchObject({ id: targetId, ...input });
    const reopened = await request(asOwner).get(`/api/analysis-targets/${entry.id}`).expect(200);
    expect(reopened.body.data).toMatchObject({ id: targetId, ...input });
    await expect(
      prisma.analysisTarget.findUniqueOrThrow({
        where: { id: entry.id },
        select: { ownerId: true, reviews: { select: { id: true } } },
      }),
    ).resolves.toEqual({ ownerId: ownerAId, reviews: [{ id: review.id }] });
  });

  it('rejects unsupported place URLs and leaves the database unchanged', async () => {
    const app = createTargetsApp({
      as: 'clerk-invalid-target',
      validateSourceUrl: vi.fn(async () => false),
    });

    const response = await request(app)
      .post('/api/analysis-targets')
      .send({ ...validTargetInput, sourceUrl: 'https://www.google.com/maps/search/pizza' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_FAILED');
    expect(response.body.error.details.fieldErrors.sourceUrl).toContain(
      'Enter a Google Maps place or share link.',
    );
    expect(JSON.stringify(response.body)).not.toContain(validTargetInput.name);
    expect(await prisma.analysisTarget.count()).toBe(0);
  });

  it('rejects missing fields, malformed URLs, and client-supplied ownership', async () => {
    const validateSourceUrl = vi.fn(async () => true);
    const app = createTargetsApp({ as: 'clerk-invalid-body', validateSourceUrl });
    const cases = [
      { body: { ...validTargetInput, name: ' ' }, field: 'name' },
      { body: { ...validTargetInput, sourceUrl: '' }, field: 'sourceUrl' },
      { body: { ...validTargetInput, sourceUrl: 'not-a-url' }, field: 'sourceUrl' },
      { body: { ...validTargetInput, ownerId: ownerAId }, field: 'ownerId' },
    ];

    for (const { body, field } of cases) {
      const response = await request(app).post('/api/analysis-targets').send(body);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
      if (field !== 'ownerId') {
        expect(response.body.error.details.fieldErrors[field]).toBeDefined();
      }
    }

    expect(validateSourceUrl).not.toHaveBeenCalled();
    expect(await prisma.analysisTarget.count()).toBe(0);
  });

  it('requires authentication before validating or persisting a target', async () => {
    const validateSourceUrl = vi.fn(async () => true);
    const response = await request(createTargetsApp({ as: null, validateSourceUrl }))
      .post('/api/analysis-targets')
      .send(validTargetInput);

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHENTICATED');
    expect(response.body).not.toHaveProperty('data');
    expect(validateSourceUrl).not.toHaveBeenCalled();
    expect(await prisma.analysisTarget.count()).toBe(0);
  });
});
