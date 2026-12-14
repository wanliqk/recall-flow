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

  return {
    cardId: current.cardId,
    due: nextCard.due.getTime(),
    stability: nextCard.stability,
    difficulty: nextCard.difficulty,
    elapsedDays: nextCard.elapsed_days,
    scheduledDays: nextCard.scheduled_days,
    learningSteps: current.learningSteps,
    reps: nextCard.reps,
    lapses: nextCard.lapses,
    state: nextCard.state as FsrsState,
    lastReview: nextCard.last_review ? nextCard.last_review.getTime() : now.getTime(),
    updatedAt: now.getTime(),
  };
}
