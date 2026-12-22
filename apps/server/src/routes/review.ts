import { randomUUID } from 'node:crypto';
import {
  CardModeSchema,
  DEFAULT_RETENTION_OFFSETS,
  SubmitReviewRequestSchema,
  buildRetentionCurve,
  computeMultiDimAutoRating,
  deriveCardMastery,
  diagnoseCardMemory,
  interleaveQueueByDeck,
  judgeClozeAnswer,
  judgeExactAnswer,
  judgeSpeechAnswer,
  normalizeExactText,
  normalizeReviewContext,
  parseCardContent,
  predictFsrsRetrievability,
  type CardDiagnosticItem,
  type CardMode,
  type ClozeContent,
  type ExactContent,
  type FsrsRating,
  type FsrsState,
  type MasteryEvidenceLog,
  type MasteryTier,
  type ReviewContext,
  type ReviewStatsResponse,
  type SemanticJudgeResult,
  type SemanticQaContent,
  type SpeechContent,
  type SpeechJudgeResult,
  type SpeechWeaknessResponse,
  type SubmitReviewResponse,
} from '@recall-flow/shared';
import { and, asc, desc, eq, gt, gte, inArray, lte, or, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AiGateway } from '../ai/gateway.js';
import type { AppDatabase } from '../db/index.js';
import { cardSchedules, cards, decks, reviewLogs } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { scheduleCardReview, type CardScheduleRecord } from '../lib/fsrs.js';
import { requireAuth, requireCsrf, type AppBindings } from '../middleware/auth.js';
import { serializeCardRow } from './cards.js';

export function applyHintRatingCap(rating: FsrsRating, hintLevelUsed: number): FsrsRating {
  if (rating === 1) return 1;
  if (hintLevelUsed >= 2) {
    return Math.min(rating, 2) as FsrsRating;
  }
  if (hintLevelUsed === 1) {
    return Math.min(rating, 3) as FsrsRating;
  }
  return rating;
}

function extractLogMetaFromResultJson(resultJson: string): {
  context: ReviewContext | null;
  ratingReason: string | null;
  scheduledSec: number | null;
} {
  try {
    const parsed = JSON.parse(resultJson) as {
      context?: ReviewContext;
      ratingReason?: string;
      scheduledSec?: number;
    };
    return {
      context: parsed.context ? normalizeReviewContext(parsed.context) : null,
      ratingReason: typeof parsed.ratingReason === 'string' ? parsed.ratingReason : null,
      scheduledSec: typeof parsed.scheduledSec === 'number' ? parsed.scheduledSec : null,
    };
  } catch {
    return { context: null, ratingReason: null, scheduledSec: null };
  }
}

export function createReviewRoutes(db: AppDatabase, aiGateway: AiGateway) {
  const router = new Hono<AppBindings>();

  router.use('*', requireAuth, requireCsrf);

  router.get('/queue', (c) => {
    const cardId = c.req.query('cardId');
    const deckId = c.req.query('deckId');
    const modeQuery = c.req.query('mode');
    const includeAll = c.req.query('includeAll') === 'true';
    const learnAheadRaw = Number.parseInt(c.req.query('learnAheadSec') ?? '0', 10);
    const learnAheadSec = Number.isNaN(learnAheadRaw)
      ? 0
      : Math.min(Math.max(learnAheadRaw, 0), 3600);
    const limitRaw = Number.parseInt(c.req.query('limit') ?? '50', 10);
    const limit = Number.isNaN(limitRaw) ? 50 : Math.min(Math.max(limitRaw, 1), 200);
    const nowMs = Date.now();

    if (cardId) {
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
        .get();

      if (!row) {
        throw new AppError(404, 'NOT_FOUND', '复习条目不存在');
      }

      const isUpcomingShortTerm =
        row.schedule.due > nowMs && (row.schedule.state === 1 || row.schedule.state === 3);

      return c.json({
        items: [serializeCardRow(row)],
        totalDue: row.schedule.due <= nowMs ? 1 : 0,
        nextShortTermDueAt: isUpcomingShortTerm ? row.schedule.due : null,
        upcomingShortTermCount: isUpcomingShortTerm ? 1 : 0,
      });
    }

    const baseConditions = [eq(cards.suspended, false), eq(decks.archived, false)];
    if (deckId) {
      baseConditions.push(eq(cards.deckId, deckId));
    }
    if (modeQuery) {
      const mode = CardModeSchema.parse(modeQuery);
      baseConditions.push(eq(cards.mode, mode));
    }

    const conditions = [...baseConditions];
    if (!includeAll) {
      if (learnAheadSec > 0) {
        const aheadDeadline = nowMs + learnAheadSec * 1000;
        conditions.push(
          or(
            lte(cardSchedules.due, nowMs),
            and(inArray(cardSchedules.state, [1, 3]), lte(cardSchedules.due, aheadDeadline)),
          )!,
        );
      } else {
        conditions.push(lte(cardSchedules.due, nowMs));
      }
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

    // Find upcoming short-term Learning/Relearning cards (within next 30 minutes)
    const shortTermWindowEnd = nowMs + 30 * 60 * 1000;
    const upcomingRow = db
      .select({
        count: sql<number>`count(*)`,
        minDue: sql<number | null>`min(${cardSchedules.due})`,
      })
      .from(cards)
      .innerJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
      .innerJoin(decks, eq(decks.id, cards.deckId))
      .where(
        and(
          ...baseConditions,
          inArray(cardSchedules.state, [1, 3]),
          gt(cardSchedules.due, nowMs),
          lte(cardSchedules.due, shortTermWindowEnd),
        ),
      )
      .get();

    const serialized = rows.map(serializeCardRow);
    const items = !deckId && !includeAll ? interleaveQueueByDeck(serialized) : serialized;

    return c.json({
      items,
      totalDue: Number(totalDueRow?.count ?? 0),
      nextShortTermDueAt: upcomingRow?.minDue ? Number(upcomingRow.minDue) : null,
      upcomingShortTermCount: Number(upcomingRow?.count ?? 0),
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

    let passed = false;
    let perfectAccuracy = false;
    let isSelfRated = false;
    let rawRating: FsrsRating = 1;
    let judgeResult: unknown = null;
    let itemCount: number | undefined;
    let targetDurationSec: number | undefined;

    if (parsed.mode === 'exact') {
      const content = parseCardContent('exact', JSON.parse(row.card.contentJson)) as ExactContent;
      const input = parsed.userItems ?? parsed.userText ?? '';
      const result = judgeExactAnswer(content.items, input, content.ordered);
      passed = result.passed;
      perfectAccuracy = result.passed;
      itemCount = content.items.length;
      isSelfRated = Boolean(parsed.ratingOverride);
      rawRating = passed ? (parsed.ratingOverride ?? 3) : 1;
      judgeResult = result;
    } else if (parsed.mode === 'cloze') {
      const content = parseCardContent('cloze', JSON.parse(row.card.contentJson)) as ClozeContent;
      const result = judgeClozeAnswer(content.template, {
        userAnswers: parsed.userAnswers,
        fullTextInput: parsed.fullTextInput,
      });
      passed = result.passed;
      perfectAccuracy = result.passed;
      itemCount = result.totalCount;
      isSelfRated = Boolean(parsed.ratingOverride);
      rawRating = passed ? (parsed.ratingOverride ?? 3) : 1;
      judgeResult = result;
    } else if (parsed.mode === 'flashcard') {
      rawRating = parsed.rating;
      passed = rawRating >= 2;
      perfectAccuracy = rawRating >= 3;
      isSelfRated = true;
      judgeResult = { selfRating: rawRating };
    } else if (parsed.mode === 'semantic_qa') {
      const content = parseCardContent(
        'semantic_qa',
        JSON.parse(row.card.contentJson),
      ) as SemanticQaContent;

      let semanticResult: SemanticJudgeResult;
      const refNorm = content.referenceAnswer
        ? normalizeExactText(content.referenceAnswer)
        : '';
      const userNorm = normalizeExactText(parsed.userAnswer);

      // Exact hit short-circuit without calling AI
      if (refNorm.length > 0 && userNorm === refNorm) {
        semanticResult = {
          verdict: 'correct',
          shortCircuited: true,
          feedback: '精确命中参考答案（本地规则短路通过）。',
          matchedKeyPoints: content.keyPoints ?? [],
          missedKeyPoints: [],
        };
      } else {
        semanticResult = await aiGateway.judgeSemanticAnswer(
          {
            id: row.card.id,
            mode: 'semantic_qa',
            title: row.card.title,
            prompt: row.card.prompt,
            content,
          },
          parsed.userAnswer,
        );
      }

      // Critical rule: unverifiable / AI failure / timeout MUST NOT record a mistake or advance schedule
      if (semanticResult.verdict === 'unverifiable') {
        const unrecordedResponse: SubmitReviewResponse = {
          recorded: false,
          retryable: true,
          cardId: row.card.id,
          mode: 'semantic_qa',
          passed: false,
          rating: null,
          judgeResult: semanticResult,
          schedule: {
            cardId: currentSchedule.cardId,
            due: currentSchedule.due,
            stability: currentSchedule.stability,
            difficulty: currentSchedule.difficulty,
            elapsedDays: currentSchedule.elapsedDays,
            scheduledDays: currentSchedule.scheduledDays,
            reps: currentSchedule.reps,
            lapses: currentSchedule.lapses,
            state: currentSchedule.state,
            lastReview: currentSchedule.lastReview,
            updatedAt: currentSchedule.updatedAt,
          },
        };
        return c.json(unrecordedResponse);
      }

      judgeResult = semanticResult;
      if (semanticResult.verdict === 'correct') {
        passed = true;
        perfectAccuracy = true;
        isSelfRated = Boolean(parsed.ratingOverride);
        rawRating = parsed.ratingOverride ?? 3;
      } else if (semanticResult.verdict === 'partial') {
        passed = true;
        perfectAccuracy = false;
        rawRating = 2;
      } else {
        passed = false;
        perfectAccuracy = false;
        rawRating = 1;
      }
    } else if (parsed.mode === 'speech') {
      const content = parseCardContent('speech', JSON.parse(row.card.contentJson)) as SpeechContent;
      const result = judgeSpeechAnswer(content.paragraphs, content.keywords, parsed.userSpeech);
      passed = result.passed;
      perfectAccuracy = result.coverage >= 0.999;
      // For long speeches (> 15 anchors), >= 95% anchor coverage earns Good (while Easy still requires 100%)
      const goodAccuracy =
        perfectAccuracy ||
        (result.usedKeywordMode && result.totalCount > 15 && result.coverage >= 0.95);
      targetDurationSec = content.targetDurationSec ?? 60;
      itemCount = content.paragraphs.length;
      if (goodAccuracy) {
        isSelfRated = Boolean(parsed.ratingOverride);
        rawRating = parsed.ratingOverride ?? 3;
      } else if (result.passed) {
        rawRating = 2;
      } else {
        rawRating = 1;
      }
      judgeResult = result;
    } else {
      // feynman mode final submission
      rawRating = parsed.rating;
      passed = rawRating >= 2;
      perfectAccuracy = rawRating >= 3;
      isSelfRated = true;
      judgeResult = {
        summary: parsed.summary,
        turnCount: parsed.turns.filter((t) => t.role === 'user').length,
      };
    }

    const normalizedContext = parsed.context ? normalizeReviewContext(parsed.context) : undefined;
    const { rating, reason: ratingReason } = computeMultiDimAutoRating({
      mode: parsed.mode,
      rawRating,
      passed,
      perfectAccuracy,
      isSelfRated,
      hintLevelUsed: parsed.hintLevelUsed,
      durationMs: parsed.durationMs,
      targetDurationSec,
      itemCount,
      context: normalizedContext,
    });

    if (parsed.practiceOnly) {
      const practiceResponse: SubmitReviewResponse = {
        recorded: false,
        cardId: row.card.id,
        mode: parsed.mode,
        passed,
        rating,
        ratingReason,
        judgeResult,
        schedule: {
          cardId: currentSchedule.cardId,
          due: currentSchedule.due,
          stability: currentSchedule.stability,
          difficulty: currentSchedule.difficulty,
          elapsedDays: currentSchedule.elapsedDays,
          scheduledDays: currentSchedule.scheduledDays,
          reps: currentSchedule.reps,
          lapses: currentSchedule.lapses,
          state: currentSchedule.state,
          lastReview: currentSchedule.lastReview,
          updatedAt: currentSchedule.updatedAt,
        },
      };
      return c.json(practiceResponse);
    }

    const now = new Date();
    const nowMs = now.getTime();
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

      const scheduledSec = Math.max(1, Math.round((nextSchedule.due - nowMs) / 1000));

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
          resultJson: JSON.stringify({
            passed,
            judgeResult,
            ratingReason,
            scheduledSec,
            ...(normalizedContext ? { context: normalizedContext } : {}),
          }),
          reviewedAt: nowMs,
        })
        .run();
    });

    const response: SubmitReviewResponse = {
      recorded: true,
      reviewLogId,
      cardId: row.card.id,
      mode: parsed.mode,
      passed,
      rating,
      ratingReason,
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
        hintLevelUsed: reviewLogs.hintLevelUsed,
        durationMs: reviewLogs.durationMs,
        resultJson: reviewLogs.resultJson,
        reviewedAt: reviewLogs.reviewedAt,
      })
      .from(reviewLogs)
      .innerJoin(cards, eq(cards.id, reviewLogs.cardId))
      .innerJoin(decks, eq(decks.id, cards.deckId))
      .orderBy(desc(reviewLogs.reviewedAt))
      .limit(20)
      .all();

    // Build actionable memory diagnostics across active cards
    const activeCardRows = db
      .select({
        cardId: cards.id,
        deckId: decks.id,
        deckName: decks.name,
        cardTitle: cards.title,
        cardPrompt: cards.prompt,
        mode: cards.mode,
        due: cardSchedules.due,
        state: cardSchedules.state,
        stability: cardSchedules.stability,
        scheduledDays: cardSchedules.scheduledDays,
        reps: cardSchedules.reps,
        lapses: cardSchedules.lapses,
        lastReview: cardSchedules.lastReview,
      })
      .from(cards)
      .innerJoin(cardSchedules, eq(cardSchedules.cardId, cards.id))
      .innerJoin(decks, eq(decks.id, cards.deckId))
      .where(and(eq(cards.suspended, false), eq(decks.archived, false)))
      .all();

    const activeCardIds = activeCardRows.map((r) => r.cardId);
    const logsByCard = new Map<string, MasteryEvidenceLog[]>();

    if (activeCardIds.length > 0) {
      const allCardLogs = db
        .select({
          cardId: reviewLogs.cardId,
          rating: reviewLogs.rating,
          elapsedDays: reviewLogs.elapsedDays,
          hintLevelUsed: reviewLogs.hintLevelUsed,
          durationMs: reviewLogs.durationMs,
          resultJson: reviewLogs.resultJson,
          reviewedAt: reviewLogs.reviewedAt,
        })
        .from(reviewLogs)
        .where(inArray(reviewLogs.cardId, activeCardIds))
        .orderBy(desc(reviewLogs.reviewedAt))
        .all();

      for (const l of allCardLogs) {
        const list = logsByCard.get(l.cardId) ?? [];
        if (list.length < 20) {
          const meta = extractLogMetaFromResultJson(l.resultJson);
          list.push({
            rating: l.rating,
            elapsedDays: l.elapsedDays,
            hintLevelUsed: l.hintLevelUsed,
            durationMs: l.durationMs,
            reviewedAt: l.reviewedAt,
            context: meta.context,
          });
          logsByCard.set(l.cardId, list);
        }
      }
    }

    const tierCounts: Record<MasteryTier, number> = {
      untested: 0,
      prompt_assisted: 0,
      low_interference: 0,
      high_interference: 0,
    };

    const diagnosticCards: CardDiagnosticItem[] = [];
    const reviewedCurves: Array<Array<{ dayOffset: number; retrievability: number }>> = [];

    for (const r of activeCardRows) {
      const cardLogs = logsByCard.get(r.cardId) ?? [];
      const scheduleSnapshot = {
        due: r.due,
        state: r.state as FsrsState,
        stability: r.stability,
        scheduledDays: r.scheduledDays,
        reps: r.reps,
        lapses: r.lapses,
        lastReview: r.lastReview,
      };
      const mastery = deriveCardMastery(scheduleSnapshot, cardLogs);
      tierCounts[mastery.tier] += 1;

      const hasBeenReviewed = r.reps > 0 && r.lastReview !== null;
      const elapsedSinceLastReviewDays = hasBeenReviewed
        ? Math.max(0, (nowMs - r.lastReview!) / (24 * 60 * 60 * 1000))
        : 0;

      const retrievabilityNow = hasBeenReviewed
        ? predictFsrsRetrievability(r.stability, elapsedSinceLastReviewDays)
        : null;
      const retrievabilityIn3Days = hasBeenReviewed
        ? predictFsrsRetrievability(r.stability, elapsedSinceLastReviewDays + 3)
        : null;
      const retrievabilityIn7Days = hasBeenReviewed
        ? predictFsrsRetrievability(r.stability, elapsedSinceLastReviewDays + 7)
        : null;
      const retentionCurve = hasBeenReviewed
        ? buildRetentionCurve(r.stability, elapsedSinceLastReviewDays)
        : [];

      if (hasBeenReviewed && retentionCurve.length > 0) {
        reviewedCurves.push(retentionCurve);
      }

      const { recentHardOrAgainStreak, issues } = diagnoseCardMemory({
        schedule: scheduleSnapshot,
        mastery,
        logs: cardLogs,
        retrievabilityNow,
        retrievabilityIn3Days,
        nowMs,
      });

      diagnosticCards.push({
        cardId: r.cardId,
        deckId: r.deckId,
        deckName: r.deckName,
        cardTitle: r.cardTitle,
        cardPrompt: r.cardPrompt,
        mode: r.mode as CardMode,
        mastery,
        schedule: {
          due: r.due,
          state: r.state as FsrsState,
          stability: r.stability,
          reps: r.reps,
          lapses: r.lapses,
          lastReview: r.lastReview,
        },
        retrievabilityNow,
        retrievabilityIn3Days,
        retrievabilityIn7Days,
        retentionCurve,
        recentHardOrAgainStreak,
        issues,
      });
    }

    const severityRank = (item: CardDiagnosticItem) => {
      if (item.issues.some((i) => i.severity === 'high')) return 0;
      if (item.issues.some((i) => i.severity === 'medium')) return 1;
      if (item.issues.some((i) => i.severity === 'info')) return 2;
      return 3;
    };

    diagnosticCards.sort((a, b) => {
      const diff = severityRank(a) - severityRank(b);
      if (diff !== 0) return diff;
      return (a.retrievabilityIn3Days ?? 1) - (b.retrievabilityIn3Days ?? 1);
    });

    const overallCurve =
      reviewedCurves.length > 0
        ? DEFAULT_RETENTION_OFFSETS.map((dayOffset, idx) => {
            const sum = reviewedCurves.reduce((acc, curve) => acc + (curve[idx]?.retrievability ?? 0), 0);
            return {
              dayOffset,
              retrievability: Number((sum / reviewedCurves.length).toFixed(4)),
            };
          })
        : [];

    const stats: ReviewStatsResponse = {
      dueCount: Number(dueRow?.count ?? 0),
      reviewedTodayCount: Number(reviewedTodayRow?.count ?? 0),
      totalCardsCount: Number(totalCardsRow?.count ?? 0),
      totalDecksCount: Number(totalDecksRow?.count ?? 0),
      recentLogs: recentRows.map(({ resultJson, ...rest }) => {
        const meta = extractLogMetaFromResultJson(resultJson);
        return {
          ...rest,
          context: meta.context,
          ratingReason: meta.ratingReason,
          scheduledSec: meta.scheduledSec,
        };
      }),
      diagnostics: {
        tierCounts,
        cards: diagnosticCards,
        overallCurve,
        reviewedCardCount: reviewedCurves.length,
      },
    };

    return c.json(stats);
  });

  router.get('/cards/:id/speech-weakness', (c) => {
    const cardId = c.req.param('id');
    const card = db.select().from(cards).where(eq(cards.id, cardId)).get();
    if (!card || card.mode !== 'speech') {
      const empty: SpeechWeaknessResponse = {
        cardId,
        hasHistory: false,
        reviewedAt: null,
        paragraphs: [],
      };
      return c.json(empty);
    }

    const content = parseCardContent('speech', JSON.parse(card.contentJson)) as SpeechContent;
    const latestLog = db
      .select()
      .from(reviewLogs)
      .where(and(eq(reviewLogs.cardId, cardId), eq(reviewLogs.mode, 'speech')))
      .orderBy(desc(reviewLogs.reviewedAt))
      .limit(1)
      .get();

    if (!latestLog) {
      const empty: SpeechWeaknessResponse = {
        cardId,
        hasHistory: false,
        reviewedAt: null,
        paragraphs: [],
      };
      return c.json(empty);
    }

    try {
      const parsedLog = JSON.parse(latestLog.resultJson) as {
        passed?: boolean;
        judgeResult?: SpeechJudgeResult;
      };
      const paraResults = parsedLog.judgeResult?.paragraphResults ?? [];
      if (paraResults.length !== content.paragraphs.length) {
        const empty: SpeechWeaknessResponse = {
          cardId,
          hasHistory: false,
          reviewedAt: null,
          paragraphs: [],
        };
        return c.json(empty);
      }

      const response: SpeechWeaknessResponse = {
        cardId,
        hasHistory: true,
        reviewedAt: latestLog.reviewedAt,
        paragraphs: paraResults.map((pr) => ({
          index: pr.index,
          passed: pr.passed,
          coverage: pr.coverage,
          missedKeywords: pr.missedKeywords ?? [],
        })),
      };
      return c.json(response);
    } catch {
      const empty: SpeechWeaknessResponse = {
        cardId,
        hasHistory: false,
        reviewedAt: null,
        paragraphs: [],
      };
      return c.json(empty);
    }
  });

  return router;
}
