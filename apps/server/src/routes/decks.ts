import { randomUUID } from 'node:crypto';
import {
  CreateDeckRequestSchema,
  UpdateDeckRequestSchema,
  type DeckSummary,
} from '@recall-flow/shared';
import { and, desc, eq, lte, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppDatabase } from '../db/index.js';
import { cardSchedules, cards, decks } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { requireAuth, requireCsrf, type AppBindings } from '../middleware/auth.js';

function getDeckSummary(db: AppDatabase, deckId: string, nowMs: number): DeckSummary | null {
  const deck = db.select().from(decks).where(eq(decks.id, deckId)).get();
  if (!deck) return null;

  const counts = db
    .select({
      cardCount: sql<number>`count(${cards.id})`,
      dueCount: sql<number>`coalesce(sum(case when ${cards.suspended} = 0 and ${cardSchedules.due} <= ${nowMs} then 1 else 0 end), 0)`,
    })
    .from(cards)
    .leftJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
    .where(eq(cards.deckId, deckId))
    .get();

  return {
    id: deck.id,
    name: deck.name,
    description: deck.description,
    archived: deck.archived,
    cardCount: Number(counts?.cardCount ?? 0),
    dueCount: Number(counts?.dueCount ?? 0),
    createdAt: deck.createdAt,
    updatedAt: deck.updatedAt,
  };
}

export function createDeckRoutes(db: AppDatabase) {
  const router = new Hono<AppBindings>();

  router.use('*', requireAuth, requireCsrf);

  router.get('/', (c) => {
    const includeArchived = c.req.query('includeArchived') === 'true';
    const nowMs = Date.now();

    const rows = includeArchived
      ? db.select().from(decks).orderBy(desc(decks.updatedAt)).all()
      : db
          .select()
          .from(decks)
          .where(eq(decks.archived, false))
          .orderBy(desc(decks.updatedAt))
          .all();

    const summaries: DeckSummary[] = rows.map((deck) => {
      const counts = db
        .select({
          cardCount: sql<number>`count(${cards.id})`,
          dueCount: sql<number>`coalesce(sum(case when ${cards.suspended} = 0 and ${cardSchedules.due} <= ${nowMs} then 1 else 0 end), 0)`,
        })
        .from(cards)
        .leftJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
        .where(eq(cards.deckId, deck.id))
        .get();

      return {
        id: deck.id,
        name: deck.name,
        description: deck.description,
        archived: deck.archived,
        cardCount: Number(counts?.cardCount ?? 0),
        dueCount: Number(counts?.dueCount ?? 0),
        createdAt: deck.createdAt,
        updatedAt: deck.updatedAt,
      };
    });

    return c.json({ items: summaries });
  });

  router.post('/', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = CreateDeckRequestSchema.parse(body);

    const nowMs = Date.now();
    const id = randomUUID();

    db.insert(decks)
      .values({
        id,
        name: parsed.name,
        description: parsed.description,
        archived: false,
        createdAt: nowMs,
        updatedAt: nowMs,
      })
      .run();

    const created = getDeckSummary(db, id, nowMs)!;
    return c.json({ deck: created }, 201);
  });

  router.get('/:id', (c) => {
    const id = c.req.param('id');
    const summary = getDeckSummary(db, id, Date.now());
    if (!summary) {
      throw new AppError(404, 'NOT_FOUND', '卡组不存在');
    }
    return c.json({ deck: summary });
  });

  router.patch('/:id', async (c) => {
    const id = c.req.param('id');
    const existing = db.select().from(decks).where(eq(decks.id, id)).get();
    if (!existing) {
      throw new AppError(404, 'NOT_FOUND', '卡组不存在');
    }

    const body = await c.req.json().catch(() => null);
    const parsed = UpdateDeckRequestSchema.parse(body);
    const nowMs = Date.now();

    db.update(decks)
      .set({
        ...(parsed.name !== undefined ? { name: parsed.name } : {}),
        ...(parsed.description !== undefined ? { description: parsed.description } : {}),
        ...(parsed.archived !== undefined ? { archived: parsed.archived } : {}),
        updatedAt: nowMs,
      })
      .where(and(eq(decks.id, id)))
      .run();

    const updated = getDeckSummary(db, id, nowMs)!;
    return c.json({ deck: updated });
  });

  router.delete('/:id', (c) => {
    const id = c.req.param('id');
    const existing = db.select({ id: decks.id }).from(decks).where(eq(decks.id, id)).get();
    if (!existing) {
      throw new AppError(404, 'NOT_FOUND', '卡组不存在');
    }

    // Due count check not needed; cascade deletes cards, schedules, review_logs
    db.delete(decks).where(eq(decks.id, id)).run();
    return c.json({ ok: true as const });
  });

  // Unused import guard: lte kept clean below if removed
  void lte;

  return router;
}
