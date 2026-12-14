import { LoginRequestSchema, SetupRequestSchema } from '@recall-flow/shared';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { ServerConfig } from '../config.js';
import type { AppDatabase } from '../db/index.js';
import { authConfig, authSessions } from '../db/schema.js';
import { hashPassword, verifyPassword } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import {
  clearSessionCookie,
  createSession,
  requireAuth,
  requireCsrf,
  type AppBindings,
} from '../middleware/auth.js';

export function createAuthRoutes(db: AppDatabase, config: ServerConfig) {
  const router = new Hono<AppBindings>();

  router.get('/status', (c) => {
    const configRow = db.select({ id: authConfig.id }).from(authConfig).get();
    const initialized = Boolean(configRow);
    const session = initialized ? c.get('session') : null;

    return c.json({
      initialized,
      authenticated: Boolean(session),
      ...(session ? { csrfToken: session.csrfToken } : {}),
    });
  });

  router.post('/setup', async (c) => {
    const existing = db.select({ id: authConfig.id }).from(authConfig).get();
    if (existing) {
      throw new AppError(409, 'ALREADY_INITIALIZED', '系统已完成初始化，禁止重复设置');
    }

    const body = await c.req.json().catch(() => null);
    const parsed = SetupRequestSchema.parse(body);

    const now = Date.now();
    const passwordHash = hashPassword(parsed.password);

    try {
      db.insert(authConfig)
        .values({
          id: 1,
          passwordHash,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    } catch {
      throw new AppError(409, 'ALREADY_INITIALIZED', '系统已完成初始化，禁止重复设置');
    }

    const { csrfToken } = createSession(c, db, config);

    return c.json(
      {
        initialized: true,
        authenticated: true,
        csrfToken,
      },
      201,
    );
  });

  router.post('/login', async (c) => {
    const configRow = db.select().from(authConfig).where(eq(authConfig.id, 1)).get();
    if (!configRow) {
      throw new AppError(400, 'NOT_INITIALIZED', '系统尚未初始化，请先完成首次安装');
    }

    const body = await c.req.json().catch(() => null);
    const parsed = LoginRequestSchema.parse(body);

    if (!verifyPassword(parsed.password, configRow.passwordHash)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', '密码错误');
    }

    const { csrfToken } = createSession(c, db, config);

    return c.json({
      initialized: true,
      authenticated: true,
      csrfToken,
    });
  });

  router.post('/logout', requireAuth, requireCsrf, (c) => {
    const session = c.get('session')!;
    db.delete(authSessions).where(eq(authSessions.tokenHash, session.tokenHash)).run();
    clearSessionCookie(c, config);
    return c.json({ ok: true as const });
  });

  router.get('/me', requireAuth, (c) => {
    const session = c.get('session')!;
    return c.json({
      authenticated: true as const,
      sessionCreatedAt: session.createdAt,
      sessionExpiresAt: session.expiresAt,
    });
  });

  return router;
}
