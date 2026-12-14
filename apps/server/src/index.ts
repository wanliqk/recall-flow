import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createDatabase, runMigrations } from './db/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load local .env first, then fallback to monorepo root .env
dotenv.config();
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const config = loadConfig();
const dbHandle = createDatabase(config.databasePath);
runMigrations(dbHandle.db);

const app = createApp({
  db: dbHandle.db,
  config,
});

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
  },
  (info) => {
    console.log(`[recall-flow] server listening on http://${info.address}:${info.port}`);
  },
);

const shutdown = () => {
  server.close(() => {
    dbHandle.close();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
