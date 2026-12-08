import { apiErrorResponseSchema, type ErrorCode } from '@reviewlens/shared';
import { FALLBACK_MESSAGE, NETWORK_ERROR_MESSAGE, userMessageFor } from './errors';

/** A failed API call. `message` is always safe to show to the user. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: ErrorCode,
    options?: { cause?: unknown },
    readonly details?: Record<string, unknown>,
  ) {
    super(message, options);
    this.name = 'ApiError';
  }
}

export interface DownloadedFile {
  blob: Blob;
  /** The server's suggested name, or null when it sent none. */
  fileName: string | null;
}

export interface ApiClient {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
  put<T>(path: string, body: unknown): Promise<T>;
  patch<T>(path: string, body: unknown): Promise<T>;
  delete(path: string): Promise<void>;
  /** A file response, such as an export. Needs the token, so a plain link cannot do it. */
  download(path: string): Promise<DownloadedFile>;
}

/**
 * The plain `filename` of a Content-Disposition header, quoted or not. Path
 * parts are dropped so a header can never suggest a folder.
 */
export function fileNameFrom(header: string | null): string | null {
  const match = header && /filename\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(header);
  const name = match ? (match[1] ?? match[2] ?? '') : '';
  const base = name.split(/[\\/]/).pop()?.trim() ?? '';
  return base || null;
}

export interface ApiClientOptions {
  baseUrl: string;
  /** Returns the current Clerk session token, or null when signed out. */
  getToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
}

/**
 * The only way the web app calls the API. Attaches the session token so feature
 * code never builds auth headers itself (docs/security-guardrails.md §1.1).
 */
export function createApiClient({
  baseUrl,
  getToken,
  fetchImpl = (input, init) => fetch(input, init),
}: ApiClientOptions): ApiClient {
  async function send(
    path: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    accept: string,
    requestBody?: unknown,
  ): Promise<Response> {
    const token = await getToken();
    const headers: Record<string, string> = { Accept: accept };
    if (requestBody !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;

    let response: Response;
    try {
      response = await fetchImpl(new URL(path, baseUrl), {
        method,
        headers,
        body: requestBody === undefined ? undefined : JSON.stringify(requestBody),
      });
    } catch (error) {
      throw new ApiError(0, NETWORK_ERROR_MESSAGE, undefined, { cause: error });
    }

    if (!response.ok) {
      // Errors are the JSON envelope even when the success body is a file.
      const body: unknown = await response.json().catch(() => null);
      const parsed = apiErrorResponseSchema.safeParse(body);
      throw new ApiError(
        response.status,
        userMessageFor(body),
        parsed.success ? parsed.data.error.code : undefined,
        undefined,
        parsed.success ? parsed.data.error.details : undefined,
      );
    }
    return response;
  }

  async function request<T>(
    path: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
    requestBody?: unknown,
  ): Promise<T> {
    const response = await send(path, method, 'application/json', requestBody);
    const body: unknown = await response.json().catch(() => null);
    if (body && typeof body === 'object' && 'data' in body) return body.data as T;
    throw new ApiError(response.status, FALLBACK_MESSAGE);
  }

  async function download(path: string): Promise<DownloadedFile> {
    const response = await send(path, 'GET', '*/*');
    let blob: Blob;
    try {
      blob = await response.blob();
    } catch (error) {
      throw new ApiError(0, NETWORK_ERROR_MESSAGE, undefined, { cause: error });
    }
    return { blob, fileName: fileNameFrom(response.headers.get('Content-Disposition')) };
  }

  return {
    get: <T>(path: string) => request<T>(path, 'GET'),
    post: <T>(path: string, body: unknown) => request<T>(path, 'POST', body),
    put: <T>(path: string, body: unknown) => request<T>(path, 'PUT', body),
    patch: <T>(path: string, body: unknown) => request<T>(path, 'PATCH', body),
    async delete(path) {
      const response = await send(path, 'DELETE', 'application/json');
      if (response.status !== 204) throw new ApiError(response.status, FALLBACK_MESSAGE);
    },
    download,
  };
}
