import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase, runMigrations } from '../db/index.js';
import { cardSchedules, cards, decks } from '../db/schema.js';
import { importMemoryToolDatabase } from '../scripts/import-memory-tool.js';

describe('memory-tool read-only lossless import script', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('imports decks and items losslessly, leaves source DB untouched, and is idempotent on re-run', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-import-test-'));
    tempDirs.push(tmpDir);
    const sourcePath = path.join(tmpDir, 'memory-tool.sqlite');

    // Create a mock legacy memory-tool SQLite database
    const legacy = new Database(sourcePath);
    legacy.exec(`
      CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT);
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        category_id INTEGER,
        mode TEXT,
        title TEXT,
        question TEXT,
        answer TEXT,
        notes TEXT,
        reps INTEGER DEFAULT 0
      );
      INSERT INTO categories (id, name, description) VALUES (1, '旧库卡组A', '来自 memory-tool');
      INSERT INTO items (id, category_id, mode, title, question, answer, notes, reps) VALUES
        (10, 1, 'exact', '三大特性', '默写 OOP 三大特性', '封装\n继承\n多态', '经典题', 2),
        (11, 1, 'cloze', '三次握手', '补全握手报文', '依次发送 {{SYN}}、{{SYN-ACK}}、{{ACK}}', '', 1),
        (12, 1, 'flashcard', 'HTTP 409', '409 是什么？', 'Conflict', '状态冲突', 0);
    `);
    legacy.close();

    const sourceBytesBefore = fs.readFileSync(sourcePath);

    const targetHandle = createDatabase(':memory:');
    runMigrations(targetHandle.db);

    try {
      // 1. Dry run writes nothing
      const drySummary = importMemoryToolDatabase({
        sourcePath,
        targetDb: targetHandle.db,
        dryRun: true,
      });
      expect(drySummary.decksCreated).toBe(1);
      expect(drySummary.cardsImported).toBe(3);
      expect(targetHandle.db.select().from(cards).all()).toHaveLength(0);

      // 2. Real import commits all decks, cards, and schedules
      const realSummary = importMemoryToolDatabase({
        sourcePath,
        targetDb: targetHandle.db,
        dryRun: false,
      });
      expect(realSummary.decksCreated).toBe(1);
      expect(realSummary.cardsImported).toBe(3);
      expect(realSummary.cardsSkipped).toBe(0);

      expect(targetHandle.db.select().from(decks).all()).toHaveLength(1);
      const importedCards = targetHandle.db.select().from(cards).all();
      expect(importedCards).toHaveLength(3);
      expect(importedCards.map((c) => c.mode).sort()).toEqual(['cloze', 'exact', 'flashcard']);
      expect(targetHandle.db.select().from(cardSchedules).all()).toHaveLength(3);

      // 3. Re-running import is idempotent (skips already imported items)
      const secondRun = importMemoryToolDatabase({
        sourcePath,
        targetDb: targetHandle.db,
        dryRun: false,
      });
      expect(secondRun.cardsImported).toBe(0);
      expect(secondRun.cardsSkipped).toBe(3);

      // 4. Verify source SQLite file is byte-for-byte untouched
      const sourceBytesAfter = fs.readFileSync(sourcePath);
      expect(sourceBytesAfter.equals(sourceBytesBefore)).toBe(true);
    } finally {
      targetHandle.close();
    }
  });
});
