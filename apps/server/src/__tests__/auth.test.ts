import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createDatabase, runMigrations, type DatabaseHandle } from '../db/index.js';
import { CSRF_HEADER_NAME } from '../middleware/auth.js';

function extractCookieHeader(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) return '';
  return setCookie.split(';')[0] ?? '';
}

describe('server health, auth, and CSRF', () => {
  let dbHandle: DatabaseHandle;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    dbHandle = createDatabase(':memory:');
    runMigrations(dbHandle.db);
    app = createApp({
      db: dbHandle.db,
      config: loadConfig({
        NODE_ENV: 'test',
        COOKIE_SECURE: 'false',
        SESSION_TTL_DAYS: '7',
      }),
    });
  });

  afterEach(() => {
    dbHandle.close();
  });

  it('reports healthy and uninitialized before setup', async () => {
    const healthRes = await app.request('/api/health');
    expect(healthRes.status).toBe(200);
    const health = await healthRes.json();
    expect(health.status).toBe('ok');
    expect(health.db).toBe('ok');
    expect(health.initialized).toBe(false);

    const statusRes = await app.request('/api/auth/status');
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({
      initialized: false,
      authenticated: false,
    });
  });

  it('rejects login before initialization', async () => {
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'password123' }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('NOT_INITIALIZED');
  });

  it('completes one-time setup, enforces CSRF on logout, and handles login lifecycle', async () => {
    // 1. Validation error on short password
    const badSetup = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: '123' }),
    });
    expect(badSetup.status).toBe(400);
    expect((await badSetup.json()).error.code).toBe('VALIDATION_ERROR');

    // 2. First setup succeeds
    const setupRes = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'my-secret-password' }),
    });
    expect(setupRes.status).toBe(201);
    const setupBody = await setupRes.json();
    expect(setupBody.initialized).toBe(true);
    expect(setupBody.authenticated).toBe(true);
    expect(typeof setupBody.csrfToken).toBe('string');

    const cookie = extractCookieHeader(setupRes);
    expect(cookie).toContain('rf_session=');

    // 3. Second setup is forbidden (409 ALREADY_INITIALIZED)
    const repeatSetup = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'another-password' }),
    });
    expect(repeatSetup.status).toBe(409);
    expect((await repeatSetup.json()).error.code).toBe('ALREADY_INITIALIZED');

    // 4. Authenticated /me succeeds with session cookie
    const meRes = await app.request('/api/auth/me', {
      headers: { cookie },
    });
    expect(meRes.status).toBe(200);
    const meBody = await meRes.json();
    expect(meBody.authenticated).toBe(true);

    // 5. Logout without CSRF header fails with 403 CSRF_INVALID
    const badLogout = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: { cookie },
    });
    expect(badLogout.status).toBe(403);
    expect((await badLogout.json()).error.code).toBe('CSRF_INVALID');

    // 6. Logout with valid CSRF header succeeds
    const goodLogout = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: {
        cookie,
        [CSRF_HEADER_NAME]: setupBody.csrfToken,
      },
    });
    expect(goodLogout.status).toBe(200);
    expect(await goodLogout.json()).toEqual({ ok: true });

    // 7. Old session cookie is now unauthorized
    const afterLogoutMe = await app.request('/api/auth/me', {
      headers: { cookie },
    });
    expect(afterLogoutMe.status).toBe(401);
    expect((await afterLogoutMe.json()).error.code).toBe('UNAUTHORIZED');

    // 8. Wrong password fails with 401
    const wrongLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    expect(wrongLogin.status).toBe(401);
    expect((await wrongLogin.json()).error.code).toBe('INVALID_CREDENTIALS');

    // 9. Correct password succeeds
    const okLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'my-secret-password' }),
    });
    expect(okLogin.status).toBe(200);
    const okLoginBody = await okLogin.json();
    expect(okLoginBody.authenticated).toBe(true);
    expect(okLoginBody.csrfToken).toBeTruthy();
  });

  it('returns unified 404 error for unknown API routes', async () => {
    const res = await app.request('/api/does-not-exist');
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe('NOT_FOUND');
  });
});
