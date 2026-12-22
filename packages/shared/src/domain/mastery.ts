import type { CardMode, FsrsRating } from '../schemas/card.js';
import type {
  CardDiagnosticIssue,
  CardMasteryProfile,
  CardScheduleDto,
  RetentionCurvePoint,
  ReviewContext,
  ReviewInterferenceLevel,
  ReviewQueueSource,
} from '../schemas/review.js';

export interface MasteryEvidenceLog {
  rating: number;
  elapsedDays: number;
  hintLevelUsed: number;
  durationMs: number | null;
  reviewedAt: number;
  context?: ReviewContext | null;
}

export function inferInterferenceLevel(
  queueSource: ReviewQueueSource = 'mixed',
): ReviewInterferenceLevel {
  if (queueSource === 'mixed') return 'high';
  if (queueSource === 'deck') return 'medium';
  return 'low';
}

export function normalizeReviewContext(context?: ReviewContext | null): ReviewContext {
  const queueSource: ReviewQueueSource = context?.queueSource ?? 'mixed';
  return {
    queueSource,
    interferenceLevel: context?.interferenceLevel ?? inferInterferenceLevel(queueSource),
    ...(context?.usedTimedPressure !== undefined
      ? { usedTimedPressure: context.usedTimedPressure }
      : {}),
    ...(context?.peekCount !== undefined ? { peekCount: context.peekCount } : {}),
    ...(context?.warmedUpWithChunks !== undefined
      ? { warmedUpWithChunks: context.warmedUpWithChunks }
      : {}),
    ...(context?.clearedWorkingMemory !== undefined
      ? { clearedWorkingMemory: context.clearedWorkingMemory }
      : {}),
    ...(context?.inputMethod !== undefined ? { inputMethod: context.inputMethod } : {}),
  };
}

/**
 * Reorders a mixed review queue to avoid consecutive cards from the same deck
 * while keeping short-term Learning/Relearning cards (state 1 or 3) prioritized first
 * and preserving due-time order within each priority tier.
 */
export function interleaveQueueByDeck<
  T extends { deckId: string; schedule: { state: number; due: number } },
>(items: T[]): T[] {
  if (items.length <= 2) return [...items];

  const interleaveTier = (tier: T[], initialLastDeckId: string | null): T[] => {
    const remaining = [...tier];
    const result: T[] = [];
    let lastDeckId = initialLastDeckId;

    while (remaining.length > 0) {
      let pickIdx = remaining.findIndex((item) => item.deckId !== lastDeckId);
      if (pickIdx === -1) {
        pickIdx = 0;
      }
      const [picked] = remaining.splice(pickIdx, 1);
      result.push(picked!);
      lastDeckId = picked!.deckId;
    }
    return result;
  };

  const shortTerm = items.filter((i) => i.schedule.state === 1 || i.schedule.state === 3);
  const regular = items.filter((i) => i.schedule.state !== 1 && i.schedule.state !== 3);

  const orderedShortTerm = interleaveTier(shortTerm, null);
  const lastDeckAfterShort =
    orderedShortTerm.length > 0 ? orderedShortTerm[orderedShortTerm.length - 1]!.deckId : null;
  const orderedRegular = interleaveTier(regular, lastDeckAfterShort);

  return [...orderedShortTerm, ...orderedRegular];
}

/**
 * Derives a human-readable, evidence-based mastery profile from conditional recall logs
 * (time interval, interference context, hint level, and FSRS durability).
 */
export function deriveCardMastery(
  schedule: Pick<CardScheduleDto, 'state' | 'stability' | 'scheduledDays' | 'reps' | 'lapses'>,
  logs: MasteryEvidenceLog[],
): CardMasteryProfile {
  if (logs.length === 0) {
    return {
      tier: 'untested',
      label: '未验证',
      evidenceSummary: '尚未完成首次正式回忆验证',
      provenZeroHint: false,
      provenHighInterference: false,
      maxProvenElapsedDays: 0,
      lastDurationMs: null,
      recentAttemptCount: 0,
    };
  }

  const ordered = [...logs].sort((a, b) => b.reviewedAt - a.reviewedAt);
  const latest = ordered[0]!;
  const passedLogs = ordered.filter((l) => l.rating >= 2);
  const zeroHintPassed = passedLogs.filter(
    (l) => l.hintLevelUsed === 0 && (l.context?.peekCount ?? 0) === 0,
  );
  const highInterferenceZeroHint = zeroHintPassed.filter((l) => {
    const ctx = l.context ? normalizeReviewContext(l.context) : null;
    return ctx?.interferenceLevel === 'high';
  });

  const provenZeroHint = zeroHintPassed.length > 0;
  const provenHighInterference = highInterferenceZeroHint.length > 0;
  const maxProvenElapsedDays = zeroHintPassed.reduce(
    (max, l) => Math.max(max, Math.max(0, l.elapsedDays)),
    0,
  );

  // If latest attempt failed or card is currently relearning, highlight that it needs re-verification
  if (latest.rating === 1 || schedule.state === 3) {
    return {
      tier: 'prompt_assisted',
      label: '待巩固',
      evidenceSummary: '最近一次正式回忆出现遗漏，需在无提示条件下重新验证',
      provenZeroHint,
      provenHighInterference,
      maxProvenElapsedDays,
      lastDurationMs: latest.durationMs,
      recentAttemptCount: ordered.length,
    };
  }

  // Highest tier: proven zero-hint recall under cross-deck high interference + multi-day retention (or high FSRS stability)
  const hasDurableLongTerm =
    (provenHighInterference && (maxProvenElapsedDays >= 1 || schedule.stability >= 7)) ||
    (provenZeroHint && schedule.state === 2 && schedule.stability >= 14);

  if (hasDurableLongTerm) {
    const condParts = [
      provenHighInterference ? '跨卡组混刷' : '独立复习',
      '零提示',
      maxProvenElapsedDays >= 1
        ? `最长跨 ${maxProvenElapsedDays} 天通过`
        : `记忆稳定性 ${schedule.stability.toFixed(1)} 天`,
    ];
    return {
      tier: 'high_interference',
      label: '抗干扰稳固',
      evidenceSummary: `已验证：${condParts.join(' · ')}`,
      provenZeroHint,
      provenHighInterference,
      maxProvenElapsedDays,
      lastDurationMs: latest.durationMs,
      recentAttemptCount: ordered.length,
    };
  }

  // Middle tier: proven zero-hint recall, but either short-term or low/medium interference so far
  if (provenZeroHint) {
    const ctxNote = provenHighInterference
      ? '已在跨卡组混刷下零提示通过，待拉长间隔验证长期保持'
      : '已在低/中干扰场景下零提示通过，待跨卡组混刷与更长间隔验证';
    return {
      tier: 'low_interference',
      label: '可脱稿回忆',
      evidenceSummary: ctxNote,
      provenZeroHint,
      provenHighInterference,
      maxProvenElapsedDays,
      lastDurationMs: latest.durationMs,
      recentAttemptCount: ordered.length,
    };
  }

  // Assisted tier: only passed with hints or peeking so far
  return {
    tier: 'prompt_assisted',
    label: '依赖提示',
    evidenceSummary: '目前仅在借助提示或偷看原文条件下通过，建议尝试零提示脱稿验证',
    provenZeroHint: false,
    provenHighInterference: false,
    maxProvenElapsedDays: 0,
    lastDurationMs: latest.durationMs,
    recentAttemptCount: ordered.length,
  };
}

export interface MultiDimRatingInput {
  mode: CardMode;
  rawRating: FsrsRating;
  passed: boolean;
  perfectAccuracy: boolean;
  isSelfRated?: boolean;
  hintLevelUsed: number;
  durationMs?: number;
  targetDurationSec?: number;
  itemCount?: number;
  context?: ReviewContext | null;
}

export interface MultiDimRatingOutput {
  rating: FsrsRating;
  reason: string;
}

export function formatDurationLabel(sec: number): string {
  const s = Math.max(1, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m} 分 ${rem} 秒` : `${m} 分钟`;
}

function estimateFluentSec(input: MultiDimRatingInput): {
  fluentMaxSec: number;
  slowMinSec: number | null;
} {
  if (input.mode === 'speech') {
    const target = Math.max(15, input.targetDurationSec ?? 60);
    if (input.context?.inputMethod === 'typing') {
      // Target duration is for spoken delivery; do not demote pure keyboard typing to Hard
      return {
        fluentMaxSec: Math.round(target * 2.5),
        slowMinSec: null,
      };
    }
    if (input.context?.inputMethod === 'mixed') {
      return {
        fluentMaxSec: Math.round(target * 1.5),
        slowMinSec: Math.max(45, Math.round(target * 2.5)),
      };
    }
    return {
      fluentMaxSec: Math.round(target * 1.15),
      slowMinSec: Math.max(30, Math.round(target * 1.5)),
    };
  }
  if (input.mode === 'exact') {
    const base = Math.max(25, (input.itemCount ?? 3) * 10);
    return { fluentMaxSec: base, slowMinSec: base * 3 };
  }
  if (input.mode === 'cloze') {
    const base = Math.max(20, (input.itemCount ?? 3) * 8);
    return { fluentMaxSec: base, slowMinSec: base * 3 };
  }
  // semantic_qa
  return { fluentMaxSec: 60, slowMinSec: 180 };
}

/**
 * Transparent multi-dimensional auto-scoring engine combining:
 * 1) Content accuracy / anchor coverage
 * 2) Independence (hints & peeking caps)
 * 3) Retrieval fluency (duration vs target/baseline)
 * 4) Interference & pressure (cross-deck mixed / cleared working memory / timed)
 */
export function computeMultiDimAutoRating(input: MultiDimRatingInput): MultiDimRatingOutput {
  const ctx = input.context ? normalizeReviewContext(input.context) : null;
  const peekCount = ctx?.peekCount ?? 0;

  if (!input.passed || input.rawRating === 1) {
    return {
      rating: 1,
      reason: '核心要点未达标，标记为重来 (Again)',
    };
  }

  let rating: FsrsRating = input.rawRating;
  const factors: string[] = [];

  if (input.isSelfRated) {
    factors.push('自评通过');
    if (input.hintLevelUsed >= 2 && rating > 2) {
      rating = 2;
      factors.push(`使用 ${input.hintLevelUsed} 级提示封顶 Hard`);
    } else if (input.hintLevelUsed === 1 && rating > 3) {
      rating = 3;
      factors.push('使用 1 级提示封顶 Good');
    }
    if (peekCount > 0 && rating > 2) {
      rating = 2;
      factors.push(`偷看原文 ${peekCount} 次封顶 Hard`);
    }
    return { rating, reason: factors.join(' · ') };
  }

  // 1. Accuracy base
  factors.push(
    input.perfectAccuracy
      ? '内容 100% 达标'
      : input.rawRating >= 3
        ? '核心要点高覆盖达标（基础档 Good）'
        : '部分达标（基础档 Hard）',
  );

  // 2. Independence (hints & peeking)
  let penalized = false;
  if (input.hintLevelUsed >= 2) {
    const lowered = rating > 2;
    rating = Math.min(rating, 2) as FsrsRating;
    factors.push(
      lowered
        ? `使用 ${input.hintLevelUsed} 级提示/完整骨架（封顶 Hard）`
        : `使用 ${input.hintLevelUsed} 级提示/完整骨架`,
    );
    penalized = true;
  } else if (input.hintLevelUsed === 1) {
    rating = Math.min(rating, 3) as FsrsRating;
    factors.push('使用 1 级提示');
    penalized = true;
  }

  if (peekCount > 0) {
    const lowered = rating > 2;
    rating = Math.min(rating, 2) as FsrsRating;
    factors.push(
      lowered ? `偷看原文 ${peekCount} 次（封顶 Hard）` : `偷看原文 ${peekCount} 次`,
    );
    penalized = true;
  }

  // 3. Fluency / duration check
  const durationSec =
    input.durationMs !== undefined && input.durationMs > 0
      ? Math.max(1, Math.round(input.durationMs / 1000))
      : null;
  const durationLabel = durationSec !== null ? formatDurationLabel(durationSec) : null;
  const { fluentMaxSec, slowMinSec } = estimateFluentSec(input);
  let isFluent = false;

  if (durationSec !== null && durationLabel !== null) {
    if (slowMinSec !== null && durationSec > slowMinSec) {
      const lowered = rating > 2;
      rating = Math.min(rating, 2) as FsrsRating;
      const slowDetail =
        input.mode === 'speech'
          ? ctx?.inputMethod === 'mixed'
            ? `用时 ${durationLabel} 偏慢`
            : `用时 ${durationLabel} 超目标 1.5 倍`
          : `用时 ${durationLabel} 提取偏慢`;
      factors.push(lowered ? `${slowDetail}（降档 Hard）` : slowDetail);
      penalized = true;
    } else if (durationSec <= fluentMaxSec) {
      isFluent = true;
    }
  }

  // 4. Promotion to Easy (4): 100% accurate + independent + fluent + unassisted under high challenge
  const challengeTags: string[] = [];
  if (ctx?.interferenceLevel === 'high') challengeTags.push('跨卡组高干扰');
  if (ctx?.clearedWorkingMemory) challengeTags.push('清缓存延迟');
  if (ctx?.usedTimedPressure) challengeTags.push('限时压力');

  if (
    rating === 3 &&
    input.perfectAccuracy &&
    !penalized &&
    !ctx?.warmedUpWithChunks &&
    isFluent &&
    challengeTags.length > 0
  ) {
    rating = 4;
    factors.push('零提示', ...challengeTags, `流畅完成（${durationLabel}）`, '自动晋升 Easy');
  } else if (!penalized) {
    factors.push('零提示');
    if (ctx?.warmedUpWithChunks) {
      factors.push('经分段热身');
    }
    if (durationLabel !== null) {
      if (input.mode === 'speech' && ctx?.inputMethod === 'typing') {
        factors.push(`键盘输入用时 ${durationLabel}（不按口语时长降档）`);
      } else {
        factors.push(`用时 ${durationLabel}`);
      }
    }
  }

  return {
    rating,
    reason: factors.join(' · '),
  };
}

// FSRS-4.5 power forgetting curve: R(t, S) = (1 + (19/81) * t / S) ^ (-0.5)
// Guarantees R(S, S) = 0.90 (90% recall probability at t = stability days)
const FSRS_DECAY = -0.5;
const FSRS_FACTOR = 19 / 81;

export function predictFsrsRetrievability(stabilityDays: number, elapsedDays: number): number {
  const t = Math.max(0, elapsedDays);
  if (t === 0) return 1;
  const effectiveS = Math.max(0.05, stabilityDays);
  const r = Math.pow(1 + (FSRS_FACTOR * t) / effectiveS, FSRS_DECAY);
  return Math.min(1, Math.max(0, Number(r.toFixed(4))));
}

export const DEFAULT_RETENTION_OFFSETS = [0, 1, 2, 3, 5, 7, 14] as const;

export function buildRetentionCurve(
  stabilityDays: number,
  elapsedDaysSinceLastReview: number,
  dayOffsets: readonly number[] = DEFAULT_RETENTION_OFFSETS,
): RetentionCurvePoint[] {
  const baseElapsed = Math.max(0, elapsedDaysSinceLastReview);
  return dayOffsets.map((dayOffset) => ({
    dayOffset,
    retrievability: predictFsrsRetrievability(stabilityDays, baseElapsed + dayOffset),
  }));
}

export interface CardDiagnosisInput {
  schedule: Pick<CardScheduleDto, 'due' | 'state' | 'stability' | 'reps' | 'lapses' | 'lastReview'>;
  mastery: CardMasteryProfile;
  logs: MasteryEvidenceLog[];
  retrievabilityNow: number | null;
  retrievabilityIn3Days: number | null;
  nowMs?: number;
}

export function diagnoseCardMemory(input: CardDiagnosisInput): {
  recentHardOrAgainStreak: number;
  issues: CardDiagnosticIssue[];
} {
  const ordered = [...input.logs].sort((a, b) => b.reviewedAt - a.reviewedAt);
  let streak = 0;
  for (const log of ordered) {
    if (log.rating <= 2) {
      streak += 1;
    } else {
      break;
    }
  }

  const issues: CardDiagnosticIssue[] = [];
  const { schedule, mastery, retrievabilityIn3Days } = input;

  // 1. Stubborn card: consecutive Again/Hard reviews or repeated lapses while stuck in learning/relearning
  if (streak >= 2 || (schedule.lapses >= 2 && (schedule.state === 1 || schedule.state === 3))) {
    issues.push({
      category: 'stubborn',
      severity: 'high',
      title: streak >= 2 ? `连续 ${streak} 次卡壳（Hard / Again）` : `已遗忘 ${schedule.lapses} 次`,
      detail:
        schedule.state === 1 || schedule.state === 3
          ? '仍在短时巩固阶梯未能毕业，建议拆小分段或定向强化薄弱锚点'
          : '近期回忆阻力较高，建议做一次零提示定向补强',
      actionLabel: '定向补强',
      actionType: 'review_card',
    });
  }

  // 2. Prompt-dependent or recently lapsed
  if (mastery.tier === 'prompt_assisted' && issues.length === 0) {
    issues.push({
      category: 'prompt_dependent',
      severity: 'medium',
      title: mastery.label === '待巩固' ? '最近一次回忆出现遗漏' : '尚依赖提示或偷看原文',
      detail: mastery.evidenceSummary,
      actionLabel: '脱稿验证',
      actionType: 'review_card',
    });
  }

  // 3. Context-bound: passed zero-hint in low/medium interference, never tested under cross-deck mixed queue
  if (mastery.tier === 'low_interference' && schedule.reps >= 2 && !mastery.provenHighInterference) {
    issues.push({
      category: 'context_bound',
      severity: 'info',
      title: '尚未经过跨卡组高干扰验证',
      detail: '单条或单卡组内已能脱稿，建议在跨卡组混刷中检验真实迁移能力',
      actionLabel: '去跨卡组混刷',
      actionType: 'mixed_queue',
    });
  }

  // 4. Short-horizon decay risk (for graduated/reviewed cards dropping below 85% within 3 days)
  if (
    schedule.reps > 0 &&
    retrievabilityIn3Days !== null &&
    retrievabilityIn3Days < 0.85 &&
    issues.every((i) => i.category !== 'stubborn')
  ) {
    const pct = Math.round(retrievabilityIn3Days * 100);
    issues.push({
      category: 'decay_risk',
      severity: retrievabilityIn3Days < 0.7 ? 'high' : 'medium',
      title: `3 天内预测保持率将降至 ${pct}%`,
      detail: `当前记忆稳定性 ${schedule.stability.toFixed(1)} 天，跌破 85% 安全线前建议巩固一次`,
      actionLabel: '提前巩固',
      actionType: 'review_card',
    });
  }

  return { recentHardOrAgainStreak: streak, issues };
}
