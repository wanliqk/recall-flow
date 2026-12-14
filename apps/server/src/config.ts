import path from 'node:path';

export interface ServerConfig {
  host: string;
  port: number;
  nodeEnv: string;
  databasePath: string;
  sessionTtlDays: number;
  cookieSecure: boolean;
  webDistDir?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number.parseInt(env.PORT ?? '3001', 10);
  const sessionTtlDays = Number.parseInt(env.SESSION_TTL_DAYS ?? '30', 10);

  return {
    host: env.HOST ?? '127.0.0.1',
    port: Number.isNaN(port) ? 3001 : port,
    nodeEnv: env.NODE_ENV ?? 'development',
    databasePath: env.DATABASE_PATH ?? path.resolve(process.cwd(), 'data/recall-flow.sqlite'),
    sessionTtlDays: Number.isNaN(sessionTtlDays) ? 30 : Math.max(1, sessionTtlDays),
    cookieSecure: env.COOKIE_SECURE === 'true',
    webDistDir: env.WEB_DIST_DIR || undefined,
  };
}
