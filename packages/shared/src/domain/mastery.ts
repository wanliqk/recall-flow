import type {
  CardMasteryProfile,
  CardScheduleDto,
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
  };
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
