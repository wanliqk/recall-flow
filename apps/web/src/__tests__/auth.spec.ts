import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { configureApiClient } from '@/api/client';
import { createAppRouter } from '@/router';
import { useAuthStore } from '@/stores/auth';

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('web auth store and router guards', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('redirects uninitialized app to /setup', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => mockJsonResponse({ initialized: false, authenticated: false })),
    );

    const router = createAppRouter(createMemoryHistory());
    await router.push('/');
    await router.isReady();

    expect(router.currentRoute.value.name).toBe('setup');
  });

  it('redirects initialized but unauthenticated app to /login', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => mockJsonResponse({ initialized: true, authenticated: false })),
    );

    const router = createAppRouter(createMemoryHistory());
    await router.push('/');
    await router.isReady();

    expect(router.currentRoute.value.name).toBe('login');
  });

  it('sends CSRF token header on logout and clears session', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/login') {
        return mockJsonResponse({
          initialized: true,
          authenticated: true,
          csrfToken: 'csrf-token-xyz',
        });
      }
      if (url === '/api/auth/logout') {
        const headers = new Headers(init?.headers);
        expect(headers.get('x-csrf-token')).toBe('csrf-token-xyz');
        return mockJsonResponse({ ok: true });
      }
      return mockJsonResponse({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    configureApiClient({ getCsrfToken: () => auth.csrfToken });

    await auth.login('valid-password');
    expect(auth.authenticated).toBe(true);
    expect(auth.csrfToken).toBe('csrf-token-xyz');

    await auth.logout();
    expect(auth.authenticated).toBe(false);
    expect(auth.csrfToken).toBeNull();
  });
});
