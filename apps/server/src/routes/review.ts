import { randomUUID } from 'node:crypto';
import {
  CardModeSchema,
  SubmitReviewRequestSchema,
  judgeClozeAnswer,
  judgeExactAnswer,
  parseCardContent,
  type ClozeContent,
  type ExactContent,
  type FsrsRating,
  type FsrsState,
  type ReviewStatsResponse,
  type SubmitReviewResponse,
} from '@recall-flow/shared';
import { and, asc, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppDatabase } from '../db/index.js';
import { cardSchedules, cards, decks, reviewLogs } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { scheduleCardReview, type CardScheduleRecord } from '../lib/fsrs.js';
import { requireAuth, requireCsrf, type AppBindings } from '../middleware/auth.js';
import { serializeCardRow } from './cards.js';

export function createReviewRoutes(db: AppDatabase) {
  const router = new Hono<AppBindings>();

  router.use('*', requireAuth, requireCsrf);

  router.get('/queue', (c) => {
    const deckId = c.req.query('deckId');
    const modeQuery = c.req.query('mode');
    const includeAll = c.req.query('includeAll') === 'true';
    const limitRaw = Number.parseInt(c.req.query('limit') ?? '50', 10);
    const limit = Number.isNaN(limitRaw) ? 50 : Math.min(Math.max(limitRaw, 1), 200);
    const nowMs = Date.now();

    const conditions = [eq(cards.suspended, false), eq(decks.archived, false)];
    if (!includeAll) {
      conditions.push(lte(cardSchedules.due, nowMs));
    }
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
      .where(and(...conditions))
      .orderBy(asc(cardSchedules.due), asc(cards.createdAt))
      .limit(limit)
      .all();

    const totalDueRow = db
      .select({ count: sql<number>`count(*)` })
      .from(cards)
      .innerJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
      .innerJoin(decks, eq(decks.id, cards.deckId))
      .where(and(...conditions))
      .get();

    return c.json({
      items: rows.map(serializeCardRow),
      totalDue: Number(totalDueRow?.count ?? 0),
    });
  });

  router.post('/submit', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = SubmitReviewRequestSchema.parse(body);

    const row = db
      .select({
        card: cards,
        schedule: cardSchedules,
      })
      .from(cards)
      .innerJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
      .where(eq(cards.id, parsed.cardId))
      .get();

    if (!row) {
      throw new AppError(404, 'NOT_FOUND', '复习条目不存在');
    }

    if (row.card.mode !== parsed.mode) {
      throw new AppError(400, 'VALIDATION_ERROR', '提交的记忆模式与条目不匹配');
    }

    let passed = false;
    let rating: FsrsRating = 1;
    let judgeResult: unknown = null;

    if (parsed.mode === 'exact') {
      const content = parseCardContent('exact', JSON.parse(row.card.contentJson)) as ExactContent;
      const input = parsed.userItems ?? parsed.userText ?? '';
      const result = judgeExactAnswer(content.items, input, content.ordered);
      passed = result.passed;
      rating = passed ? (parsed.ratingOverride ?? 3) : 1;
      judgeResult = result;
    } else if (parsed.mode === 'cloze') {
      const content = parseCardContent('cloze', JSON.parse(row.card.contentJson)) as ClozeContent;
      const result = judgeClozeAnswer(content.template, {
        userAnswers: parsed.userAnswers,
        fullTextInput: parsed.fullTextInput,
      });
      passed = result.passed;
      rating = passed ? (parsed.ratingOverride ?? 3) : 1;
      judgeResult = result;
    } else {
      rating = parsed.rating;
      passed = rating >= 2;
      judgeResult = { selfRating: rating };
    }

    const now = new Date();
    const nowMs = now.getTime();
    const currentSchedule: CardScheduleRecord = {
      cardId: row.schedule.cardId,
      due: row.schedule.due,
      stability: row.schedule.stability,
      difficulty: row.schedule.difficulty,
      elapsedDays: row.schedule.elapsedDays,
      scheduledDays: row.schedule.scheduledDays,
      learningSteps: row.schedule.learningSteps,
      reps: row.schedule.reps,
      lapses: row.schedule.lapses,
      state: row.schedule.state as FsrsState,
      lastReview: row.schedule.lastReview,
      updatedAt: row.schedule.updatedAt,
    };

    const nextSchedule = scheduleCardReview(currentSchedule, rating, now);
    const reviewLogId = randomUUID();

    // Update schedule and record review log atomically in one SQLite transaction
    db.transaction((tx) => {
      tx.update(cardSchedules)
        .set({
          due: nextSchedule.due,
          stability: nextSchedule.stability,
          difficulty: nextSchedule.difficulty,
          elapsedDays: nextSchedule.elapsedDays,
          scheduledDays: nextSchedule.scheduledDays,
          learningSteps: nextSchedule.learningSteps,
          reps: nextSchedule.reps,
          lapses: nextSchedule.lapses,
          state: nextSchedule.state,
          lastReview: nextSchedule.lastReview,
          updatedAt: nextSchedule.updatedAt,
        })
        .where(eq(cardSchedules.cardId, row.card.id))
        .run();

      tx.insert(reviewLogs)
        .values({
          id: reviewLogId,
          cardId: row.card.id,
          mode: parsed.mode,
          rating,
          stateBefore: currentSchedule.state,
          stateAfter: nextSchedule.state,
          scheduledDays: nextSchedule.scheduledDays,
          elapsedDays: nextSchedule.elapsedDays,
          hintLevelUsed: parsed.hintLevelUsed,
          durationMs: parsed.durationMs ?? null,
          resultJson: JSON.stringify({ passed, judgeResult }),
          reviewedAt: nowMs,
        })
        .run();
    });

    const response: SubmitReviewResponse = {
      reviewLogId,
      cardId: row.card.id,
      mode: parsed.mode,
      passed,
      rating,
      judgeResult,
      schedule: {
        cardId: nextSchedule.cardId,
        due: nextSchedule.due,
        stability: nextSchedule.stability,
        difficulty: nextSchedule.difficulty,
        elapsedDays: nextSchedule.elapsedDays,
        scheduledDays: nextSchedule.scheduledDays,
        reps: nextSchedule.reps,
        lapses: nextSchedule.lapses,
        state: nextSchedule.state,
        lastReview: nextSchedule.lastReview,
        updatedAt: nextSchedule.updatedAt,
      },
    };

    return c.json(response);
  });

  router.get('/stats', (c) => {
    const now = new Date();
    const nowMs = now.getTime();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

    const dueRow = db
      .select({ count: sql<number>`count(*)` })
      .from(cards)
      .innerJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
      .innerJoin(decks, eq(decks.id, cards.deckId))
      .where(
        and(
          eq(cards.suspended, false),
          eq(decks.archived, false),
          lte(cardSchedules.due, nowMs),
        ),
      )
      .get();

    const reviewedTodayRow = db
      .select({ count: sql<number>`count(*)` })
      .from(reviewLogs)
      .where(gte(reviewLogs.reviewedAt, startOfToday))
      .get();

    const totalCardsRow = db.select({ count: sql<number>`count(*)` }).from(cards).get();
    const totalDecksRow = db
      .select({ count: sql<number>`count(*)` })
      .from(decks)
      .where(eq(decks.archived, false))
      .get();

    const recentRows = db
      .select({
        id: reviewLogs.id,
        cardId: reviewLogs.cardId,
        cardTitle: cards.title,
        cardPrompt: cards.prompt,
        deckId: decks.id,
        deckName: decks.name,
        mode: reviewLogs.mode,
        rating: reviewLogs.rating,
        stateBefore: reviewLogs.stateBefore,
        stateAfter: reviewLogs.stateAfter,
        scheduledDays: reviewLogs.scheduledDays,
        reviewedAt: reviewLogs.reviewedAt,
      })
      .from(reviewLogs)
      .innerJoin(cards, eq(cards.id, reviewLogs.cardId))
      .innerJoin(decks, eq(decks.id, cards.deckId))
      .orderBy(desc(reviewLogs.reviewedAt))
      .limit(20)
      .all();

    const stats: ReviewStatsResponse = {
      dueCount: Number(dueRow?.count ?? 0),
      reviewedTodayCount: Number(reviewedTodayRow?.count ?? 0),
      totalCardsCount: Number(totalCardsRow?.count ?? 0),
      totalDecksCount: Number(totalDecksRow?.count ?? 0),
      recentLogs: recentRows,
    };

    return c.json(stats);
  });

  return router;
}
