import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase, runMigrations } from '../db/index.js';
import { decks } from '../db/schema.js';
import { backupSqliteDatabase } from '../scripts/backup-sqlite.js';

describe('SQLite online hot backup and restore', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('backs up a live WAL SQLite database and restores all records cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-backup-test-'));
    tempDirs.push(tmpDir);

    const livePath = path.join(tmpDir, 'live.sqlite');
    const backupDir = path.join(tmpDir, 'backups');

    const liveHandle = createDatabase(livePath);
    runMigrations(liveHandle.db);

    const nowMs = Date.now();
    liveHandle.db
      .insert(decks)
      .values({
        id: 'deck-live-1',
        name: '热备验证卡组',
        description: '验证 WAL 热备可恢复',
        archived: false,
        createdAt: nowMs,
        updatedAt: nowMs,
      })
      .run();

    // Perform online hot backup while the live WAL connection is still open!
    const backup = await backupSqliteDatabase({
      sourcePath: livePath,
      backupDir,
      retentionDays: 14,
    });
    liveHandle.close();

    expect(fs.existsSync(backup.backupPath)).toBe(true);
    expect(backup.bytes).toBeGreaterThan(0);

    // Open restored backup database and verify contents
    const restoredHandle = createDatabase(backup.backupPath);
    try {
      const restoredDecks = restoredHandle.db.select().from(decks).all();
      expect(restoredDecks).toHaveLength(1);
      expect(restoredDecks[0]?.name).toBe('热备验证卡组');
    } finally {
      restoredHandle.close();
    }
  });
});
