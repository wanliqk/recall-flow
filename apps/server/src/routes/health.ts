import { sql } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppDatabase } from '../db/index.js';
import { authConfig } from '../db/schema.js';
import type { AppBindings } from '../middleware/auth.js';

export function createHealthRoutes(db: AppDatabase, version: string) {
  const router = new Hono<AppBindings>();

  router.get('/', (c) => {
    db.get(sql`SELECT 1 AS ok`);
    const configRow = db.select({ id: authConfig.id }).from(authConfig).get();

    return c.json({
      status: 'ok' as const,
      db: 'ok' as const,
      initialized: Boolean(configRow),
      version,
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
