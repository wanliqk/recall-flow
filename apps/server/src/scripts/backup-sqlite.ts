import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { loadConfig } from '../config.js';

export interface BackupResult {
  sourcePath: string;
  backupPath: string;
  bytes: number;
  prunedCount: number;
}

export async function backupSqliteDatabase(options: {
  sourcePath: string;
  backupDir: string;
  retentionDays?: number;
}): Promise<BackupResult> {
  const retentionDays = options.retentionDays ?? 14;
  fs.mkdirSync(options.backupDir, { recursive: true });

  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '_')
    .slice(0, 19);
  const backupPath = path.join(options.backupDir, `recall-flow-${stamp}.sqlite`);

  const db = new Database(options.sourcePath, {
    readonly: true,
    fileMustExist: true,
  });

  try {
    await db.backup(backupPath);
  } finally {
    db.close();
  }

  const stat = fs.statSync(backupPath);

  // Prune backups older than retentionDays
  let prunedCount = 0;
  if (retentionDays > 0) {
    const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    for (const entry of fs.readdirSync(options.backupDir)) {
      if (!entry.startsWith('recall-flow-') || !entry.endsWith('.sqlite')) continue;
      const fullPath = path.join(options.backupDir, entry);
      if (fullPath === backupPath) continue;
      const entryStat = fs.statSync(fullPath);
      if (entryStat.mtimeMs < cutoffMs) {
        fs.unlinkSync(fullPath);
        prunedCount += 1;
      }
    }
  }

  return {
    sourcePath: options.sourcePath,
    backupPath,
    bytes: stat.size,
    prunedCount,
  };
}

async function runCli() {
  const config = loadConfig();
  const backupDir =
    process.argv[2] ??
    process.env.BACKUP_DIR ??
    path.resolve(path.dirname(config.databasePath), 'backups');
  const retentionDays = Number.parseInt(process.env.BACKUP_RETENTION_DAYS ?? '14', 10);

  const result = await backupSqliteDatabase({
    sourcePath: config.databasePath,
    backupDir,
    retentionDays: Number.isNaN(retentionDays) ? 14 : retentionDays,
  });

  console.log(JSON.stringify(result, null, 2));
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  void runCli();
}
