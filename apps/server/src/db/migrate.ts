import 'dotenv/config';
import { loadConfig } from '../config.js';
import { createDatabase, runMigrations } from './index.js';

const config = loadConfig();
const handle = createDatabase(config.databasePath);

try {
  runMigrations(handle.db);
  console.log(`Migrations applied successfully to ${config.databasePath}`);
} finally {
  handle.close();
}
