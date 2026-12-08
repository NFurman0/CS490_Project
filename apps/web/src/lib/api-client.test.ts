import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, fileNameFrom } from './api-client';

describe('fileNameFrom', () => {
  it.each([
    ['attachment; filename=cafe-reviews.csv', 'cafe-reviews.csv'],
    ['attachment; filename="cafe reviews.csv"', 'cafe reviews.csv'],
    ['attachment; filename="../../evil.csv"', 'evil.csv'],
    ['attachment', null],
    [null, null],
  ])('reads %j as %j', (header, expected) => {
    expect(fileNameFrom(header)).toBe(expected);
  });
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function clientWith(fetchImpl: typeof fetch, token: string | null = 'token-123') {
  return createApiClient({
    baseUrl: 'http://localhost:3000',
    getToken: async () => token,
    fetchImpl,
  });
}

async function captureApiError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected an ApiError');
}

describe('createApiClient', () => {
  it('sends the session token as a Bearer header and returns the response data', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, { data: { authenticated: true } }),
    );

    const data = await clientWith(fetchImpl).get('/api/session');

    expect(data).toEqual({ authenticated: true });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe('http://localhost:3000/api/session');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-123');
  });

  it('sends no Authorization header when signed out', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, { data: {} }));

    await clientWith(fetchImpl, null).get('/api/session');

    expect(new Headers(fetchImpl.mock.calls[0]![1]?.headers).has('Authorization')).toBe(false);
  });

  it('posts JSON with the current session token and returns the created resource', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(201, { data: { id: 'target-1' } }),
    );

    await expect(
      clientWith(fetchImpl).post('/api/analysis-targets', { name: 'Place' }),
    ).resolves.toEqual({ id: 'target-1' });

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe('http://localhost:3000/api/analysis-targets');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-123');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    expect(init?.body).toBe(JSON.stringify({ name: 'Place' }));
  });

  it('patches the selected resource with the signed-in session', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, { data: { name: 'Lunch' } }),
    );
    const path = '/api/analysis-targets/target-1';
    await expect(clientWith(fetchImpl).patch(path, { name: 'Lunch' })).resolves.toEqual({
      name: 'Lunch',
    });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe('http://localhost:3000' + path);
    expect(init?.method).toBe('PATCH');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-123');
    expect(init?.body).toBe(JSON.stringify({ name: 'Lunch' }));
  });

  it('replaces a resource with PUT using the signed-in session', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, { data: { questions: ['What changed?'] } }),
    );
    const path = '/api/quick-questions';

    await expect(
      clientWith(fetchImpl).put(path, { questions: ['What changed?'] }),
    ).resolves.toEqual({
      questions: ['What changed?'],
    });

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe('http://localhost:3000' + path);
    expect(init?.method).toBe('PUT');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-123');
    expect(init?.body).toBe(JSON.stringify({ questions: ['What changed?'] }));
  });

  it('deletes with the session token and accepts an empty 204 response', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const path = '/api/analysis-targets/target-1';

    await expect(clientWith(fetchImpl).delete(path)).resolves.toBeUndefined();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe('http://localhost:3000' + path);
    expect(init?.method).toBe('DELETE');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-123');
    expect(init?.body).toBeUndefined();
  });

  it('preserves structured field errors for validation feedback', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(400, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Please check the highlighted fields.',
          details: { fieldErrors: { sourceUrl: ['Enter a Google Maps place or share link.'] } },
        },
      }),
    );

    const error = await captureApiError(clientWith(fetchImpl).post('/api/analysis-targets', {}));

    expect(error.details).toEqual({
      fieldErrors: { sourceUrl: ['Enter a Google Maps place or share link.'] },
    });
  });

  it('turns an error envelope into a user-safe message and keeps the code', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'jwt expired' } }),
    );

    const error = await captureApiError(clientWith(fetchImpl).get('/api/session'));

    expect(error.status).toBe(401);
    expect(error.code).toBe('UNAUTHENTICATED');
    expect(error.message).toBe('Your session has ended. Sign in again to continue.');
    expect(error.message).not.toContain('jwt');
  });

  it('reports an unreachable API without exposing the network error', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new TypeError('Failed to fetch: ECONNREFUSED 127.0.0.1:3000');
    });

    const error = await captureApiError(clientWith(fetchImpl).get('/api/session'));

    expect(error.status).toBe(0);
    expect(error.message).toBe(
      'Can’t reach ReviewLens right now. Check your connection and try again.',
    );
  });

  it('downloads a file with the session token and reads its suggested name', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response('rating\r\n5\r\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename=cafe-a-reviews.csv',
          },
        }),
    );

    const file = await clientWith(fetchImpl).download('/api/analysis-targets/t/reviews/export');

    expect(file.fileName).toBe('cafe-a-reviews.csv');
    expect(await file.blob.text()).toBe('rating\r\n5\r\n');
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-123');
  });

  it('turns a failed download into the same user-safe ApiError', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Analysis target not found.' } }),
    );

    const error = await captureApiError(clientWith(fetchImpl).download('/api/x/export'));

    expect(error.status).toBe(404);
    expect(error.code).toBe('NOT_FOUND');
  });

  it('falls back to a generic message for a non-JSON error page', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response('<html>502 Bad Gateway</html>', { status: 502 }),
    );

    const error = await captureApiError(clientWith(fetchImpl).get('/api/session'));

    expect(error.message).toBe('Something went wrong on our side. Please try again.');
  });
});
