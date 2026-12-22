import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, runMigrations, type DatabaseHandle } from '../db/index.js';
import { cardSchedules, cards, decks, reviewLogs } from '../db/schema.js';
import {
  AGAIN_RETRY_SEC,
  createInitialSchedule,
  LEARNING_STEPS_SEC,
  OVERNIGHT_MIN_DELAY_SEC,
  RELEARNING_STEPS_SEC,
  SAME_DAY_DELAY_GRADUATE_SEC,
  scheduleCardReview,
} from '../lib/fsrs.js';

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

  it('progresses through second-level -> minute-level -> FSRS day-level steps and relearning ladder', () => {
    const t0 = new Date('2026-01-01T08:00:00.000Z');
    const initial = createInitialSchedule('card-ladder', t0);

    // 1. New + Good -> 30s (Step 0)
    const s1 = scheduleCardReview(initial, 3, t0);
    expect(s1.state).toBe(1);
    expect(s1.learningSteps).toBe(0);
    expect(s1.scheduledDays).toBe(0);
    expect(s1.due - t0.getTime()).toBe(LEARNING_STEPS_SEC[0] * 1000);

    // 2. Learning Step 0 + Again -> resets to 15s
    const t1 = new Date(s1.due);
    const sAgain = scheduleCardReview(s1, 1, t1);
    expect(sAgain.state).toBe(1);
    expect(sAgain.learningSteps).toBe(0);
    expect(sAgain.due - t1.getTime()).toBe(AGAIN_RETRY_SEC * 1000);

    // 3. Learning Step 0 + Good -> 120s (Step 1)
    const t2 = new Date(sAgain.due);
    const s2 = scheduleCardReview(sAgain, 3, t2);
    expect(s2.state).toBe(1);
    expect(s2.learningSteps).toBe(1);
    expect(s2.due - t2.getTime()).toBe(LEARNING_STEPS_SEC[1] * 1000);

    // 4. Learning Step 1 + Good -> 600s (Step 2)
    const t3 = new Date(s2.due);
    const s3 = scheduleCardReview(s2, 3, t3);
    expect(s3.state).toBe(1);
    expect(s3.learningSteps).toBe(2);
    expect(s3.due - t3.getTime()).toBe(LEARNING_STEPS_SEC[2] * 1000);

    // 5. Learning Step 2 + Good -> graduates to FSRS Review (days >= 1)
    const t4 = new Date(s3.due);
    const sGrad = scheduleCardReview(s3, 3, t4);
    expect(sGrad.state).toBe(2);
    expect(sGrad.learningSteps).toBe(0);
    expect(sGrad.scheduledDays).toBeGreaterThanOrEqual(1);

    // 6. Review + Again -> Relearning Step 0 (20s) -> Good -> Step 1 (120s) -> Good -> back to Review
    const t5 = new Date(sGrad.due);
    const r0 = scheduleCardReview(sGrad, 1, t5);
    expect(r0.state).toBe(3);
    expect(r0.learningSteps).toBe(0);
    expect(r0.due - t5.getTime()).toBe(RELEARNING_STEPS_SEC[0] * 1000);

    const t6 = new Date(r0.due);
    const r1 = scheduleCardReview(r0, 3, t6);
    expect(r1.state).toBe(3);
    expect(r1.learningSteps).toBe(1);
    expect(r1.due - t6.getTime()).toBe(RELEARNING_STEPS_SEC[1] * 1000);

    const t7 = new Date(r1.due);
    const rGrad = scheduleCardReview(r1, 3, t7);
    expect(rGrad.state).toBe(2);
    expect(rGrad.learningSteps).toBe(0);
    expect(rGrad.scheduledDays).toBeGreaterThanOrEqual(1);
  });

  it('distinguishes short (<4h), same-day long delay (>=4h -> cap 1d), and overnight post-sleep graduation', () => {
    // 09:00 local time
    const tMorning = new Date(2026, 0, 1, 9, 0, 0);
    const initial = createInitialSchedule('card-sleep-tiers', tMorning);
    const s1 = scheduleCardReview(initial, 3, tMorning); // Learning Step 0 (30s)
    expect(s1.state).toBe(1);

    // 1. Short delay (1.5h < 4h): stays in short-term ladder (advances Step 0 -> Step 1 = 2m)
    const tShort = new Date(tMorning.getTime() + 90 * 60 * 1000);
    const sShort = scheduleCardReview(s1, 3, tShort);
    expect(sShort.state).toBe(1);
    expect(sShort.learningSteps).toBe(1);
    expect(sShort.scheduledDays).toBe(0);

    // 2. Same-day long delay (e.g. 09:00 -> 20:00, >= 4h, same day): graduates but capped at 1 day for overnight verification
    const tEvening = new Date(tMorning.getTime() + (SAME_DAY_DELAY_GRADUATE_SEC + 7 * 3600) * 1000);
    const sSameDay = scheduleCardReview(s1, 3, tEvening);
    expect(sSameDay.state).toBe(2);
    expect(sSameDay.scheduledDays).toBe(1);
    expect(sSameDay.learningSteps).toBe(0);

    // 3. True overnight (e.g. 22:00 -> next day 09:00, crossed calendar day & >= 6h): full FSRS graduation
    const tBedtime = new Date(2026, 0, 1, 22, 0, 0);
    const sBed = scheduleCardReview(createInitialSchedule('card-overnight', tBedtime), 3, tBedtime);
    const tNextMorning = new Date(tBedtime.getTime() + (OVERNIGHT_MIN_DELAY_SEC + 5 * 3600) * 1000);
    const sOvernight = scheduleCardReview(sBed, 3, tNextMorning);
    expect(sOvernight.state).toBe(2);
    expect(sOvernight.scheduledDays).toBeGreaterThanOrEqual(1);
    expect(sOvernight.learningSteps).toBe(0);

    // 4. Late-night midnight crossing with tiny gap (23:55 -> 00:05, 10m < 6h): NOT overnight, stays in ladder
    const tLate = new Date(2026, 0, 1, 23, 55, 0);
    const sLate = scheduleCardReview(createInitialSchedule('card-midnight', tLate), 3, tLate);
    const tJustAfterMidnight = new Date(tLate.getTime() + 10 * 60 * 1000);
    const sMidnight = scheduleCardReview(sLate, 3, tJustAfterMidnight);
    expect(sMidnight.state).toBe(1);
    expect(sMidnight.learningSteps).toBe(1);

    // 5. Hard after overnight still stays in Learning without premature graduation
    const sHard = scheduleCardReview(sBed, 2, tNextMorning);
    expect(sHard.state).toBe(1);
    expect(sHard.scheduledDays).toBe(0);
  });
});
