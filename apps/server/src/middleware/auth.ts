import { eq, lt } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { ServerConfig } from '../config.js';
import type { AppDatabase } from '../db/index.js';
import { authSessions } from '../db/schema.js';
import { generateToken, hashToken, safeEqual } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';

export const SESSION_COOKIE_NAME = 'rf_session';
export const CSRF_HEADER_NAME = 'x-csrf-token';

export interface SessionInfo {
  tokenHash: string;
  csrfToken: string;
  createdAt: number;
  expiresAt: number;
}

export interface AppBindings {
  Variables: {
    session: SessionInfo | null;
  };
}

function isSecureRequest(c: Context, config: ServerConfig): boolean {
  if (config.cookieSecure) {
    return true;
  }
  const forwardedProto = c.req.header('x-forwarded-proto');
  return forwardedProto === 'https';
}

export function createSession(
  c: Context,
  db: AppDatabase,
  config: ServerConfig,
): { csrfToken: string; expiresAt: number } {
  const now = Date.now();
  const ttlMs = config.sessionTtlDays * 24 * 60 * 60 * 1000;
  const expiresAt = now + ttlMs;
  const rawToken = generateToken(32);
  const tokenHash = hashToken(rawToken);
  const csrfToken = generateToken(24);
  const userAgent = c.req.header('user-agent')?.slice(0, 256) ?? null;

  // Purge expired sessions opportunistically
  db.delete(authSessions).where(lt(authSessions.expiresAt, now)).run();

  db.insert(authSessions)
    .values({
      tokenHash,
      csrfToken,
      expiresAt,
      createdAt: now,
      lastSeenAt: now,
      userAgent,
    })
    .run();

  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isSecureRequest(c, config),
    path: '/',
    maxAge: config.sessionTtlDays * 24 * 60 * 60,
  });

  return { csrfToken, expiresAt };
}

export function clearSessionCookie(c: Context, config: ServerConfig): void {
  deleteCookie(c, SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isSecureRequest(c, config),
    path: '/',
  });
}

export function attachSession(db: AppDatabase): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const rawToken = getCookie(c, SESSION_COOKIE_NAME);
    if (!rawToken) {
      c.set('session', null);
      await next();
      return;
    }

    const tokenHash = hashToken(rawToken);
    const now = Date.now();
    const record = db
      .select()
      .from(authSessions)
      .where(eq(authSessions.tokenHash, tokenHash))
      .get();

    if (!record || record.expiresAt <= now) {
      if (record) {
        db.delete(authSessions).where(eq(authSessions.tokenHash, tokenHash)).run();
      }
      c.set('session', null);
      await next();
      return;
    }

    // Update lastSeenAt if more than 5 minutes have elapsed
    if (now - record.lastSeenAt > 5 * 60 * 1000) {
      db.update(authSessions)
        .set({ lastSeenAt: now })
        .where(eq(authSessions.tokenHash, tokenHash))
        .run();
    }

    c.set('session', {
      tokenHash: record.tokenHash,
      csrfToken: record.csrfToken,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
    });

    await next();
  };
}

export const requireAuth: MiddlewareHandler<AppBindings> = async (c, next) => {
  const session = c.get('session');
  if (!session) {
    throw new AppError(401, 'UNAUTHORIZED', '请先登录');
  }
  await next();
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const requireCsrf: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (SAFE_METHODS.has(c.req.method.toUpperCase())) {
    await next();
    return;
  }

  const session = c.get('session');
  if (!session) {
    throw new AppError(401, 'UNAUTHORIZED', '请先登录');
  }

  const headerToken = c.req.header(CSRF_HEADER_NAME);
  if (!headerToken || !safeEqual(headerToken, session.csrfToken)) {
    throw new AppError(403, 'CSRF_INVALID', 'CSRF 校验失败，请刷新页面后重试');
  }

  await next();
};
