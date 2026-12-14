import fs from 'node:fs';
import path from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { loadAiConfig } from './ai/config.js';
import { AiGateway } from './ai/gateway.js';
import type { ServerConfig } from './config.js';
import type { AppDatabase } from './db/index.js';
import { AppError, handleAppError } from './lib/errors.js';
import { attachSession, type AppBindings } from './middleware/auth.js';
import { createAiRoutes } from './routes/ai.js';
import { createAuthRoutes } from './routes/auth.js';
import { createCardRoutes } from './routes/cards.js';
import { createDeckRoutes } from './routes/decks.js';
import { createHealthRoutes } from './routes/health.js';
import { createReviewRoutes } from './routes/review.js';

export interface CreateAppOptions {
  db: AppDatabase;
  config: ServerConfig;
  aiGateway?: AiGateway;
  version?: string;
}

export function createApp({
  db,
  config,
  aiGateway = new AiGateway(loadAiConfig()),
  version = '0.1.0',
}: CreateAppOptions) {
  const app = new Hono<AppBindings>();

  app.onError(handleAppError);

  // Attach session to all API requests
  app.use('/api/*', attachSession(db));

  // Public & auth routes
  app.route('/api/health', createHealthRoutes(db, version));
  app.route('/api/auth', createAuthRoutes(db, config));

  // Protected domain routes
  app.route('/api/decks', createDeckRoutes(db));
  app.route('/api/cards', createCardRoutes(db));
  app.route('/api/review', createReviewRoutes(db, aiGateway));
  app.route('/api/ai', createAiRoutes(db, aiGateway));

  // API 404 fallback
  app.all('/api/*', () => {
    throw new AppError(404, 'NOT_FOUND', '请求的接口不存在');
  });

  // Production static web hosting (same-origin monolith)
  if (config.webDistDir && fs.existsSync(config.webDistDir)) {
    const webRoot = path.resolve(config.webDistDir);
    const indexHtmlPath = path.join(webRoot, 'index.html');

    app.use('/*', serveStatic({ root: webRoot }));

    if (fs.existsSync(indexHtmlPath)) {
      const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
      app.get('*', (c) => c.html(indexHtml));
    }
  }

  return app;
}
