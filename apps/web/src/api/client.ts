import type { ApiErrorCode, ApiErrorResponse } from '@recall-flow/shared';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode | 'NETWORK_ERROR';
  readonly details?: unknown;

  constructor(
    status: number,
    code: ApiErrorCode | 'NETWORK_ERROR',
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let csrfTokenGetter: () => string | null = () => null;
let unauthorizedHandler: (() => void) | null = null;

export function configureApiClient(options: {
  getCsrfToken: () => string | null;
  onUnauthorized?: () => void;
}) {
  csrfTokenGetter = options.getCsrfToken;
  unauthorizedHandler = options.onUnauthorized ?? null;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);

  if (init.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  if (!SAFE_METHODS.has(method)) {
    const csrfToken = csrfTokenGetter();
    if (csrfToken) {
      headers.set('x-csrf-token', csrfToken);
    }
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      method,
      headers,
      credentials: 'include',
    });
  } catch {
    throw new ApiClientError(0, 'NETWORK_ERROR', '网络请求失败，请检查服务端是否运行');
  }

  const contentType = response.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json')
    ? await response.json().catch(() => null)
    : null;

  if (!response.ok) {
    const apiErr = data as ApiErrorResponse | null;
    const code = apiErr?.error?.code ?? 'INTERNAL_ERROR';
    const message = apiErr?.error?.message ?? `请求失败 (${response.status})`;

    if (response.status === 401 && unauthorizedHandler) {
      unauthorizedHandler();
    }

    throw new ApiClientError(response.status, code, message, apiErr?.error?.details);
  }

  return data as T;
}
