import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseClozeTemplate, type CardMode } from '@recall-flow/shared';
import Database from 'better-sqlite3';
import { loadConfig } from '../config.js';
import { createDatabase, runMigrations, type AppDatabase } from '../db/index.js';
import { cardSchedules, cards, decks } from '../db/schema.js';
import { createInitialSchedule } from '../lib/fsrs.js';

export interface ImportSummary {
  dryRun: boolean;
  sourcePath: string;
  decksCreated: number;
  cardsImported: number;
  cardsSkipped: number;
}

interface RawRow {
  [key: string]: unknown;
}

function getTableNames(sqlite: Database.Database): Set<string> {
  const rows = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function pickFirstString(row: RawRow, keys: string[]): string {
  for (const key of keys) {
    const val = row[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

function pickFirstNumber(row: RawRow, keys: string[]): number | null {
  for (const key of keys) {
    const val = row[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
    if (typeof val === 'string' && val.trim()) {
      const parsed = Date.parse(val);
      if (!Number.isNaN(parsed)) return parsed;
      const num = Number(val);
      if (Number.isFinite(num)) return num;
    }
  }
  return null;
}

function normalizeTimestampMs(val: number | null, fallbackMs: number): number {
  if (val === null) return fallbackMs;
  // Convert unix seconds to ms if value looks like seconds (< year 2286 in seconds)
  return val > 0 && val < 10_000_000_000 ? val * 1000 : val;
}

function inferCardPayload(row: RawRow): {
  mode: CardMode;
  title: string;
  prompt: string;
  content: unknown;
} {
  const explicitMode = pickFirstString(row, ['mode', 'type', 'card_type']).toLowerCase();
  const title = pickFirstString(row, ['title', 'name', 'heading', 'topic']);
  const prompt =
    pickFirstString(row, ['prompt', 'question', 'front', 'cue']) ||
    title ||
    '请回忆该条目内容';
  const answerText = pickFirstString(row, [
    'answer',
    'back',
    'content',
    'body',
    'text',
    'reference_answer',
  ]);
  const notes = pickFirstString(row, ['notes', 'note', 'remark', 'explanation']);

  // 1. Cloze detection
  if (
    explicitMode === 'cloze' ||
    (answerText && parseClozeTemplate(answerText).blanks.length > 0)
  ) {
    const template = answerText || prompt;
    if (parseClozeTemplate(template).blanks.length > 0) {
      return {
        mode: 'cloze',
        title,
        prompt,
        content: {
          template,
          ...(notes ? { notes } : {}),
        },
      };
    }
  }

  // 2. Exact recall / checklist detection
  const rawItems = row.items_json ?? row.items;
  if (explicitMode === 'exact' || explicitMode === 'list' || typeof rawItems === 'string') {
    let items: string[] = [];
    if (typeof rawItems === 'string') {
      try {
        const parsed = JSON.parse(rawItems);
        if (Array.isArray(parsed)) {
          items = parsed.map((v) => String(v).trim()).filter(Boolean);
        }
      } catch {
        items = rawItems
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }
    if (items.length === 0 && answerText) {
      items = answerText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (items.length > 0) {
      const ordered = row.ordered === 0 || row.ordered === false ? false : true;
      return {
        mode: 'exact',
        title,
        prompt,
        content: {
          items,
          ordered,
          ...(notes ? { notes } : {}),
        },
      };
    }
  }

  // 3. Semantic QA
  if (explicitMode === 'semantic_qa' || explicitMode === 'qa') {
    return {
      mode: 'semantic_qa',
      title,
      prompt,
      content: {
        ...(answerText ? { referenceAnswer: answerText } : {}),
        keyPoints: [],
        ...(notes ? { notes } : {}),
      },
    };
  }

  // 4. Default: lossless flashcard
  return {
    mode: 'flashcard',
    title,
    prompt,
    content: {
      back: answerText || prompt,
      ...(notes ? { notes } : {}),
    },
  };
}

export function importMemoryToolDatabase(options: {
  sourcePath: string;
  targetDb: AppDatabase;
  dryRun?: boolean;
}): ImportSummary {
  const dryRun = Boolean(options.dryRun);
  const sourceDb = new Database(options.sourcePath, {
    readonly: true,
    fileMustExist: true,
  });

  try {
    const tables = getTableNames(sourceDb);
    const deckTable = ['decks', 'categories', 'groups', 'topics'].find((t) => tables.has(t));
    const itemTable = ['cards', 'items', 'memories', 'entries', 'questions'].find((t) =>
      tables.has(t),
    );

    if (!itemTable) {
      throw new Error(
        `未在源库中发现可识别的条目表（当前表：${Array.from(tables).join(', ') || '无'}）`,
      );
    }

    const sourceDecks: RawRow[] = deckTable
      ? (sourceDb.prepare(`SELECT * FROM "${deckTable}"`).all() as RawRow[])
      : [];
    const sourceItems: RawRow[] = sourceDb
      .prepare(`SELECT * FROM "${itemTable}"`)
      .all() as RawRow[];

    // Build set of already-imported provenance tags for idempotency
    const existingCards = options.targetDb
      .select({ tagsJson: cards.tagsJson })
      .from(cards)
      .all();
    const importedTags = new Set<string>();
    for (const c of existingCards) {
      try {
        const parsed = JSON.parse(c.tagsJson) as string[];
        for (const tag of parsed) {
          if (tag.startsWith('memory-tool:')) {
            importedTags.add(tag);
          }
        }
      } catch {
        // Ignore malformed tag JSON
      }
    }

    // Map existing decks by name so re-runs reuse the same deck
    const existingDecks = options.targetDb.select().from(decks).all();
    const deckIdByName = new Map<string, string>(existingDecks.map((d) => [d.name, d.id]));
    const sourceDeckIdToTargetId = new Map<string, string>();

    const now = new Date();
    const nowMs = now.getTime();
    let decksCreated = 0;
    let cardsImported = 0;
    let cardsSkipped = 0;

    const plannedDecks: Array<{
      id: string;
      name: string;
      description: string;
      createdAt: number;
      updatedAt: number;
    }> = [];

    const ensureDeck = (name: string, description = '', sourceKey?: string): string => {
      const normalizedName = name.trim() || 'Imported from memory-tool';
      const existingId = deckIdByName.get(normalizedName);
      if (existingId) {
        if (sourceKey) sourceDeckIdToTargetId.set(sourceKey, existingId);
        return existingId;
      }

      const newId = randomUUID();
      deckIdByName.set(normalizedName, newId);
      if (sourceKey) sourceDeckIdToTargetId.set(sourceKey, newId);
      plannedDecks.push({
        id: newId,
        name: normalizedName,
        description,
        createdAt: nowMs,
        updatedAt: nowMs,
      });
      decksCreated += 1;
      return newId;
    };

    for (const sd of sourceDecks) {
      const sourceKey = sd.id !== undefined ? String(sd.id) : undefined;
      const name = pickFirstString(sd, ['name', 'title']) || `memory-tool-${sourceKey ?? 'deck'}`;
      const description = pickFirstString(sd, ['description', 'desc', 'notes']);
      ensureDeck(name, description, sourceKey);
    }

    const plannedCards: Array<{
      card: typeof cards.$inferInsert;
      schedule: typeof cardSchedules.$inferInsert;
    }> = [];

    for (let idx = 0; idx < sourceItems.length; idx++) {
      const row = sourceItems[idx]!;
      const sourceId = row.id !== undefined ? String(row.id) : `row-${idx + 1}`;
      const provenanceTag = `memory-tool:${sourceId}`;

      if (importedTags.has(provenanceTag)) {
        cardsSkipped += 1;
        continue;
      }

      const sourceDeckRef = row.deck_id ?? row.category_id ?? row.group_id ?? row.topic_id;
      const inlineDeckName = pickFirstString(row, ['deck_name', 'category', 'group_name']);
      let targetDeckId: string;

      if (sourceDeckRef !== undefined && sourceDeckRef !== null && sourceDeckIdToTargetId.has(String(sourceDeckRef))) {
        targetDeckId = sourceDeckIdToTargetId.get(String(sourceDeckRef))!;
      } else if (inlineDeckName) {
        targetDeckId = ensureDeck(inlineDeckName, 'Imported from memory-tool');
      } else {
        targetDeckId = ensureDeck('Imported from memory-tool', '从旧库 memory-tool 无损导入');
      }

      const payload = inferCardPayload(row);
      const cardId = randomUUID();
      const createdAt = normalizeTimestampMs(
        pickFirstNumber(row, ['created_at', 'createdAt']),
        nowMs,
      );
      const updatedAt = normalizeTimestampMs(
        pickFirstNumber(row, ['updated_at', 'updatedAt']),
        createdAt,
      );

      const baseSchedule = createInitialSchedule(cardId, now);
      const sourceDue = pickFirstNumber(row, ['due', 'next_review_at', 'next_review']);
      const sourceReps = pickFirstNumber(row, ['reps', 'review_count']);
      const sourceLapses = pickFirstNumber(row, ['lapses', 'wrong_count']);

      plannedCards.push({
        card: {
          id: cardId,
          deckId: targetDeckId,
          mode: payload.mode,
          title: payload.title,
          prompt: payload.prompt,
          contentJson: JSON.stringify(payload.content),
          tagsJson: JSON.stringify(['imported', provenanceTag]),
          suspended: false,
          createdAt,
          updatedAt,
        },
        schedule: {
          ...baseSchedule,
          due: sourceDue !== null ? normalizeTimestampMs(sourceDue, nowMs) : baseSchedule.due,
          reps: sourceReps !== null ? Math.max(0, Math.floor(sourceReps)) : baseSchedule.reps,
          lapses:
            sourceLapses !== null ? Math.max(0, Math.floor(sourceLapses)) : baseSchedule.lapses,
        },
      });
      importedTags.add(provenanceTag);
      cardsImported += 1;
    }

    if (!dryRun) {
      options.targetDb.transaction((tx) => {
        for (const d of plannedDecks) {
          tx.insert(decks).values(d).run();
        }
        for (const item of plannedCards) {
          tx.insert(cards).values(item.card).run();
          tx.insert(cardSchedules).values(item.schedule).run();
        }
      });
    }

    return {
      dryRun,
      sourcePath: options.sourcePath,
      decksCreated,
      cardsImported,
      cardsSkipped,
    };
  } finally {
    sourceDb.close();
  }
}

function runCli() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const sourceArg = args.find((a) => !a.startsWith('--'));

  if (!sourceArg) {
    console.error(
      '用法: pnpm import:memory-tool <source-sqlite-path> [--dry-run]',
    );
    process.exit(1);
  }

  const config = loadConfig();
  const handle = createDatabase(config.databasePath);
  try {
    runMigrations(handle.db);
    const summary = importMemoryToolDatabase({
      sourcePath: path.resolve(sourceArg),
      targetDb: handle.db,
      dryRun,
    });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    handle.close();
  }
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runCli();
}
