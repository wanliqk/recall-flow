import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, runMigrations, type DatabaseHandle } from '../db/index.js';
import { cardSchedules, cards, decks, reviewLogs } from '../db/schema.js';
import { createInitialSchedule, scheduleCardReview } from '../lib/fsrs.js';

describe('FSRS scheduling and schema integrity', () => {
  let dbHandle: DatabaseHandle;

  beforeEach(() => {
    dbHandle = createDatabase(':memory:');
    runMigrations(dbHandle.db);
  });

  afterEach(() => {
    dbHandle.close();
  });

  it('creates initial FSRS schedule and advances due date on review', () => {
    const now = new Date('2026-01-01T08:00:00.000Z');
    const initial = createInitialSchedule('card-1', now);
    expect(initial.state).toBe(0);
    expect(initial.reps).toBe(0);

    const next = scheduleCardReview(initial, 3, now);
    expect(next.reps).toBe(1);
    expect(next.due).toBeGreaterThan(now.getTime());
    expect(next.lastReview).toBe(now.getTime());
  });

  it('persists deck, card, schedule, and review log in one transaction with cascade delete', () => {
    const now = new Date('2026-01-01T08:00:00.000Z');
    const nowMs = now.getTime();

    dbHandle.db.transaction((tx) => {
      tx.insert(decks)
        .values({
          id: 'deck-1',
          name: '测试卡组',
          description: 'M1 验证',
          createdAt: nowMs,
          updatedAt: nowMs,
        })
        .run();

      tx.insert(cards)
        .values({
          id: 'card-1',
          deckId: 'deck-1',
          mode: 'flashcard',
          title: 'HTTP 状态码',
          prompt: '409 表示什么？',
          contentJson: JSON.stringify({ back: 'Conflict' }),
          createdAt: nowMs,
          updatedAt: nowMs,
        })
        .run();

      const schedule = createInitialSchedule('card-1', now);
      tx.insert(cardSchedules).values(schedule).run();

      const reviewed = scheduleCardReview(schedule, 3, now);
      tx.update(cardSchedules)
        .set(reviewed)
        .where(eq(cardSchedules.cardId, 'card-1'))
        .run();

      tx.insert(reviewLogs)
        .values({
          id: 'log-1',
          cardId: 'card-1',
          mode: 'flashcard',
          rating: 3,
          stateBefore: schedule.state,
          stateAfter: reviewed.state,
          scheduledDays: reviewed.scheduledDays,
          elapsedDays: reviewed.elapsedDays,
          reviewedAt: nowMs,
        })
        .run();
    });

    expect(dbHandle.db.select().from(cardSchedules).all()).toHaveLength(1);
    expect(dbHandle.db.select().from(reviewLogs).all()).toHaveLength(1);

    // Deleting the deck cascades to cards, schedules, and review logs
    dbHandle.db.delete(decks).where(eq(decks.id, 'deck-1')).run();
    expect(dbHandle.db.select().from(cards).all()).toHaveLength(0);
    expect(dbHandle.db.select().from(cardSchedules).all()).toHaveLength(0);
    expect(dbHandle.db.select().from(reviewLogs).all()).toHaveLength(0);
  });
});
