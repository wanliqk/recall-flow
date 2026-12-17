import { randomUUID } from 'node:crypto';
import {
  BatchCreateCardsRequestSchema,
  CardModeSchema,
  CreateCardRequestSchema,
  UpdateCardRequestSchema,
  deriveCardMastery,
  normalizeReviewContext,
  parseCardContent,
  parseClozeTemplate,
  type CardDto,
  type CardMasteryProfile,
  type CardMode,
  type ClozeContent,
  type FsrsState,
  type MasteryEvidenceLog,
  type ReviewContext,
} from '@recall-flow/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppDatabase } from '../db/index.js';
import { cardSchedules, cards, decks, reviewLogs } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { createInitialSchedule } from '../lib/fsrs.js';
import { requireAuth, requireCsrf, type AppBindings } from '../middleware/auth.js';

function parseLogContext(resultJson: string): ReviewContext | null {
  try {
    const parsed = JSON.parse(resultJson) as { context?: ReviewContext };
    return parsed.context ? normalizeReviewContext(parsed.context) : null;
  } catch {
    return null;
  }
}

export function serializeCardRow(row: {
  card: typeof cards.$inferSelect;
  schedule: typeof cardSchedules.$inferSelect;
  deckName?: string;
  mastery?: CardMasteryProfile;
}): CardDto {
  return {
    id: row.card.id,
    deckId: row.card.deckId,
    ...(row.deckName !== undefined ? { deckName: row.deckName } : {}),
    mode: row.card.mode as CardMode,
    title: row.card.title,
    prompt: row.card.prompt,
    content: JSON.parse(row.card.contentJson),
    tags: JSON.parse(row.card.tagsJson) as string[],
    suspended: row.card.suspended,
    createdAt: row.card.createdAt,
    updatedAt: row.card.updatedAt,
    schedule: {
      cardId: row.schedule.cardId,
      due: row.schedule.due,
      stability: row.schedule.stability,
      difficulty: row.schedule.difficulty,
      elapsedDays: row.schedule.elapsedDays,
      scheduledDays: row.schedule.scheduledDays,
      reps: row.schedule.reps,
      lapses: row.schedule.lapses,
      state: row.schedule.state as FsrsState,
      lastReview: row.schedule.lastReview,
      updatedAt: row.schedule.updatedAt,
    },
    ...(row.mastery !== undefined ? { mastery: row.mastery } : {}),
  };
}

function validateModeContent(mode: CardMode, rawContent: unknown) {
  const validated = parseCardContent(mode, rawContent);
  if (mode === 'cloze') {
    const cloze = validated as ClozeContent;
    const parsedCloze = parseClozeTemplate(cloze.template);
    if (parsedCloze.blanks.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', '挖空模板中至少需要包含一个 {{词条}} 标记');
    }
  }
  return validated;
}

export function createCardRoutes(db: AppDatabase) {
  const router = new Hono<AppBindings>();

  router.use('*', requireAuth, requireCsrf);

  router.get('/', (c) => {
    const deckId = c.req.query('deckId');
    const modeQuery = c.req.query('mode');
    const search = c.req.query('search')?.trim().toLowerCase();

    const conditions = [];
    if (deckId) {
      conditions.push(eq(cards.deckId, deckId));
    }
    if (modeQuery) {
      const mode = CardModeSchema.parse(modeQuery);
      conditions.push(eq(cards.mode, mode));
    }

    const rows = db
      .select({
        card: cards,
        schedule: cardSchedules,
        deckName: decks.name,
      })
      .from(cards)
      .innerJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
      .innerJoin(decks, eq(decks.id, cards.deckId))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(cards.updatedAt))
      .all();

    const filtered = search
      ? rows.filter(
          (r) =>
            r.card.title.toLowerCase().includes(search) ||
            r.card.prompt.toLowerCase().includes(search) ||
            r.card.contentJson.toLowerCase().includes(search),
        )
      : rows;

    // Batch-load review logs in a single query to derive evidence-based mastery profiles
    const cardIds = filtered.map((r) => r.card.id);
    const logsByCard = new Map<string, MasteryEvidenceLog[]>();
    if (cardIds.length > 0) {
      const logRows = db
        .select({
          cardId: reviewLogs.cardId,
          rating: reviewLogs.rating,
          elapsedDays: reviewLogs.elapsedDays,
          hintLevelUsed: reviewLogs.hintLevelUsed,
          durationMs: reviewLogs.durationMs,
          reviewedAt: reviewLogs.reviewedAt,
          resultJson: reviewLogs.resultJson,
        })
        .from(reviewLogs)
        .where(inArray(reviewLogs.cardId, cardIds))
        .all();

      for (const lr of logRows) {
        const list = logsByCard.get(lr.cardId) ?? [];
        list.push({
          rating: lr.rating,
          elapsedDays: lr.elapsedDays,
          hintLevelUsed: lr.hintLevelUsed,
          durationMs: lr.durationMs,
          reviewedAt: lr.reviewedAt,
          context: parseLogContext(lr.resultJson),
        });
        logsByCard.set(lr.cardId, list);
      }
    }

    return c.json({
      items: filtered.map((r) =>
        serializeCardRow({
          ...r,
          mastery: deriveCardMastery(
            {
              state: r.schedule.state as FsrsState,
              stability: r.schedule.stability,
              scheduledDays: r.schedule.scheduledDays,
              reps: r.schedule.reps,
              lapses: r.schedule.lapses,
            },
            logsByCard.get(r.card.id) ?? [],
          ),
        }),
      ),
    });
  });

  router.post('/', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = CreateCardRequestSchema.parse(body);

    const deck = db.select().from(decks).where(eq(decks.id, parsed.deckId)).get();
    if (!deck) {
      throw new AppError(404, 'NOT_FOUND', '指定的卡组不存在');
    }

    const content = validateModeContent(parsed.mode, parsed.content);
    const now = new Date();
    const nowMs = now.getTime();
    const cardId = randomUUID();
    const schedule = createInitialSchedule(cardId, now);

    db.transaction((tx) => {
      tx.insert(cards)
        .values({
          id: cardId,
          deckId: parsed.deckId,
          mode: parsed.mode,
          title: parsed.title,
          prompt: parsed.prompt,
          contentJson: JSON.stringify(content),
          tagsJson: JSON.stringify(parsed.tags),
          suspended: false,
          createdAt: nowMs,
          updatedAt: nowMs,
        })
        .run();

      tx.insert(cardSchedules).values(schedule).run();

      tx.update(decks).set({ updatedAt: nowMs }).where(eq(decks.id, parsed.deckId)).run();
    });

    const row = db
      .select({
        card: cards,
        schedule: cardSchedules,
        deckName: decks.name,
      })
      .from(cards)
      .innerJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
      .innerJoin(decks, eq(decks.id, cards.deckId))
      .where(eq(cards.id, cardId))
      .get()!;

    return c.json({ card: serializeCardRow(row) }, 201);
  });

  router.post('/batch', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = BatchCreateCardsRequestSchema.parse(body);

    const deck = db.select().from(decks).where(eq(decks.id, parsed.deckId)).get();
    if (!deck) {
      throw new AppError(404, 'NOT_FOUND', '指定的卡组不存在');
    }

    const validatedItems = parsed.cards.map((item) => ({
      ...item,
      content: validateModeContent(item.mode, item.content),
    }));

    const now = new Date();
    const nowMs = now.getTime();
    const createdIds: string[] = [];

    db.transaction((tx) => {
      for (const item of validatedItems) {
        const cardId = randomUUID();
        createdIds.push(cardId);
        const schedule = createInitialSchedule(cardId, now);

        tx.insert(cards)
          .values({
            id: cardId,
            deckId: parsed.deckId,
            mode: item.mode,
            title: item.title,
            prompt: item.prompt,
            contentJson: JSON.stringify(item.content),
            tagsJson: JSON.stringify(item.tags),
            suspended: false,
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run();

        tx.insert(cardSchedules).values(schedule).run();
      }

      tx.update(decks).set({ updatedAt: nowMs }).where(eq(decks.id, parsed.deckId)).run();
    });

    const createdRows = createdIds
      .map((cardId) =>
        db
          .select({
            card: cards,
            schedule: cardSchedules,
            deckName: decks.name,
          })
          .from(cards)
          .innerJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
          .innerJoin(decks, eq(decks.id, cards.deckId))
          .where(eq(cards.id, cardId))
          .get(),
      )
      .filter((r): r is NonNullable<typeof r> => Boolean(r));

    return c.json({ items: createdRows.map(serializeCardRow) }, 201);
  });

  router.get('/:id', (c) => {
    const id = c.req.param('id');
    const row = db
      .select({
        card: cards,
        schedule: cardSchedules,
        deckName: decks.name,
      })
      .from(cards)
      .innerJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
      .innerJoin(decks, eq(decks.id, cards.deckId))
      .where(eq(cards.id, id))
      .get();

    if (!row) {
      throw new AppError(404, 'NOT_FOUND', '条目不存在');
    }

    return c.json({ card: serializeCardRow(row) });
  });

  router.patch('/:id', async (c) => {
    const id = c.req.param('id');
    const existing = db.select().from(cards).where(eq(cards.id, id)).get();
    if (!existing) {
      throw new AppError(404, 'NOT_FOUND', '条目不存在');
    }

    const body = await c.req.json().catch(() => null);
    const parsed = UpdateCardRequestSchema.parse(body);

    if (parsed.deckId !== undefined) {
      const targetDeck = db.select({ id: decks.id }).from(decks).where(eq(decks.id, parsed.deckId)).get();
      if (!targetDeck) {
        throw new AppError(404, 'NOT_FOUND', '目标卡组不存在');
      }
    }

    const validatedContent =
      parsed.content !== undefined
        ? validateModeContent(existing.mode as CardMode, parsed.content)
        : undefined;

    const nowMs = Date.now();
    db.update(cards)
      .set({
        ...(parsed.deckId !== undefined ? { deckId: parsed.deckId } : {}),
        ...(parsed.title !== undefined ? { title: parsed.title } : {}),
        ...(parsed.prompt !== undefined ? { prompt: parsed.prompt } : {}),
        ...(validatedContent !== undefined
          ? { contentJson: JSON.stringify(validatedContent) }
          : {}),
        ...(parsed.tags !== undefined ? { tagsJson: JSON.stringify(parsed.tags) } : {}),
        ...(parsed.suspended !== undefined ? { suspended: parsed.suspended } : {}),
        updatedAt: nowMs,
      })
      .where(eq(cards.id, id))
      .run();

    const updated = db
      .select({
        card: cards,
        schedule: cardSchedules,
        deckName: decks.name,
      })
      .from(cards)
      .innerJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
      .innerJoin(decks, eq(decks.id, cards.deckId))
      .where(eq(cards.id, id))
      .get()!;

    return c.json({ card: serializeCardRow(updated) });
  });

  router.delete('/:id', (c) => {
    const id = c.req.param('id');
    const existing = db.select({ id: cards.id }).from(cards).where(eq(cards.id, id)).get();
    if (!existing) {
      throw new AppError(404, 'NOT_FOUND', '条目不存在');
    }

    db.delete(cards).where(eq(cards.id, id)).run();
    return c.json({ ok: true as const });
  });

  return router;
}
