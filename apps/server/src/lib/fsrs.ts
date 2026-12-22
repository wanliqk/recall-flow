import type { FsrsRating, FsrsState } from '@recall-flow/shared';
import {
  createEmptyCard,
  fsrs,
  Rating,
  type Card as FsrsCard,
  type Grade,
  type State,
} from 'ts-fsrs';

const scheduler = fsrs();

/**
 * Second-granularity short-term retention ladder (seconds -> minutes -> FSRS long-term days):
 * - New/Learning Good progression: 30s -> 2m (120s) -> 10m (600s) -> graduate to FSRS Review (days)
 * - Again (lapse / miss): 15s immediate retry
 * - Review Again (relearning): 20s -> 2m (120s) -> graduate back to FSRS Review (days)
 */
export const LEARNING_STEPS_SEC = [30, 120, 600] as const;
export const RELEARNING_STEPS_SEC = [20, 120] as const;
export const AGAIN_RETRY_SEC = 15;
// Same-day wakeful delay (>= 4h): exits short-term ladder but caps first Review interval at 1 day
// so the card is verified after a night of sleep consolidation.
export const SAME_DAY_DELAY_GRADUATE_SEC = 4 * 3600;
// True overnight post-sleep delay (crossed calendar day + >= 6h): graduates directly with full FSRS interval.
export const OVERNIGHT_MIN_DELAY_SEC = 6 * 3600;

function crossedCalendarDay(fromMs: number, toMs: number): boolean {
  const from = new Date(fromMs);
  const to = new Date(toMs);
  return (
    to.getFullYear() > from.getFullYear() ||
    (to.getFullYear() === from.getFullYear() && to.getMonth() > from.getMonth()) ||
    (to.getFullYear() === from.getFullYear() &&
      to.getMonth() === from.getMonth() &&
      to.getDate() > from.getDate())
  );
}

export interface CardScheduleRecord {
  cardId: string;
  due: number;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  state: FsrsState;
  lastReview: number | null;
  updatedAt: number;
}

const RATING_MAP: Record<FsrsRating, Grade> = {
  1: Rating.Again,
  2: Rating.Hard,
  3: Rating.Good,
  4: Rating.Easy,
};

export function createInitialSchedule(cardId: string, now: Date = new Date()): CardScheduleRecord {
  const empty = createEmptyCard(now);
  const nowMs = now.getTime();

  return {
    cardId,
    due: empty.due.getTime(),
    stability: empty.stability,
    difficulty: empty.difficulty,
    elapsedDays: empty.elapsed_days,
    scheduledDays: empty.scheduled_days,
    learningSteps: 0,
    reps: empty.reps,
    lapses: empty.lapses,
    state: empty.state as FsrsState,
    lastReview: empty.last_review ? empty.last_review.getTime() : null,
    updatedAt: nowMs,
  };
}

export function scheduleCardReview(
  current: CardScheduleRecord,
  rating: FsrsRating,
  now: Date = new Date(),
): CardScheduleRecord {
  const nowMs = now.getTime();
  const fsrsCard: FsrsCard = {
    due: new Date(current.due),
    stability: current.stability,
    difficulty: current.difficulty,
    elapsed_days: current.elapsedDays,
    scheduled_days: current.scheduledDays,
    reps: current.reps,
    lapses: current.lapses,
    state: current.state as State,
    last_review: current.lastReview ? new Date(current.lastReview) : undefined,
  };

  const result = scheduler.next(fsrsCard, now, RATING_MAP[rating]);
  const nextCard = result.card;

  const base = {
    cardId: current.cardId,
    stability: nextCard.stability,
    difficulty: nextCard.difficulty,
    elapsedDays: nextCard.elapsed_days,
    reps: nextCard.reps,
    lapses: nextCard.lapses,
    lastReview: nextCard.last_review ? nextCard.last_review.getTime() : nowMs,
    updatedAt: nowMs,
  };

  const graduateToReview = (options?: { maxDays?: number }): CardScheduleRecord => {
    const rawDays = Math.max(1, nextCard.scheduled_days);
    const days = options?.maxDays !== undefined ? Math.min(rawDays, options.maxDays) : rawDays;
    const targetDue = nowMs + days * 24 * 60 * 60 * 1000;
    return {
      ...base,
      due: options?.maxDays !== undefined ? targetDue : Math.max(nextCard.due.getTime(), targetDue),
      scheduledDays: days,
      learningSteps: 0,
      state: 2,
    };
  };

  const elapsedSinceLastMs = current.lastReview !== null ? Math.max(0, nowMs - current.lastReview) : 0;
  const passedOvernight =
    current.lastReview !== null &&
    crossedCalendarDay(current.lastReview, nowMs) &&
    elapsedSinceLastMs >= OVERNIGHT_MIN_DELAY_SEC * 1000;
  const passedSameDayLongDelay =
    !passedOvernight && elapsedSinceLastMs >= SAME_DAY_DELAY_GRADUATE_SEC * 1000;

  // 1. New (0) or Learning (1): second -> minute step ladder before graduating to FSRS Review (2)
  if (current.state === 0 || current.state === 1) {
    if (rating === 4) {
      return graduateToReview();
    }

    if (rating === 1) {
      return {
        ...base,
        due: nowMs + AGAIN_RETRY_SEC * 1000,
        scheduledDays: 0,
        learningSteps: 0,
        state: 1,
      };
    }

    const clampedStep = Math.min(
      Math.max(0, current.learningSteps),
      LEARNING_STEPS_SEC.length - 1,
    );

    if (rating === 2) {
      const stepIdx = current.state === 0 ? 0 : clampedStep;
      return {
        ...base,
        due: nowMs + LEARNING_STEPS_SEC[stepIdx]! * 1000,
        scheduledDays: 0,
        learningSteps: stepIdx,
        state: 1,
      };
    }

    // Good (3)
    if (current.state === 0) {
      return {
        ...base,
        due: nowMs + LEARNING_STEPS_SEC[0] * 1000,
        scheduledDays: 0,
        learningSteps: 0,
        state: 1,
      };
    }

    if (passedOvernight) {
      return graduateToReview();
    }
    if (passedSameDayLongDelay) {
      return graduateToReview({ maxDays: 1 });
    }

    const nextStep = clampedStep + 1;
    if (nextStep < LEARNING_STEPS_SEC.length) {
      return {
        ...base,
        due: nowMs + LEARNING_STEPS_SEC[nextStep]! * 1000,
        scheduledDays: 0,
        learningSteps: nextStep,
        state: 1,
      };
    }

    return graduateToReview();
  }

  // 2. Review (2): long-term FSRS scheduling, or enter second-level Relearning (3) on Again
  if (current.state === 2) {
    if (rating === 1) {
      return {
        ...base,
        due: nowMs + RELEARNING_STEPS_SEC[0] * 1000,
        scheduledDays: 0,
        learningSteps: 0,
        state: 3,
      };
    }

    return {
      ...base,
      due: nextCard.due.getTime(),
      scheduledDays: nextCard.scheduled_days,
      learningSteps: 0,
      state: nextCard.state as FsrsState,
    };
  }

  // 3. Relearning (3): 20s -> 2m step ladder before returning to FSRS Review (2)
  if (rating === 4) {
    return graduateToReview();
  }

  if (rating === 1) {
    return {
      ...base,
      due: nowMs + AGAIN_RETRY_SEC * 1000,
      scheduledDays: 0,
      learningSteps: 0,
      state: 3,
    };
  }

  const clampedRelearnStep = Math.min(
    Math.max(0, current.learningSteps),
    RELEARNING_STEPS_SEC.length - 1,
  );

  if (rating === 2) {
    return {
      ...base,
      due: nowMs + RELEARNING_STEPS_SEC[clampedRelearnStep]! * 1000,
      scheduledDays: 0,
      learningSteps: clampedRelearnStep,
      state: 3,
    };
  }

  if (passedOvernight) {
    return graduateToReview();
  }
  if (passedSameDayLongDelay) {
    return graduateToReview({ maxDays: 1 });
  }

  const nextRelearnStep = clampedRelearnStep + 1;
  if (nextRelearnStep < RELEARNING_STEPS_SEC.length) {
    return {
      ...base,
      due: nowMs + RELEARNING_STEPS_SEC[nextRelearnStep]! * 1000,
      scheduledDays: 0,
      learningSteps: nextRelearnStep,
      state: 3,
    };
  }

  return graduateToReview();
}
