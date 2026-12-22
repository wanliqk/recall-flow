<script setup lang="ts">
import {
  detectNextStuckParagraphIndex,
  extractLeadingCueChars,
  findSpeechAnchorMatch,
  judgeSpeechAnswer,
  normalizeChineseNumerals,
  normalizeExactText,
  resolveSpeechSections,
  type CardDto,
  type ReviewContext,
  type ReviewInputMethod,
  type SpeechContent,
  type SpeechJudgeResult,
  type SpeechParagraphResult,
  type SubmitReviewResponse,
} from '@recall-flow/shared';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ApiClientError } from '@/api/client';
import { fetchSpeechWeakness, RATING_LABELS, submitReview } from '@/api/decks';
import HintPanel from '@/components/review/HintPanel.vue';
import SpeechInputButton from '@/components/SpeechInputButton.vue';
import { useMobile } from '@/composables/useMobile';
import {
  blurActiveElement,
  focusFirstStudyInput,
  useStudyShortcuts,
} from '@/composables/useStudyShortcuts';

const { isTouchDevice, peekPopoverWidth } = useMobile();

const props = defineProps<{
  card: CardDto;
  practiceOnly?: boolean;
  isSingleCard?: boolean;
  reviewContext?: ReviewContext;
}>();

const emit = defineEmits<{
  (e: 'completed', res: SubmitReviewResponse): void;
  (e: 'result-shown', shown: boolean): void;
}>();

const content = computed(() => props.card.content as SpeechContent);
const paragraphs = computed(() => content.value.paragraphs ?? []);
const keywords = computed(() => content.value.keywords ?? []);
const cues = computed(() => content.value.cues ?? []);
const targetSec = computed(() => content.value.targetDurationSec ?? 60);

type SubMode = 'full' | 'chunked';
type CueMode = 'off' | 'structure';
type ChunkStage =
  | 'preview'
  | 'practice_current'
  | 'practice_cumulative'
  | 'practice_delayed_section'
  | 'practice_transition';
type ParaMastery = 'unpracticed' | 'weak' | 'mastered';

interface ParaStatusEntry {
  status: ParaMastery;
  coverage?: number;
  fromHistory?: boolean;
}

interface ModuleCompletionEntry {
  passedAt: number;
  delayedVerified: boolean;
}

const studyRoot = ref<HTMLElement | null>(null);
const subMode = ref<SubMode>('full');
const cueMode = ref<CueMode>('off');
const chunkIndex = ref(0);
const chunkStage = ref<ChunkStage>('preview');
const delayedSectionIndex = ref<number | null>(null);
const chunkSpeechText = ref('');
const chunkJudgeResult = ref<SpeechJudgeResult | null>(null);
const peekVisible = ref(false);
const peekCount = ref(0);
const warmedUpWithChunks = ref(false);
const weakFocusOnly = ref(false);
const weakDrillAllCleared = ref(false);
const paragraphStatusMap = ref<Record<number, ParaStatusEntry>>({});
const moduleCompletionMap = ref<Record<number, ModuleCompletionEntry>>({});
const historyWeakCount = ref(0);
const historyReviewedAt = ref<number | null>(null);
const historyOriginalWeakCount = ref(0);

const WARMUP_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

interface SpeechWarmupCache {
  historyReviewedAt: number | null;
  paragraphCount: number;
  paragraphStatusMap: Record<number, ParaStatusEntry>;
  moduleCompletionMap: Record<number, ModuleCompletionEntry>;
  warmedUpWithChunks: boolean;
  updatedAt: number;
}

function warmupCacheKey(cardId: string): string {
  return `rf:speech-warmup:${cardId}`;
}

function readWarmupCache(
  cardId: string,
  expectedReviewedAt: number | null,
  expectedParagraphCount: number,
): SpeechWarmupCache | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(warmupCacheKey(cardId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SpeechWarmupCache;
    if (
      parsed.historyReviewedAt !== expectedReviewedAt ||
      parsed.paragraphCount !== expectedParagraphCount ||
      Date.now() - parsed.updatedAt > WARMUP_CACHE_TTL_MS
    ) {
      window.localStorage.removeItem(warmupCacheKey(cardId));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveWarmupCache(cardId: string) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const payload: SpeechWarmupCache = {
      historyReviewedAt: historyReviewedAt.value,
      paragraphCount: paragraphs.value.length,
      paragraphStatusMap: paragraphStatusMap.value,
      moduleCompletionMap: moduleCompletionMap.value,
      warmedUpWithChunks: warmedUpWithChunks.value,
      updatedAt: Date.now(),
    };
    window.localStorage.setItem(warmupCacheKey(cardId), JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

function clearWarmupCache(cardId: string) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(warmupCacheKey(cardId));
  } catch {
    // Ignore
  }
}

const userSpeech = ref('');
const voiceCharCount = ref(0);
const fullPracticeResult = ref<SpeechJudgeResult | null>(null);
const showOnlyMissedInResult = ref(false);
const showOfficialDetails = ref(true);
const fullInputStartedAt = ref<number | null>(null);
const hintLevelUsed = ref(0);
const submitting = ref(false);
const submitError = ref('');
const result = ref<SubmitReviewResponse | null>(null);

// Non-blocking pacing stopwatch with tab-hidden, stall wakeup & inactivity auto-pause
const STALL_NUDGE_SEC = 10;
const IDLE_PAUSE_MS = 30_000;
const STALL_SOUND_STORAGE_KEY = 'rf:speech-stall-sound';
const elapsedSec = ref(0);
const timerActive = ref(false);
const autoPausedReason = ref<'hidden' | 'idle' | null>(null);
const stallSec = ref(0);
const stallNudgeDismissed = ref(false);
const stallRevealedLevel = ref<0 | 1 | 2>(0);
const stalledIndices = ref<number[]>([]);
const stallSoundEnabled = ref(readStallSoundPref());
let lastActivityAt = 0;
let lastChimedActivityAt = 0;
let stopwatchId: ReturnType<typeof setInterval> | null = null;

// Transition drill (上句尾 -> 下句头 reflex training)
const transitionQueue = ref<number[]>([]);
const transitionTotalCount = ref(0);
const transitionDoneCount = ref(0);
const transitionReflexSec = ref(0);
const lastTransitionReflexSec = ref<number | null>(null);
const postResultTransitionMode = ref(false);
let transitionTimerId: ReturnType<typeof setInterval> | null = null;

function readStallSoundPref(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return true;
    const val = window.localStorage.getItem(STALL_SOUND_STORAGE_KEY);
    return val === null ? true : val === '1';
  } catch {
    return true;
  }
}

function toggleStallSound() {
  stallSoundEnabled.value = !stallSoundEnabled.value;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STALL_SOUND_STORAGE_KEY, stallSoundEnabled.value ? '1' : '0');
    }
  } catch {
    // Ignore storage restrictions
  }
}

function playGentleWakeupChime() {
  if (!stallSoundEnabled.value) return;
  try {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(523.25, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(659.25, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.045, ctx.currentTime + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0008, ctx.currentTime + 0.26);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.28);
    osc.onended = () => {
      void ctx.close().catch(() => {});
    };
  } catch {
    // Ignore audio context restriction if browser blocks sound
  }
}

function stopTransitionTimer() {
  if (transitionTimerId !== null) {
    clearInterval(transitionTimerId);
    transitionTimerId = null;
  }
}

function startTransitionTimer() {
  stopTransitionTimer();
  transitionReflexSec.value = 0;
  transitionTimerId = setInterval(() => {
    transitionReflexSec.value += 1;
  }, 1000);
}

function resetStallNudgeState() {
  stallSec.value = 0;
  stallNudgeDismissed.value = false;
  stallRevealedLevel.value = 0;
}

function stopStopwatch(reason: 'hidden' | 'idle' | null = null) {
  if (stopwatchId !== null) {
    clearInterval(stopwatchId);
    stopwatchId = null;
  }
  timerActive.value = false;
  autoPausedReason.value = reason;
}

function toggleStopwatch() {
  if (timerActive.value) {
    stopStopwatch(null);
    return;
  }
  autoPausedReason.value = null;
  lastActivityAt = Date.now();
  stallSec.value = 0;
  timerActive.value = true;
  stopwatchId = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) {
      stopStopwatch('hidden');
      return;
    }
    if (lastActivityAt > 0) {
      const idleMs = Date.now() - lastActivityAt;
      if (
        subMode.value === 'full' &&
        cueMode.value === 'off' &&
        !result.value &&
        !fullPracticeResult.value &&
        userSpeech.value.trim().length > 0
      ) {
        const nextStallSec = Math.floor(idleMs / 1000);
        stallSec.value = nextStallSec;
        if (
          nextStallSec >= STALL_NUDGE_SEC &&
          !stallNudgeDismissed.value &&
          lastChimedActivityAt !== lastActivityAt
        ) {
          const stuck = detectNextStuckParagraphIndex(
            paragraphs.value,
            keywords.value,
            userSpeech.value,
          );
          if (stuck !== null) {
            lastChimedActivityAt = lastActivityAt;
            playGentleWakeupChime();
          }
        }
      }
      if (idleMs >= IDLE_PAUSE_MS) {
        stopStopwatch('idle');
        return;
      }
    }
    elapsedSec.value += 1;
  }, 1000);
}

function handleVisibilityChange() {
  if (typeof document !== 'undefined' && document.hidden && timerActive.value) {
    stopStopwatch('hidden');
  }
}

function resetStopwatch() {
  stopStopwatch(null);
  elapsedSec.value = 0;
  fullInputStartedAt.value = null;
  lastActivityAt = 0;
  lastChimedActivityAt = 0;
  resetStallNudgeState();
}

function restartFullSpeech() {
  resetStopwatch();
  userSpeech.value = '';
  voiceCharCount.value = 0;
  stalledIndices.value = [];
  submitError.value = '';
}

function ensureFullTimerStarted() {
  if (result.value || subMode.value !== 'full') return;
  lastActivityAt = Date.now();
  resetStallNudgeState();
  if (fullInputStartedAt.value === null) {
    fullInputStartedAt.value = lastActivityAt;
  }
  if (!timerActive.value) {
    toggleStopwatch();
  }
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

interface HighlightSegment {
  text: string;
  hit: boolean;
}

const CN_NUM_RUN_RE = /[零〇一二两三四五六七八九十][零〇一二两三四五六七八九十百千万亿]*/gu;
const SKIP_CHAR_RE = /^[\s\p{P}\p{S}]+$/u;

function buildSpeechHighlight(rawText: string, matchedKeywords: string[]): HighlightSegment[] {
  if (!rawText) return [];
  const normKeywords = matchedKeywords.map(normalizeExactText).filter(Boolean);
  if (normKeywords.length === 0) {
    return [{ text: rawText, hit: false }];
  }

  // Map each normalized character back to its [start, end) span in rawText
  let normStr = '';
  const spans: Array<[number, number]> = [];
  let i = 0;

  while (i < rawText.length) {
    CN_NUM_RUN_RE.lastIndex = i;
    const cnMatch = CN_NUM_RUN_RE.exec(rawText);
    if (cnMatch && cnMatch.index === i) {
      const token = cnMatch[0];
      const converted = normalizeChineseNumerals(token);
      for (const ch of converted) {
        normStr += ch;
        spans.push([i, i + token.length]);
      }
      i += token.length;
      continue;
    }

    const cp = rawText.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const ch = rawText.slice(i, i + step);
    if (!SKIP_CHAR_RE.test(ch)) {
      const normCh = ch.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
      for (const c of normCh) {
        normStr += c;
        spans.push([i, i + step]);
      }
    }
    i += step;
  }

  const hitMask = new Array<boolean>(rawText.length).fill(false);
  for (const kw of matchedKeywords) {
    const kwNorm = normalizeExactText(kw);
    if (!kwNorm) continue;
    let foundExact = false;
    let from = 0;
    while (from < normStr.length) {
      const idx = normStr.indexOf(kwNorm, from);
      if (idx === -1) break;
      foundExact = true;
      const rawStart = spans[idx]![0];
      const rawEnd = spans[idx + kwNorm.length - 1]![1];
      for (let p = rawStart; p < rawEnd; p++) {
        hitMask[p] = true;
      }
      from = idx + kwNorm.length;
    }
    if (!foundExact) {
      const fuzzy = findSpeechAnchorMatch(normStr, kw);
      if (fuzzy && fuzzy.end <= spans.length && fuzzy.start < fuzzy.end) {
        const rawStart = spans[fuzzy.start]![0];
        const rawEnd = spans[fuzzy.end - 1]![1];
        for (let p = rawStart; p < rawEnd; p++) {
          hitMask[p] = true;
        }
      }
    }
  }

  const segments: HighlightSegment[] = [];
  let segStart = 0;
  let segHit = hitMask[0] ?? false;
  for (let p = 1; p < rawText.length; p++) {
    if (hitMask[p] !== segHit) {
      segments.push({ text: rawText.slice(segStart, p), hit: segHit });
      segStart = p;
      segHit = hitMask[p]!;
    }
  }
  segments.push({ text: rawText.slice(segStart), hit: segHit });
  return segments;
}

function collectMatchedKeywords(res: SpeechJudgeResult): string[] {
  return res.paragraphResults.flatMap((pr) => pr.matchedKeywords);
}

function formatMatchedKwLabel(pr: SpeechParagraphResult, kw: string): string {
  const fuzzy = pr.fuzzyMatches?.find((m) => m.keyword === kw);
  if (!fuzzy) return `✓ ${kw}`;
  return fuzzy.matchType === 'homophone' ? `✓ ${kw} (同音)` : `✓ ${kw} (容错)`;
}

const hasSavedCues = computed(() => cues.value.some((row) => row.length > 0));

const resolvedSections = computed(() =>
  resolveSpeechSections(paragraphs.value.length, content.value.sections),
);
const hasMultiSections = computed(() => resolvedSections.value.length > 1);

const currentSectionIndex = computed(() => {
  const idx = resolvedSections.value.findIndex(
    (sec) => chunkIndex.value >= sec.startIndex && chunkIndex.value <= sec.endIndex,
  );
  return idx >= 0 ? idx : 0;
});

const currentSection = computed(
  () =>
    resolvedSections.value[currentSectionIndex.value] ?? {
      title: '全部段落',
      startIndex: 0,
      endIndex: Math.max(0, paragraphs.value.length - 1),
    },
);

const nextSection = computed(() => resolvedSections.value[currentSectionIndex.value + 1] ?? null);

const sectionOffset = computed(() => Math.max(0, chunkIndex.value - currentSection.value.startIndex));

const sectionLength = computed(
  () => currentSection.value.endIndex - currentSection.value.startIndex + 1,
);

const canSnowballCurrentSection = computed(() => chunkIndex.value > currentSection.value.startIndex);

function getParaStatus(idx: number): ParaStatusEntry {
  return paragraphStatusMap.value[idx] ?? { status: 'unpracticed' };
}

const weakIndices = computed(() =>
  paragraphs.value
    .map((_, idx) => idx)
    .filter((idx) => getParaStatus(idx).status === 'weak'),
);

const masteredCount = computed(
  () =>
    paragraphs.value.filter((_, idx) => getParaStatus(idx).status === 'mastered').length,
);

const sectionSummaries = computed(() =>
  resolvedSections.value.map((sec, sIdx) => {
    let mastered = 0;
    let weak = 0;
    const total = sec.endIndex - sec.startIndex + 1;
    for (let i = sec.startIndex; i <= sec.endIndex; i++) {
      const st = getParaStatus(i).status;
      if (st === 'mastered') mastered += 1;
      else if (st === 'weak') weak += 1;
    }
    const allMastered = total > 0 && mastered === total;
    const completion = moduleCompletionMap.value[sIdx];
    return {
      ...sec,
      sectionIndex: sIdx,
      total,
      mastered,
      weak,
      allMastered,
      passedAt: completion?.passedAt ?? null,
      delayedVerified: Boolean(allMastered && completion?.delayedVerified),
    };
  }),
);

const activeDelayedSection = computed(() =>
  delayedSectionIndex.value !== null
    ? (resolvedSections.value[delayedSectionIndex.value] ?? null)
    : null,
);

const delayedCheckCandidate = computed(() => {
  if (!hasMultiSections.value) return null;
  const activeSecIdx =
    chunkStage.value === 'practice_delayed_section' && delayedSectionIndex.value !== null
      ? delayedSectionIndex.value
      : currentSectionIndex.value;
  const candidates = sectionSummaries.value.filter(
    (s) => s.allMastered && !s.delayedVerified && s.sectionIndex !== activeSecIdx,
  );
  if (candidates.length === 0) return null;
  // Prefer the module mastered earliest (longest delay since initial encoding)
  candidates.sort((a, b) => (a.passedAt ?? 0) - (b.passedAt ?? 0));
  return candidates[0]!;
});

const nextUnmasteredSection = computed(() => {
  const after = sectionSummaries.value.find(
    (s) => s.sectionIndex > currentSectionIndex.value && !s.allMastered,
  );
  if (after) return after;
  return sectionSummaries.value.find((s) => !s.allMastered) ?? null;
});

function formatDelayElapsed(passedAt: number | null): string {
  if (!passedAt) return '刚完成';
  const sec = Math.max(1, Math.round((Date.now() - passedAt) / 1000));
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m} 分 ${s} 秒` : `${m} 分钟`;
}

const visibleChunkIndices = computed(() => {
  if (weakFocusOnly.value && weakIndices.value.length > 0) {
    return weakIndices.value;
  }
  const indices: number[] = [];
  for (let i = currentSection.value.startIndex; i <= currentSection.value.endIndex; i++) {
    indices.push(i);
  }
  return indices;
});

const nextWeakIndex = computed(() => {
  if (weakIndices.value.length === 0) return null;
  const after = weakIndices.value.find((i) => i > chunkIndex.value);
  if (after !== undefined) return after;
  const before = weakIndices.value.find((i) => i !== chunkIndex.value);
  return before ?? null;
});

function sectionTitleForIndex(absIdx: number): string {
  const sec = resolvedSections.value.find((s) => absIdx >= s.startIndex && absIdx <= s.endIndex);
  return sec?.title ?? '';
}

function formatParagraphLocation(absIdx: number): string {
  if (!hasMultiSections.value) return `第 ${absIdx + 1} 句`;
  const sec = resolvedSections.value.find((s) => absIdx >= s.startIndex && absIdx <= s.endIndex);
  if (!sec) return `第 ${absIdx + 1} 句`;
  const localNum = absIdx - sec.startIndex + 1;
  return `${sec.title} · 第 ${localNum} 句（全文第 ${absIdx + 1} 句）`;
}

const activeStuckIndex = computed<number | null>(() => {
  if (
    subMode.value !== 'full' ||
    cueMode.value !== 'off' ||
    result.value ||
    fullPracticeResult.value ||
    !userSpeech.value.trim() ||
    stallSec.value < STALL_NUDGE_SEC ||
    stallNudgeDismissed.value
  ) {
    return null;
  }
  return detectNextStuckParagraphIndex(paragraphs.value, keywords.value, userSpeech.value);
});

const activeStuckCues = computed<string[]>(() => {
  if (activeStuckIndex.value === null) return [];
  const saved = cues.value[activeStuckIndex.value] ?? [];
  if (saved.length > 0) return saved;
  const secTitle = hasMultiSections.value ? sectionTitleForIndex(activeStuckIndex.value) : '';
  const kwCount = (keywords.value[activeStuckIndex.value] ?? []).length;
  return [
    secTitle ? `${secTitle}板块要点` : `第 ${activeStuckIndex.value + 1} 句核心要点`,
    ...(kwCount > 0 ? [`含 ${kwCount} 个必讲锚点`] : []),
  ];
});

const activeStuckLeadingChars = computed<string>(() => {
  if (activeStuckIndex.value === null) return '';
  return extractLeadingCueChars(paragraphs.value[activeStuckIndex.value] ?? '', 2);
});

function revealStallNudge(level: 1 | 2) {
  const idx = activeStuckIndex.value;
  if (idx === null) return;
  stallRevealedLevel.value = Math.max(stallRevealedLevel.value, level) as 0 | 1 | 2;
  hintLevelUsed.value = Math.max(hintLevelUsed.value, level);
  if (!stalledIndices.value.includes(idx)) {
    stalledIndices.value = [...stalledIndices.value, idx].sort((a, b) => a - b);
  }
  focusFirstStudyInput(studyRoot.value);
}

function dismissStallNudge() {
  stallNudgeDismissed.value = true;
  focusFirstStudyInput(studyRoot.value);
}

// Transition drill targets: prioritize weak + stalled indices (>= 1), else module boundaries / all transitions
const faultTransitionTargets = computed<number[]>(() => {
  const set = new Set<number>();
  for (const idx of weakIndices.value) {
    if (idx >= 1) set.add(idx);
  }
  for (const idx of stalledIndices.value) {
    if (idx >= 1) set.add(idx);
  }
  return Array.from(set).sort((a, b) => a - b);
});

const officialTransitionTargets = computed<number[]>(() => {
  const set = new Set<number>();
  for (const m of officialResultMissed.value) {
    if (m.index >= 1) set.add(m.index);
  }
  for (const idx of stalledIndices.value) {
    if (idx >= 1) set.add(idx);
  }
  return Array.from(set).sort((a, b) => a - b);
});

const fallbackTransitionTargets = computed<number[]>(() => {
  if (paragraphs.value.length < 2) return [];
  if (hasMultiSections.value) {
    const boundaries = resolvedSections.value
      .slice(1)
      .map((s) => s.startIndex)
      .filter((idx) => idx >= 1 && idx < paragraphs.value.length);
    if (boundaries.length > 0) return boundaries;
  }
  return paragraphs.value.slice(1).map((_, i) => i + 1);
});

const defaultTransitionTargets = computed<number[]>(() =>
  faultTransitionTargets.value.length > 0
    ? faultTransitionTargets.value
    : fallbackTransitionTargets.value,
);

const transitionPrevSentenceParts = computed<{ head: string; tail: string }>(() => {
  const prevIdx = chunkIndex.value - 1;
  if (prevIdx < 0) return { head: '', tail: '' };
  const text = (paragraphs.value[prevIdx] ?? '').trim();
  if (!text) return { head: '', tail: '' };
  // Highlight the final clause (or last ~12 chars) as the cue that triggers the next sentence
  const punctMatches = [...text.matchAll(/[，,、；;。！？!?]/g)];
  const splitMatch = punctMatches.reverse().find((m) => (m.index ?? 0) < text.length - 4);
  if (splitMatch && splitMatch.index !== undefined) {
    const cut = splitMatch.index + 1;
    return { head: text.slice(0, cut), tail: text.slice(cut) };
  }
  const chars = Array.from(text);
  if (chars.length <= 12) return { head: '', tail: text };
  return {
    head: chars.slice(0, chars.length - 10).join(''),
    tail: chars.slice(chars.length - 10).join(''),
  };
});

function loadTransitionTarget(targetIdx: number) {
  chunkIndex.value = targetIdx;
  chunkStage.value = 'practice_transition';
  delayedSectionIndex.value = null;
  chunkSpeechText.value = '';
  chunkJudgeResult.value = null;
  peekVisible.value = false;
  lastTransitionReflexSec.value = null;
  startTransitionTimer();
}

function startTransitionDrill(
  explicitTargets?: number[],
  options?: { fromOfficialResult?: boolean },
) {
  const raw = explicitTargets ?? defaultTransitionTargets.value;
  const targets = Array.from(
    new Set(raw.filter((idx) => idx >= 1 && idx < paragraphs.value.length)),
  ).sort((a, b) => a - b);
  if (targets.length === 0) return;

  warmedUpWithChunks.value = true;
  weakFocusOnly.value = false;
  weakDrillAllCleared.value = false;
  fullPracticeResult.value = null;
  postResultTransitionMode.value = Boolean(options?.fromOfficialResult);
  transitionQueue.value = targets;
  transitionTotalCount.value = targets.length;
  transitionDoneCount.value = 0;
  loadTransitionTarget(targets[0]!);
  subMode.value = 'chunked';
}

function goNextTransitionTarget() {
  if (transitionQueue.value.length > 0) {
    loadTransitionTarget(transitionQueue.value[0]!);
  }
}

function exitPostResultTransitionDrill() {
  stopTransitionTimer();
  postResultTransitionMode.value = false;
  subMode.value = 'full';
  resetChunk();
}

const judgeResult = computed(
  () => (result.value?.judgeResult as SpeechJudgeResult | undefined) ?? null,
);

function extractMissedParagraphs(res: SpeechJudgeResult | null) {
  if (!res) return [];
  return res.paragraphResults
    .filter((pr) => pr.missedKeywords.length > 0 || !pr.passed)
    .map((pr) => ({
      index: pr.index,
      sectionTitle: hasMultiSections.value ? sectionTitleForIndex(pr.index) : '',
      missedKeywords: pr.missedKeywords,
      coverage: pr.coverage,
    }));
}

const fullPracticeMissed = computed(() => extractMissedParagraphs(fullPracticeResult.value));
const officialResultMissed = computed(() => extractMissedParagraphs(judgeResult.value));

const displayedFullPracticeParagraphs = computed(() => {
  const list = fullPracticeResult.value?.paragraphResults ?? [];
  if (!showOnlyMissedInResult.value || fullPracticeMissed.value.length === 0) return list;
  return list.filter((pr) => pr.missedKeywords.length > 0 || !pr.passed);
});

const displayedOfficialParagraphs = computed(() => {
  const list = judgeResult.value?.paragraphResults ?? [];
  if (!showOnlyMissedInResult.value || officialResultMissed.value.length === 0) return list;
  return list.filter((pr) => pr.missedKeywords.length > 0 || !pr.passed);
});

const chunkRangeStart = computed(() => {
  if (chunkStage.value === 'practice_delayed_section' && activeDelayedSection.value) {
    return activeDelayedSection.value.startIndex;
  }
  return chunkStage.value === 'practice_cumulative'
    ? currentSection.value.startIndex
    : chunkIndex.value;
});

const chunkRangeEnd = computed(() => {
  if (chunkStage.value === 'practice_delayed_section' && activeDelayedSection.value) {
    return activeDelayedSection.value.endIndex;
  }
  return chunkIndex.value;
});

function isIndexInActiveRange(absIdx: number): boolean {
  if (chunkStage.value === 'practice_cumulative' || chunkStage.value === 'practice_delayed_section') {
    return absIdx >= chunkRangeStart.value && absIdx <= chunkRangeEnd.value;
  }
  return false;
}

const chunkTargetParagraphs = computed(() => {
  if (chunkStage.value === 'practice_delayed_section' && activeDelayedSection.value) {
    return paragraphs.value.slice(
      activeDelayedSection.value.startIndex,
      activeDelayedSection.value.endIndex + 1,
    );
  }
  if (chunkStage.value === 'practice_cumulative') {
    return paragraphs.value.slice(currentSection.value.startIndex, chunkIndex.value + 1);
  }
  const single = paragraphs.value[chunkIndex.value];
  return single ? [single] : [];
});

const chunkTargetKeywords = computed(() => {
  if (chunkStage.value === 'practice_delayed_section' && activeDelayedSection.value) {
    return keywords.value.slice(
      activeDelayedSection.value.startIndex,
      activeDelayedSection.value.endIndex + 1,
    );
  }
  if (chunkStage.value === 'practice_cumulative') {
    return keywords.value.slice(currentSection.value.startIndex, chunkIndex.value + 1);
  }
  return [keywords.value[chunkIndex.value] ?? []];
});

const isCoveringAllParagraphs = computed(
  () => chunkTargetParagraphs.value.length === paragraphs.value.length,
);

const isAtSectionEnd = computed(() => chunkIndex.value === currentSection.value.endIndex);

const chunkPeekRows = computed(() => {
  const startNum = chunkRangeStart.value + 1;
  const text = chunkSpeechText.value.trim();
  if (!peekVisible.value || !text) {
    return chunkTargetParagraphs.value.map((para, idx) => ({
      num: startNum + idx,
      text: para,
      done: false,
    }));
  }
  const preview = judgeSpeechAnswer(
    chunkTargetParagraphs.value,
    chunkTargetKeywords.value,
    text,
    { passThreshold: 1 },
  );
  return chunkTargetParagraphs.value.map((para, idx) => ({
    num: startNum + idx,
    text: para,
    done: Boolean(preview.paragraphResults[idx]?.passed),
  }));
});

// Build abstract structure teleprompter rows — NEVER leaks verbatim grading keywords!
function buildStructureRows(startIdx: number, count: number) {
  const rows: Array<{ absIdx: number; num: number; cues: string[]; fallback: boolean }> = [];
  for (let offset = 0; offset < count; offset++) {
    const absIdx = startIdx + offset;
    const saved = cues.value[absIdx] ?? [];
    if (saved.length > 0) {
      rows.push({ absIdx, num: absIdx + 1, cues: saved, fallback: false });
    } else {
      const kwCount = (keywords.value[absIdx] ?? []).length;
      rows.push({
        absIdx,
        num: absIdx + 1,
        cues: [kwCount > 0 ? `第 ${absIdx + 1} 段（需覆盖 ${kwCount} 个核心要点）` : `第 ${absIdx + 1} 段`],
        fallback: true,
      });
    }
  }
  return rows;
}

const fullCueDoneSet = computed(() => {
  const done = new Set<number>();
  if (cueMode.value !== 'structure' || subMode.value !== 'full') return done;
  const text = userSpeech.value.trim();
  if (!text) return done;
  const live = judgeSpeechAnswer(paragraphs.value, keywords.value, text, { passThreshold: 1 });
  for (const pr of live.paragraphResults) {
    if (pr.passed) done.add(pr.index);
  }
  return done;
});

const fullStructureGroups = computed(() =>
  resolvedSections.value.map((sec) => ({
    title: sec.title,
    rows: buildStructureRows(sec.startIndex, sec.endIndex - sec.startIndex + 1),
  })),
);

const chunkStructureRows = computed(() =>
  buildStructureRows(chunkRangeStart.value, chunkTargetParagraphs.value.length),
);

function updateParagraphStatusesFromJudge(
  startIdx: number,
  res: SpeechJudgeResult,
  options?: { persistCache?: boolean },
) {
  const wasInWeakFocus = weakFocusOnly.value;
  const next = { ...paragraphStatusMap.value };
  for (const pr of res.paragraphResults) {
    const absIdx = startIdx + pr.index;
    next[absIdx] = {
      status: pr.passed ? 'mastered' : 'weak',
      coverage: pr.coverage,
      fromHistory: false,
    };
  }
  paragraphStatusMap.value = next;

  // Sync module completion timestamps & clear delayedVerified if any sentence regressed
  const nextModules = { ...moduleCompletionMap.value };
  const nowMs = Date.now();
  resolvedSections.value.forEach((sec, sIdx) => {
    let allOk = true;
    for (let i = sec.startIndex; i <= sec.endIndex; i++) {
      if (next[i]?.status !== 'mastered') {
        allOk = false;
        break;
      }
    }
    if (allOk) {
      if (!nextModules[sIdx]) {
        nextModules[sIdx] = { passedAt: nowMs, delayedVerified: false };
      }
    } else if (nextModules[sIdx]) {
      delete nextModules[sIdx];
    }
  });
  moduleCompletionMap.value = nextModules;

  if (wasInWeakFocus && weakIndices.value.length === 0) {
    weakFocusOnly.value = false;
    weakDrillAllCleared.value = true;
  }

  if (options?.persistCache !== false) {
    saveWarmupCache(props.card.id);
  }
}

async function loadHistoricalWeakness(cardId: string) {
  try {
    const res = await fetchSpeechWeakness(cardId);
    if (props.card.id !== cardId) return;

    const reviewedAt = res.hasHistory ? (res.reviewedAt ?? null) : null;
    historyReviewedAt.value = reviewedAt;

    const next: Record<number, ParaStatusEntry> = { ...paragraphStatusMap.value };
    let originalWeakCount = 0;

    if (res.hasHistory) {
      for (const pr of res.paragraphs) {
        if (!pr.passed) {
          originalWeakCount += 1;
          if (!next[pr.index]) {
            next[pr.index] = {
              status: 'weak',
              coverage: pr.coverage,
              fromHistory: true,
            };
          }
        }
      }
    }

    const cached = readWarmupCache(cardId, reviewedAt, paragraphs.value.length);
    if (cached) {
      for (const [k, entry] of Object.entries(cached.paragraphStatusMap)) {
        const idx = Number(k);
        if (Number.isInteger(idx) && idx >= 0 && idx < paragraphs.value.length && !entry.fromHistory) {
          next[idx] = entry;
        }
      }
      moduleCompletionMap.value = { ...cached.moduleCompletionMap };
      if (cached.warmedUpWithChunks) {
        warmedUpWithChunks.value = true;
      }
    }

    paragraphStatusMap.value = next;
    historyOriginalWeakCount.value = originalWeakCount;
    historyWeakCount.value = Object.values(next).filter(
      (entry) => entry.status === 'weak' && entry.fromHistory,
    ).length;
  } catch {
    // Non-critical enhancement; ignore transient fetch failure
  }
}

function resetChunk() {
  stopTransitionTimer();
  chunkStage.value = 'preview';
  delayedSectionIndex.value = null;
  weakDrillAllCleared.value = false;
  transitionQueue.value = [];
  transitionTotalCount.value = 0;
  transitionDoneCount.value = 0;
  lastTransitionReflexSec.value = null;
  chunkSpeechText.value = '';
  chunkJudgeResult.value = null;
  peekVisible.value = false;
}

function resetState() {
  resetStopwatch();
  stopTransitionTimer();
  subMode.value = 'full';
  cueMode.value = 'off';
  chunkIndex.value = 0;
  weakFocusOnly.value = false;
  weakDrillAllCleared.value = false;
  postResultTransitionMode.value = false;
  stalledIndices.value = [];
  paragraphStatusMap.value = {};
  moduleCompletionMap.value = {};
  historyWeakCount.value = 0;
  historyOriginalWeakCount.value = 0;
  historyReviewedAt.value = null;
  resetChunk();
  userSpeech.value = '';
  voiceCharCount.value = 0;
  fullPracticeResult.value = null;
  showOnlyMissedInResult.value = false;
  showOfficialDetails.value = true;
  fullInputStartedAt.value = null;
  hintLevelUsed.value = 0;
  peekCount.value = 0;
  warmedUpWithChunks.value = false;
  submitError.value = '';
  result.value = null;
  void loadHistoricalWeakness(props.card.id);
}

watch(() => props.card.id, resetState, { immediate: true });

watch(
  () => Boolean(result.value),
  (shown) => emit('result-shown', shown),
  { immediate: true },
);

watch(userSpeech, (next, prev) => {
  if (!next.trim()) {
    voiceCharCount.value = 0;
    resetStallNudgeState();
    return;
  }
  if (next !== prev) {
    ensureFullTimerStarted();
  }
});

watch(subMode, (mode) => {
  if (mode === 'chunked') {
    stopStopwatch();
    if (chunkStage.value !== 'practice_transition') {
      resetChunk();
    }
    fullPracticeResult.value = null;
    showOnlyMissedInResult.value = false;
  } else {
    weakFocusOnly.value = false;
    postResultTransitionMode.value = false;
    resetChunk();
    fullPracticeResult.value = null;
    showOnlyMissedInResult.value = false;
    if (!userSpeech.value.trim()) {
      resetStopwatch();
    }
  }
});

watch(cueMode, () => {
  // Switching between teleprompter practice and blind exam resets in-progress practice result
  fullPracticeResult.value = null;
});

onMounted(() => {
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }
});

onBeforeUnmount(() => {
  stopStopwatch();
  stopTransitionTimer();
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  }
});

function appendFullSpeech(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  voiceCharCount.value += trimmed.length;
  userSpeech.value = userSpeech.value ? `${userSpeech.value} ${trimmed}` : trimmed;
}

function appendChunkSpeech(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  chunkSpeechText.value = chunkSpeechText.value ? `${chunkSpeechText.value} ${trimmed}` : trimmed;
}

function startChunkPractice(stage: 'practice_current' | 'practice_cumulative') {
  warmedUpWithChunks.value = true;
  delayedSectionIndex.value = null;
  chunkStage.value = stage;
  chunkSpeechText.value = '';
  chunkJudgeResult.value = null;
}

function startDelayedSectionCheck(sectionIdx: number) {
  warmedUpWithChunks.value = true;
  weakFocusOnly.value = false;
  delayedSectionIndex.value = sectionIdx;
  chunkStage.value = 'practice_delayed_section';
  chunkSpeechText.value = '';
  chunkJudgeResult.value = null;
}

function onPeekShow() {
  peekVisible.value = true;
  peekCount.value += 1;
}

function checkChunkSpeech() {
  // Chunk snowball, delayed module check, and transition drill require 100% anchor coverage before advancing
  if (chunkStage.value === 'practice_transition') {
    stopTransitionTimer();
    lastTransitionReflexSec.value = Math.max(1, transitionReflexSec.value);
  }
  const res = judgeSpeechAnswer(
    chunkTargetParagraphs.value,
    chunkTargetKeywords.value,
    chunkSpeechText.value,
    { passThreshold: 1 },
  );
  chunkJudgeResult.value = res;
  const startIdx = chunkRangeStart.value;
  updateParagraphStatusesFromJudge(startIdx, res, { persistCache: !postResultTransitionMode.value });

  if (chunkStage.value === 'practice_transition' && res.passed) {
    const doneIdx = chunkIndex.value;
    transitionQueue.value = transitionQueue.value.filter((idx) => idx !== doneIdx);
    transitionDoneCount.value += 1;
    stalledIndices.value = stalledIndices.value.filter((idx) => idx !== doneIdx);
  }

  if (
    chunkStage.value === 'practice_delayed_section' &&
    delayedSectionIndex.value !== null &&
    res.passed
  ) {
    moduleCompletionMap.value = {
      ...moduleCompletionMap.value,
      [delayedSectionIndex.value]: {
        passedAt: Date.now(),
        delayedVerified: true,
      },
    };
    saveWarmupCache(props.card.id);
  }
}

function retryChunkBlind() {
  chunkSpeechText.value = '';
  chunkJudgeResult.value = null;
  if (chunkStage.value === 'practice_transition') {
    lastTransitionReflexSec.value = null;
    startTransitionTimer();
  }
}

function jumpToChunk(index: number) {
  if (index < 0 || index >= paragraphs.value.length) return;
  chunkIndex.value = index;
  resetChunk();
}

function selectSection(sectionIdx: number) {
  const sec = resolvedSections.value[sectionIdx];
  if (!sec) return;
  weakFocusOnly.value = false;
  // Jump to the first weak or unpracticed paragraph in this module, else start of module
  let target = sec.startIndex;
  for (let i = sec.startIndex; i <= sec.endIndex; i++) {
    if (getParaStatus(i).status !== 'mastered') {
      target = i;
      break;
    }
  }
  jumpToChunk(target);
}

function toggleWeakFocus() {
  if (weakFocusOnly.value) {
    weakFocusOnly.value = false;
    return;
  }
  if (weakIndices.value.length === 0) return;
  weakFocusOnly.value = true;
  if (
    chunkStage.value === 'practice_delayed_section' ||
    !weakIndices.value.includes(chunkIndex.value)
  ) {
    jumpToChunk(weakIndices.value[0]!);
  }
}

function startWeakDrillFromFull() {
  if (weakIndices.value.length === 0) return;
  fullPracticeResult.value = null;
  subMode.value = 'chunked';
  weakFocusOnly.value = true;
  jumpToChunk(weakIndices.value[0]!);
}

function goNextWeakChunk() {
  if (nextWeakIndex.value !== null) {
    jumpToChunk(nextWeakIndex.value);
  }
}

function goNextChunk() {
  if (chunkIndex.value < paragraphs.value.length - 1) {
    jumpToChunk(chunkIndex.value + 1);
  }
}

function goPrevChunk() {
  if (chunkIndex.value > 0) {
    jumpToChunk(chunkIndex.value - 1);
  }
}

// Local teleprompter self-check (NEVER updates FSRS schedule)
function runFullTeleprompterPractice() {
  if (!userSpeech.value.trim()) {
    submitError.value = '请先口述或输入你的讲稿内容后再自测';
    return;
  }
  submitError.value = '';
  stopStopwatch();
  const res = judgeSpeechAnswer(paragraphs.value, keywords.value, userSpeech.value);
  fullPracticeResult.value = res;
  updateParagraphStatusesFromJudge(0, res);
}

function retryFullPractice() {
  userSpeech.value = '';
  voiceCharCount.value = 0;
  fullPracticeResult.value = null;
  showOnlyMissedInResult.value = false;
  resetStopwatch();
}

function startBlindOfficialExam() {
  cueMode.value = 'off';
  subMode.value = 'full';
  weakFocusOnly.value = false;
  weakDrillAllCleared.value = false;
  userSpeech.value = '';
  voiceCharCount.value = 0;
  fullPracticeResult.value = null;
  showOnlyMissedInResult.value = false;
  submitError.value = '';
  resetStopwatch();
}

async function submitOfficialBlindToServer(text: string) {
  if (!text.trim()) {
    submitError.value = '请先语音口述或输入你的讲稿内容后再提交';
    return;
  }
  stopStopwatch();
  submitError.value = '';
  submitting.value = true;

  // Measure ONLY actual full-speech answering duration (never idle or chunk-warmup time)
  let actualDurationMs: number | undefined;
  if (elapsedSec.value > 0) {
    actualDurationMs = elapsedSec.value * 1000;
  } else if (fullInputStartedAt.value !== null) {
    actualDurationMs = Math.max(1000, Date.now() - fullInputStartedAt.value);
    elapsedSec.value = Math.max(1, Math.round(actualDurationMs / 1000));
  }

  const trimmedLen = text.trim().length;
  const inputMethod: ReviewInputMethod =
    voiceCharCount.value === 0
      ? 'typing'
      : voiceCharCount.value >= trimmedLen * 0.4
        ? 'voice'
        : 'mixed';

  try {
    const res = await submitReview({
      cardId: props.card.id,
      mode: 'speech',
      userSpeech: text,
      ...(actualDurationMs !== undefined ? { durationMs: actualDurationMs } : {}),
      hintLevelUsed: hintLevelUsed.value,
      ...(props.practiceOnly ? { practiceOnly: true } : {}),
      context: {
        ...props.reviewContext,
        queueSource: props.reviewContext?.queueSource ?? 'mixed',
        peekCount: peekCount.value,
        warmedUpWithChunks: warmedUpWithChunks.value,
        inputMethod,
      },
    });
    showOnlyMissedInResult.value = false;
    result.value = res;
    if (res.recorded) {
      clearWarmupCache(props.card.id);
    }
    if (res.judgeResult) {
      const speechRes = res.judgeResult as SpeechJudgeResult;
      updateParagraphStatusesFromJudge(0, speechRes, { persistCache: !res.recorded });
      const hasMissed = speechRes.paragraphResults.some(
        (pr) => pr.missedKeywords.length > 0 || !pr.passed,
      );
      showOfficialDetails.value = hasMissed || speechRes.paragraphResults.length <= 3;
    } else {
      showOfficialDetails.value = true;
    }
  } catch (err) {
    submitError.value =
      err instanceof ApiClientError ? err.message : '提交失败，你的口述内容已保留，请重试';
  } finally {
    submitting.value = false;
  }
}

function submitBlindChunkPassedToFsrs() {
  userSpeech.value = chunkSpeechText.value;
  subMode.value = 'full';
  void submitOfficialBlindToServer(chunkSpeechText.value);
}

watch(
  [
    () => props.card.id,
    subMode,
    chunkStage,
    chunkJudgeResult,
    fullPracticeResult,
    result,
    postResultTransitionMode,
  ],
  () => {
    const inActiveInput =
      (!result.value || postResultTransitionMode.value) &&
      ((subMode.value === 'chunked' && chunkStage.value !== 'preview' && !chunkJudgeResult.value) ||
        (subMode.value === 'full' && !fullPracticeResult.value));
    if (inActiveInput) {
      focusFirstStudyInput(studyRoot.value);
    } else {
      blurActiveElement();
    }
  },
  { immediate: true, flush: 'post' },
);

useStudyShortcuts({
  onPrimarySubmit() {
    if (result.value && !postResultTransitionMode.value) {
      emit('completed', result.value);
      return;
    }
    if (subMode.value === 'chunked') {
      if (chunkStage.value !== 'preview' && !chunkJudgeResult.value) {
        checkChunkSpeech();
      }
      return;
    }
    if (!fullPracticeResult.value && !submitting.value) {
      if (cueMode.value === 'structure') {
        runFullTeleprompterPractice();
      } else {
        void submitOfficialBlindToServer(userSpeech.value);
      }
    }
  },
  onPrimaryAction() {
    if (result.value && !postResultTransitionMode.value) {
      emit('completed', result.value);
      return;
    }
    if (subMode.value === 'chunked') {
      if (chunkStage.value === 'preview') {
        startChunkPractice('practice_current');
        return;
      }
      if (chunkJudgeResult.value) {
        if (!chunkJudgeResult.value.passed) {
          retryChunkBlind();
          return;
        }
        if (chunkStage.value === 'practice_transition') {
          if (transitionQueue.value.length > 0) {
            goNextTransitionTarget();
          } else if (postResultTransitionMode.value && result.value) {
            emit('completed', result.value);
          } else {
            startBlindOfficialExam();
          }
          return;
        }
        if (weakFocusOnly.value && nextWeakIndex.value !== null) {
          goNextWeakChunk();
        } else if (weakDrillAllCleared.value) {
          startBlindOfficialExam();
        } else if (chunkStage.value === 'practice_delayed_section') {
          if (delayedCheckCandidate.value) {
            startDelayedSectionCheck(delayedCheckCandidate.value.sectionIndex);
          } else if (nextUnmasteredSection.value) {
            selectSection(nextUnmasteredSection.value.sectionIndex);
          } else {
            startBlindOfficialExam();
          }
        } else if (hasMultiSections.value && isAtSectionEnd.value && nextSection.value) {
          selectSection(currentSectionIndex.value + 1);
        } else if (chunkIndex.value < paragraphs.value.length - 1) {
          goNextChunk();
        } else if (isCoveringAllParagraphs.value && cueMode.value === 'off') {
          submitBlindChunkPassedToFsrs();
        } else {
          startBlindOfficialExam();
        }
      }
      return;
    }
    if (fullPracticeResult.value) {
      startBlindOfficialExam();
    }
  },
  onSnowball() {
    if (result.value || subMode.value !== 'chunked' || weakFocusOnly.value) return;
    if (!canSnowballCurrentSection.value) return;
    if (
      chunkStage.value === 'preview' ||
      (chunkStage.value === 'practice_current' && chunkJudgeResult.value?.passed)
    ) {
      startChunkPractice('practice_cumulative');
    }
  },
  onPrev() {
    if (!result.value && subMode.value === 'chunked' && chunkStage.value === 'preview') {
      goPrevChunk();
    }
  },
  onNext() {
    if (!result.value && subMode.value === 'chunked' && chunkStage.value === 'preview') {
      goNextChunk();
    }
  },
  onBack() {
    if (postResultTransitionMode.value) {
      exitPostResultTransitionDrill();
      return;
    }
    if (!result.value && subMode.value === 'chunked' && chunkStage.value !== 'preview') {
      resetChunk();
    }
  },
});
</script>

<template>
  <div ref="studyRoot" class="rf-study-box">
    <div class="rf-prompt">{{ card.prompt }}</div>

    <div class="rf-toolbar-row">
      <el-radio-group v-model="subMode" size="small" :disabled="Boolean(result)">
        <el-radio-button value="full">整篇口述</el-radio-button>
        <el-radio-button value="chunked">分段滚雪球</el-radio-button>
      </el-radio-group>

      <div class="rf-cue-toggle">
        <span class="rf-cue-label">提词器：</span>
        <el-radio-group v-model="cueMode" size="small" :disabled="Boolean(result)">
          <el-radio-button value="off">关闭</el-radio-button>
          <el-radio-button value="structure">结构提词</el-radio-button>
        </el-radio-group>
      </div>

      <div class="rf-pace-box">
        <el-tag
          :type="elapsedSec > targetSec ? 'warning' : 'info'"
          size="small"
          effect="plain"
          :title="
            autoPausedReason === 'hidden'
              ? '切出页面已自动暂停计时，继续输入将自动恢复'
              : autoPausedReason === 'idle'
                ? '超过 30 秒无输入已自动暂停计时，继续输入将自动恢复'
                : undefined
          "
        >
          用时 {{ formatClock(elapsedSec) }} / 目标 {{ formatClock(targetSec) }}
          <template v-if="autoPausedReason && !result"> · 已自动暂停</template>
        </el-tag>
        <el-button v-if="!result" size="small" text @click="toggleStopwatch">
          {{ timerActive ? '暂停' : elapsedSec > 0 ? '继续' : '计时' }}
        </el-button>
        <el-button
          v-if="(elapsedSec > 0 || userSpeech.trim().length > 0) && !result && subMode === 'full'"
          size="small"
          text
          title="清空口述内容并重新计时"
          @click="restartFullSpeech"
        >
          清空重来
        </el-button>
      </div>
    </div>

    <!-- Chunked snowball / transition speech practice -->
    <div v-if="subMode === 'chunked' && (!result || postResultTransitionMode)" class="rf-chunk-box">
      <div v-if="postResultTransitionMode && result" class="rf-post-result-strip">
        <span>本次正式考核已记录，当前「衔接闪练」仅做断点焊牢，不影响排期</span>
        <div class="rf-post-result-strip-actions">
          <el-button size="small" text @click="exitPostResultTransitionDrill">返回结果</el-button>
          <el-button size="small" type="primary" @click="emit('completed', result)">
            {{ isSingleCard ? '完成本次复习' : '下一题' }}
          </el-button>
        </div>
      </div>

      <!-- Module & Paragraph Mastery Map -->
      <div v-if="!postResultTransitionMode" class="rf-mastery-map">
        <div v-if="hasMultiSections" class="rf-section-tabs">
          <button
            v-for="sec in sectionSummaries"
            :key="sec.sectionIndex"
            type="button"
            class="rf-section-tab"
            :class="{
              'is-active':
                !weakFocusOnly &&
                (chunkStage === 'practice_delayed_section'
                  ? sec.sectionIndex === delayedSectionIndex
                  : sec.sectionIndex === currentSectionIndex),
              'is-done': sec.allMastered && !sec.delayedVerified,
              'is-verified': sec.delayedVerified,
              'is-weak': sec.weak > 0,
            }"
            :title="
              sec.delayedVerified
                ? `${sec.title}：已通过跨模块延迟复测（✓✓）`
                : sec.allMastered
                  ? `${sec.title}：刚练熟（✓），可经其他模块干扰后做回马枪延迟复测`
                  : `${sec.title}：已掌握 ${sec.mastered}/${sec.total} 句`
            "
            @click="selectSection(sec.sectionIndex)"
          >
            <span>{{ sec.title }}</span>
            <span class="rf-section-count">
              {{ sec.delayedVerified ? '✓✓' : sec.allMastered ? '✓' : `${sec.mastered}/${sec.total}` }}
            </span>
            <span v-if="sec.weak > 0" class="rf-section-weak-dot" :title="`${sec.weak} 段薄弱`">
              {{ sec.weak }}!
            </span>
          </button>
        </div>

        <div class="rf-para-map-row">
          <div class="rf-para-pills">
            <button
              v-for="absIdx in visibleChunkIndices"
              :key="absIdx"
              type="button"
              class="rf-para-pill"
              :class="[
                `is-${getParaStatus(absIdx).status}`,
                {
                  'is-active':
                    chunkStage !== 'practice_cumulative' &&
                    chunkStage !== 'practice_delayed_section' &&
                    absIdx === chunkIndex,
                  'is-in-range': isIndexInActiveRange(absIdx),
                },
              ]"
              :title="
                getParaStatus(absIdx).status === 'mastered'
                  ? `第 ${absIdx + 1} 句：已掌握（点击跳转）`
                  : getParaStatus(absIdx).status === 'weak'
                    ? `第 ${absIdx + 1} 句：薄弱${
                        getParaStatus(absIdx).coverage !== undefined
                          ? `（上次覆盖率 ${Math.round(getParaStatus(absIdx).coverage! * 100)}%）`
                          : ''
                      }，点击强化`
                    : `第 ${absIdx + 1} 句：未练习（点击跳转）`
              "
              @click="jumpToChunk(absIdx)"
            >
              <span v-if="weakFocusOnly && hasMultiSections" class="rf-pill-sec">
                {{ sectionTitleForIndex(absIdx) }}·
              </span>
              <span>{{ absIdx + 1 }}</span>
              <span v-if="getParaStatus(absIdx).status === 'mastered'" class="rf-pill-mark">✓</span>
              <span v-else-if="getParaStatus(absIdx).status === 'weak'" class="rf-pill-mark">!</span>
            </button>
          </div>

          <div class="rf-map-right">
            <span class="rf-mastery-stat">已掌握 {{ masteredCount }}/{{ paragraphs.length }}</span>
            <el-button
              v-if="defaultTransitionTargets.length > 0 && chunkStage !== 'practice_transition'"
              size="small"
              type="primary"
              plain
              title="专治背完一段想不起下一段：只看上一句结尾，快速接出下一句"
              @click="startTransitionDrill()"
            >
              {{
                faultTransitionTargets.length > 0
                  ? `衔接闪练 (${faultTransitionTargets.length})`
                  : hasMultiSections
                    ? '模块衔接闪练'
                    : '衔接闪练'
              }}
            </el-button>
            <el-button
              v-if="weakIndices.length > 0"
              size="small"
              :type="weakFocusOnly ? 'danger' : 'warning'"
              :plain="!weakFocusOnly"
              @click="toggleWeakFocus"
            >
              {{ weakFocusOnly ? `退出薄弱强化（剩 ${weakIndices.length}）` : `只练薄弱段 (${weakIndices.length})` }}
            </el-button>
          </div>
        </div>
      </div>

      <div class="rf-chunk-head">
        <span class="rf-chunk-head-main">
          <template v-if="chunkStage === 'practice_transition'">
            <el-tag size="small" type="warning" effect="dark">
              衔接闪练
            </el-tag>
            <strong>第 {{ chunkIndex }} 句 → 紧接第 {{ chunkIndex + 1 }} 句</strong>
            <span>
              （{{ formatParagraphLocation(chunkIndex) }} · 进度 {{ Math.min(transitionDoneCount + (chunkJudgeResult?.passed ? 0 : 1), transitionTotalCount) }}/{{ transitionTotalCount }}）
            </span>
          </template>
          <template v-else-if="chunkStage === 'practice_delayed_section' && activeDelayedSection">
            <el-tag size="small" type="warning" effect="dark">
              回马枪延迟复测
            </el-tag>
            <strong>{{ activeDelayedSection.title }}</strong>
            <span>
              · 全文第 {{ activeDelayedSection.startIndex + 1 }}–{{ activeDelayedSection.endIndex + 1 }} 句（共 {{ activeDelayedSection.endIndex - activeDelayedSection.startIndex + 1 }} 句，不看原文串讲）
            </span>
          </template>
          <template v-else-if="chunkStage === 'practice_cumulative'">
            <el-tag size="small" type="success" effect="dark">
              {{ hasMultiSections ? '模块滚雪球' : '累计滚雪球' }}
            </el-tag>
            <strong v-if="hasMultiSections">{{ currentSection.title }}</strong>
            <span>
              <template v-if="hasMultiSections">
                · 第 1–{{ sectionOffset + 1 }} 句（全文第 {{ chunkRangeStart + 1 }}–{{ chunkIndex + 1 }} 句，共 {{ chunkTargetParagraphs.length }} 句串联）
              </template>
              <template v-else>
                第 1–{{ chunkIndex + 1 }} 段（共 {{ chunkTargetParagraphs.length }} 段串联）
              </template>
            </span>
          </template>
          <template v-else-if="chunkStage === 'practice_current'">
            <el-tag size="small" type="primary" effect="dark">
              单句口述
            </el-tag>
            <strong v-if="hasMultiSections">{{ currentSection.title }}</strong>
            <span>
              <template v-if="hasMultiSections">
                · 仅口述第 {{ sectionOffset + 1 }} / {{ sectionLength }} 句（全文第 {{ chunkIndex + 1 }} 句）
              </template>
              <template v-else>
                仅口述第 {{ chunkIndex + 1 }} / {{ paragraphs.length }} 段
              </template>
            </span>
          </template>
          <template v-else-if="hasMultiSections">
            <strong>{{ currentSection.title }}</strong>
            <span>
              · 第 {{ sectionOffset + 1 }} / {{ sectionLength }} 句（全文第 {{ chunkIndex + 1 }}/{{ paragraphs.length }} 句）
            </span>
          </template>
          <template v-else>
            第 {{ chunkIndex + 1 }} / {{ paragraphs.length }} 段
          </template>
        </span>
        <span class="rf-chunk-note">
          <template v-if="chunkStage === 'practice_transition' && !chunkJudgeResult">
            <el-tag
              size="small"
              :type="transitionReflexSec > 6 ? 'warning' : 'info'"
              effect="plain"
            >
              接茬反应 {{ transitionReflexSec }}s（目标 ≤ 5s 开口）
            </el-tag>
          </template>
          <template v-else>
            {{
              cueMode === 'structure'
                ? '结构提词练习中，全篇熟透后关闭提词器脱稿提交 FSRS'
                : '脱稿练习：允许自然换词，讲全核心锚点即可'
            }}
          </template>
        </span>
      </div>

      <template v-if="chunkStage === 'preview'">
        <div class="rf-para-preview">{{ paragraphs[chunkIndex] }}</div>
        <div v-if="(cues[chunkIndex] ?? []).length > 0" class="rf-para-kws">
          <span>结构线索：</span>
          <el-tag
            v-for="(cue, idx) in cues[chunkIndex]"
            :key="idx"
            size="small"
            type="info"
            effect="light"
          >
            {{ cue }}
          </el-tag>
        </div>

        <div class="rf-chunk-actions">
          <el-button size="small" :disabled="chunkIndex === 0" @click="goPrevChunk">
            上一段
          </el-button>
          <el-button size="small" type="primary" @click="startChunkPractice('practice_current')">
            口述本句
          </el-button>
          <el-button
            v-if="canSnowballCurrentSection && !weakFocusOnly"
            size="small"
            type="success"
            plain
            @click="startChunkPractice('practice_cumulative')"
          >
            {{
              hasMultiSections
                ? `模块滚雪球（${currentSection.title} 第 1–${sectionOffset + 1} 句）`
                : `滚雪球累计口述（第 1–${chunkIndex + 1} 段）`
            }}
          </el-button>
          <el-button
            v-if="weakFocusOnly && nextWeakIndex !== null"
            size="small"
            text
            @click="goNextWeakChunk"
          >
            下一薄弱段
          </el-button>
          <el-button
            v-else-if="chunkIndex < paragraphs.length - 1"
            size="small"
            text
            @click="goNextChunk"
          >
            跳过看下一句
          </el-button>
        </div>
      </template>

      <template v-else-if="!chunkJudgeResult">
        <div v-if="chunkStage === 'practice_transition'" class="rf-transition-trigger">
          <div class="rf-transition-trigger-label">
            上一句（第 {{ chunkIndex }} 句）说完后，立刻凭直觉接出下一句：
          </div>
          <div class="rf-transition-prev-text">
            <span>{{ transitionPrevSentenceParts.head }}</span>
            <strong class="rf-transition-tail">{{ transitionPrevSentenceParts.tail }}</strong>
          </div>
          <div class="rf-transition-arrow">
            ↓ 紧接说出「{{ formatParagraphLocation(chunkIndex) }}」
          </div>
        </div>

        <div v-if="cueMode === 'structure'" class="rf-cue-panel">
          <div class="rf-cue-head">
            <span>抽象结构提词（仅提示逻辑维度，不剧透评分锚点）</span>
            <span v-if="!hasSavedCues" class="rf-cue-tip">
              可在编辑卡片时点「AI 提取提词与锚点」生成更细结构提示
            </span>
          </div>
          <div class="rf-cue-rows">
            <div v-for="row in chunkStructureRows" :key="row.num" class="rf-cue-row">
              <span class="rf-cue-num">{{ row.num }}.</span>
              <el-tag
                v-for="(cue, idx) in row.cues"
                :key="idx"
                size="small"
                type="info"
                effect="light"
              >
                {{ cue }}
              </el-tag>
            </div>
          </div>
        </div>

        <el-input
          v-model="chunkSpeechText"
          type="textarea"
          :rows="chunkStage === 'practice_current' || chunkStage === 'practice_transition' ? 3 : 5"
          :placeholder="
            chunkStage === 'practice_transition'
              ? `顺着上一句结尾，直接接出第 ${chunkIndex + 1} 句（Alt+V 语音输入，Ctrl+Enter 核对）`
              : chunkStage === 'practice_delayed_section' && activeDelayedSection
                ? `回马枪延迟复测：不看原文连续串讲「${activeDelayedSection.title}」全部 ${chunkTargetParagraphs.length} 句（无需手动换行）`
                : chunkStage === 'practice_cumulative'
                  ? hasMultiSections
                    ? `模块滚雪球：请按顺序连续口述「${currentSection.title}」第 1–${sectionOffset + 1} 句（全文第 ${chunkRangeStart + 1}–${chunkIndex + 1} 句，共 ${chunkTargetParagraphs.length} 句），无需手动换行`
                    : `累计滚雪球：请连续口述第 1–${chunkIndex + 1} 段（共 ${chunkTargetParagraphs.length} 段），无需手动换行`
                  : `仅口述当前第 ${chunkIndex + 1} 句：点击左下角「语音输入」直接开口讲，说完可微调再核对要点`
          "
        />

        <div class="rf-input-toolbar">
          <SpeechInputButton @transcript="appendChunkSpeech" />
          <div class="rf-chunk-actions">
            <el-button
              size="small"
              text
              @click="postResultTransitionMode ? exitPostResultTransitionDrill() : resetChunk()"
            >
              {{ postResultTransitionMode ? '返回结果' : '返回预览' }}
            </el-button>
            <el-popover
              placement="top"
              :trigger="isTouchDevice ? 'click' : 'hover'"
              :width="peekPopoverWidth"
              popper-class="rf-peek-popover"
              @show="onPeekShow"
              @hide="peekVisible = false"
            >
              <template #reference>
                <el-button size="small">看一眼原文</el-button>
              </template>
              <div class="rf-peek-content">
                <div
                  v-for="row in chunkPeekRows"
                  :key="row.num"
                  class="rf-peek-para"
                  :class="{ 'is-done': row.done }"
                >
                  <span class="rf-peek-num">{{ row.num }}.</span>
                  <span>{{ row.text }}</span>
                </div>
              </div>
            </el-popover>
            <el-button size="small" type="primary" @click="checkChunkSpeech">核对要点</el-button>
          </div>
        </div>
      </template>

      <div v-else class="rf-chunk-feedback">
        <el-alert
          :title="
            chunkStage === 'practice_transition'
              ? chunkJudgeResult.passed
                ? lastTransitionReflexSec !== null && lastTransitionReflexSec <= 6
                  ? `衔接顺畅通过！用时 ${lastTransitionReflexSec} 秒，已焊牢「第 ${chunkIndex} 句 → 第 ${chunkIndex + 1} 句」`
                  : `衔接通过（用时 ${lastTransitionReflexSec ?? 1} 秒）— 建议再顺一遍把反应压到 5 秒内`
                : `衔接遗漏（覆盖率 ${Math.round(chunkJudgeResult.coverage * 100)}%）— 记住上一句结尾与本句开头，立刻再接一次`
              : chunkStage === 'practice_delayed_section' && activeDelayedSection
                ? chunkJudgeResult.passed
                  ? `回马枪延迟复测 100% 通过！模块「${activeDelayedSection.title}」经其他模块干扰后依然稳定提取（✓✓）`
                  : `回马枪发现遗忘（覆盖率 ${Math.round(chunkJudgeResult.coverage * 100)}%）：漏讲句已标红为薄弱项，建议补强后再复测`
                : weakDrillAllCleared && chunkJudgeResult.passed
                  ? '全部薄弱段已逐句补强通过！请完成一次整篇脱稿验收以更新历史薄弱记录'
                  : chunkJudgeResult.passed
                    ? `要点 100% 命中（${chunkJudgeResult.matchedCount}/${chunkJudgeResult.totalCount}），本阶段通过！`
                    : `要点覆盖 ${Math.round(chunkJudgeResult.coverage * 100)}%（${chunkJudgeResult.matchedCount}/${chunkJudgeResult.totalCount}）— 分段练习需 100% 命中，请记住漏讲锚点后隐藏参考重讲`
          "
          :type="chunkJudgeResult.passed ? 'success' : 'warning'"
          show-icon
          :closable="false"
          style="margin-bottom: 10px"
        />

        <div class="rf-para-results">
          <div
            v-for="pr in chunkJudgeResult.paragraphResults"
            :key="pr.index"
            class="rf-para-result-card"
            :class="pr.passed ? 'is-ok' : 'is-miss'"
          >
            <div class="rf-para-result-tags">
              <strong>第 {{ chunkRangeStart + pr.index + 1 }} 句：</strong>
              <el-tag
                v-for="kw in pr.matchedKeywords"
                :key="`m-${kw}`"
                size="small"
                type="success"
              >
                {{ formatMatchedKwLabel(pr, kw) }}
              </el-tag>
              <el-tag
                v-for="kw in pr.missedKeywords"
                :key="`x-${kw}`"
                size="small"
                type="danger"
              >
                漏讲：{{ kw }}
              </el-tag>
            </div>
            <div class="rf-para-ref"><strong>参考：</strong>{{ pr.text }}</div>
            <div
              v-if="chunkJudgeResult.paragraphResults.length === 1 && chunkSpeechText.trim()"
              class="rf-para-spoken"
            >
              <strong>口述：</strong>
              <span
                v-for="(seg, sIdx) in buildSpeechHighlight(chunkSpeechText, pr.matchedKeywords)"
                :key="sIdx"
                :class="{ 'rf-hit-kw': seg.hit }"
              >{{ seg.text }}</span>
            </div>
          </div>
        </div>

        <div
          v-if="chunkJudgeResult.paragraphResults.length > 1 && chunkSpeechText.trim()"
          class="rf-user-speech"
        >
          <div class="rf-user-speech-label">你的完整口述：</div>
          <div class="rf-user-speech-text">
            <span
              v-for="(seg, sIdx) in buildSpeechHighlight(
                chunkSpeechText,
                collectMatchedKeywords(chunkJudgeResult),
              )"
              :key="sIdx"
              :class="{ 'rf-hit-kw': seg.hit }"
            >{{ seg.text }}</span>
          </div>
        </div>

        <div v-if="!chunkJudgeResult.passed" class="rf-chunk-next-bar">
          <el-button type="primary" size="small" @click="retryChunkBlind">
            {{ chunkStage === 'practice_transition' ? '隐藏参考，再接一次' : '隐藏参考，清空重新口述' }}
          </el-button>
          <el-button
            v-if="chunkStage === 'practice_delayed_section' && weakIndices.length > 0"
            size="small"
            type="warning"
            plain
            @click="toggleWeakFocus"
          >
            去逐句强化薄弱项
          </el-button>
          <el-button
            v-else-if="postResultTransitionMode"
            size="small"
            @click="exitPostResultTransitionDrill"
          >
            返回结果
          </el-button>
          <el-button v-else size="small" @click="resetChunk">回到本段原文</el-button>
        </div>
        <div v-else class="rf-chunk-next-bar">
          <template v-if="chunkStage === 'practice_transition'">
            <el-button
              v-if="transitionQueue.length > 0"
              type="primary"
              size="small"
              @click="goNextTransitionTarget"
            >
              下一处衔接（第 {{ transitionQueue[0] }} → {{ transitionQueue[0]! + 1 }} 句）→
            </el-button>
            <el-button
              v-else-if="postResultTransitionMode && result"
              type="success"
              size="small"
              @click="emit('completed', result)"
            >
              断点衔接已焊牢！{{ isSingleCard ? '完成本次复习' : '下一题' }}
            </el-button>
            <el-button
              v-else
              type="success"
              size="small"
              @click="startBlindOfficialExam"
            >
              {{
                practiceOnly
                  ? '断层衔接已焊牢！开始整篇脱稿自测 →'
                  : '断层衔接已焊牢！开始整篇脱稿正式考核 →'
              }}
            </el-button>
            <el-button size="small" plain @click="retryChunkBlind">
              再顺一遍提速
            </el-button>
          </template>
          <el-button
            v-else-if="weakFocusOnly && nextWeakIndex !== null"
            type="primary"
            size="small"
            @click="goNextWeakChunk"
          >
            进入下一薄弱段（第 {{ nextWeakIndex + 1 }} 句）→
          </el-button>
          <template v-else-if="weakDrillAllCleared">
            <el-button
              type="success"
              size="small"
              @click="startBlindOfficialExam"
            >
              {{
                practiceOnly
                  ? '所有薄弱段已攻克！开始整篇脱稿自测 →'
                  : '所有薄弱段已攻克！开始整篇脱稿正式考核 →'
              }}
            </el-button>
            <el-button size="small" @click="resetChunk">留在这里继续分段练习</el-button>
          </template>
          <template v-else-if="chunkStage === 'practice_delayed_section'">
            <el-button
              v-if="delayedCheckCandidate"
              type="warning"
              size="small"
              @click="startDelayedSectionCheck(delayedCheckCandidate.sectionIndex)"
            >
              继续回马枪复测「{{ delayedCheckCandidate.title }}」（已隔 {{ formatDelayElapsed(delayedCheckCandidate.passedAt) }}）
            </el-button>
            <el-button
              v-if="nextUnmasteredSection"
              type="primary"
              size="small"
              @click="selectSection(nextUnmasteredSection.sectionIndex)"
            >
              继续学习下一模块「{{ nextUnmasteredSection.title }}」→
            </el-button>
            <el-button
              v-else
              type="success"
              size="small"
              @click="startBlindOfficialExam"
            >
              {{
                practiceOnly
                  ? '全部模块已巩固！开始整篇脱稿自测 →'
                  : '全部模块已巩固！开始整篇脱稿正式考核 →'
              }}
            </el-button>
          </template>
          <template v-else>
            <el-button
              v-if="chunkStage === 'practice_current' && canSnowballCurrentSection"
              type="success"
              size="small"
              @click="startChunkPractice('practice_cumulative')"
            >
              {{
                hasMultiSections
                  ? `模块滚雪球：串讲「${currentSection.title}」第 1–${sectionOffset + 1} 句`
                  : `滚雪球：累计口述第 1–${chunkIndex + 1} 段`
              }}
            </el-button>
            <el-button
              v-if="
                hasMultiSections &&
                isAtSectionEnd &&
                delayedCheckCandidate
              "
              type="warning"
              size="small"
              @click="startDelayedSectionCheck(delayedCheckCandidate.sectionIndex)"
            >
              回马枪延迟复测「{{ delayedCheckCandidate.title }}」（已隔 {{ formatDelayElapsed(delayedCheckCandidate.passedAt) }}）
            </el-button>
            <el-button
              v-if="hasMultiSections && isAtSectionEnd && nextSection"
              type="primary"
              size="small"
              @click="selectSection(currentSectionIndex + 1)"
            >
              进入下一模块「{{ nextSection.title }}」→
            </el-button>
            <el-button
              v-else-if="chunkIndex < paragraphs.length - 1"
              type="primary"
              size="small"
              @click="goNextChunk"
            >
              进入下一句（第 {{ chunkIndex + 2 }}/{{ paragraphs.length }} 句）→
            </el-button>
            <!-- Hard isolation: only allow direct FSRS submit when teleprompter is OFF and all paragraphs covered -->
            <el-button
              v-if="isCoveringAllParagraphs && cueMode === 'off'"
              type="success"
              size="small"
              :loading="submitting"
              @click="submitBlindChunkPassedToFsrs"
            >
              {{ practiceOnly ? '全篇脱稿已过关，提交完成练习' : '全篇脱稿已过关，直接提交更新 FSRS 排期' }}
            </el-button>
            <el-button
              v-else-if="isCoveringAllParagraphs || (hasMultiSections && isAtSectionEnd && !nextSection)"
              type="primary"
              size="small"
              @click="startBlindOfficialExam"
            >
              {{
                practiceOnly
                  ? '模块已练熟！进入整篇脱稿自测 →'
                  : '模块已练熟！进入整篇脱稿正式考核 →'
              }}
            </el-button>
          </template>
        </div>
      </div>
    </div>

    <!-- Full speech mode -->
    <div v-else-if="!result">
      <!-- Teleprompter practice result view (hard-isolated from FSRS, hides textarea to prevent copying) -->
      <div v-if="fullPracticeResult" class="rf-practice-result">
        <el-alert
          :title="
            fullPracticeResult.passed
              ? `提词自测覆盖率 ${Math.round(fullPracticeResult.coverage * 100)}%（${fullPracticeResult.matchedCount}/${fullPracticeResult.totalCount}）— 练习不更新 FSRS 排期`
              : `提词自测覆盖率 ${Math.round(fullPracticeResult.coverage * 100)}%（${fullPracticeResult.matchedCount}/${fullPracticeResult.totalCount}）— 练习不计错，可继续练或关闭提词器正式考核`
          "
          :type="fullPracticeResult.passed ? 'success' : 'warning'"
          show-icon
          :closable="false"
          style="margin-bottom: 12px"
        />

        <div v-if="fullPracticeMissed.length > 0" class="rf-missed-summary">
          <div class="rf-missed-summary-head">
            <strong>
              漏讲要点速览（涉及 {{ fullPracticeMissed.length }} 句）：
            </strong>
            <el-button
              size="small"
              text
              type="primary"
              @click="showOnlyMissedInResult = !showOnlyMissedInResult"
            >
              {{
                showOnlyMissedInResult
                  ? `显示全部 (${fullPracticeResult.paragraphResults.length} 句)`
                  : `只看漏讲句 (${fullPracticeMissed.length})`
              }}
            </el-button>
          </div>
          <div class="rf-missed-summary-rows">
            <div v-for="m in fullPracticeMissed" :key="m.index" class="rf-missed-summary-row">
              <span class="rf-missed-loc">
                {{ formatParagraphLocation(m.index) }}：
              </span>
              <el-tag
                v-for="kw in m.missedKeywords"
                :key="kw"
                size="small"
                type="danger"
                effect="light"
              >
                漏讲：{{ kw }}
              </el-tag>
              <el-tag v-if="m.missedKeywords.length === 0" size="small" type="danger" effect="light">
                覆盖率 {{ Math.round(m.coverage * 100) }}%
              </el-tag>
            </div>
          </div>
        </div>

        <div class="rf-para-results">
          <div
            v-for="pr in displayedFullPracticeParagraphs"
            :key="pr.index"
            class="rf-para-result-card"
            :class="pr.passed ? 'is-ok' : 'is-miss'"
          >
            <div class="rf-para-result-tags">
              <strong>
                {{ formatParagraphLocation(pr.index) }}（{{ Math.round(pr.coverage * 100) }}%）：
              </strong>
              <el-tag v-for="kw in pr.matchedKeywords" :key="`m-${kw}`" size="small" type="success">
                {{ formatMatchedKwLabel(pr, kw) }}
              </el-tag>
              <el-tag v-for="kw in pr.missedKeywords" :key="`x-${kw}`" size="small" type="danger">
                漏讲：{{ kw }}
              </el-tag>
            </div>
            <div class="rf-para-ref"><strong>参考：</strong>{{ pr.text }}</div>
            <div
              v-if="fullPracticeResult.paragraphResults.length === 1 && userSpeech.trim()"
              class="rf-para-spoken"
            >
              <strong>口述：</strong>
              <span
                v-for="(seg, sIdx) in buildSpeechHighlight(userSpeech, pr.matchedKeywords)"
                :key="sIdx"
                :class="{ 'rf-hit-kw': seg.hit }"
              >{{ seg.text }}</span>
            </div>
          </div>
        </div>

        <div
          v-if="fullPracticeResult.paragraphResults.length > 1 && userSpeech.trim()"
          class="rf-user-speech"
        >
          <div class="rf-user-speech-label">你的完整口述：</div>
          <div class="rf-user-speech-text">
            <span
              v-for="(seg, sIdx) in buildSpeechHighlight(
                userSpeech,
                collectMatchedKeywords(fullPracticeResult),
              )"
              :key="sIdx"
              :class="{ 'rf-hit-kw': seg.hit }"
            >{{ seg.text }}</span>
          </div>
        </div>

        <div class="rf-chunk-next-bar">
          <el-button
            v-if="faultTransitionTargets.length > 0"
            type="warning"
            plain
            @click="startTransitionDrill(faultTransitionTargets)"
          >
            衔接闪练（{{ faultTransitionTargets.length }} 处断点）→
          </el-button>
          <el-button
            v-if="weakIndices.length > 0"
            type="warning"
            @click="startWeakDrillFromFull"
          >
            定向强化薄弱段（{{ weakIndices.length }} 句）→
          </el-button>
          <el-button type="primary" @click="startBlindOfficialExam">
            关闭提词器，清空开始脱稿正式考核 →
          </el-button>
          <el-button @click="retryFullPractice">继续提词练习（清空重讲）</el-button>
        </div>
      </div>

      <!-- Active input phase -->
      <template v-else>
        <div v-if="weakIndices.length > 0 && !userSpeech.trim()" class="rf-weak-banner">
          <span>
            {{
              historyWeakCount > 0
                ? `上次考核有 ${weakIndices.length} 句薄弱项，可先定向补强再脱稿`
                : `当前有 ${weakIndices.length} 句薄弱项待强化`
            }}
          </span>
          <div class="rf-weak-banner-actions">
            <el-button
              v-if="faultTransitionTargets.length > 0"
              size="small"
              type="primary"
              plain
              @click="startTransitionDrill(faultTransitionTargets)"
            >
              衔接闪练 ({{ faultTransitionTargets.length }}) →
            </el-button>
            <el-button size="small" type="warning" plain @click="startWeakDrillFromFull">
              只练薄弱段 ({{ weakIndices.length }}) →
            </el-button>
          </div>
        </div>
        <div
          v-else-if="historyOriginalWeakCount > 0 && weakIndices.length === 0 && !userSpeech.trim()"
          class="rf-weak-cleared-banner"
        >
          <span>
            上次考核的 {{ historyOriginalWeakCount }} 句薄弱项已完成分段补强，整篇脱稿提交后将同步清除历史薄弱标记
          </span>
        </div>

        <div v-if="cueMode === 'structure'" class="rf-cue-panel">
          <div class="rf-cue-head">
            <span>抽象结构提词（练习态：已讲全锚点的行会自动淡化）</span>
            <span v-if="!hasSavedCues" class="rf-cue-tip">
              可在编辑卡片时点「AI 智能拆解讲稿」自动生成模块与结构提词
            </span>
          </div>
          <div class="rf-cue-groups">
            <div v-for="(grp, gIdx) in fullStructureGroups" :key="gIdx" class="rf-cue-group">
              <div v-if="hasMultiSections" class="rf-cue-group-title">{{ grp.title }}</div>
              <div class="rf-cue-rows">
                <div
                  v-for="row in grp.rows"
                  :key="row.num"
                  class="rf-cue-row"
                  :class="{ 'is-done': fullCueDoneSet.has(row.absIdx) }"
                >
                  <span class="rf-cue-num">
                    {{ fullCueDoneSet.has(row.absIdx) ? '✓' : `${row.num}.` }}
                  </span>
                  <el-tag
                    v-for="(cue, idx) in row.cues"
                    :key="idx"
                    size="small"
                    :type="fullCueDoneSet.has(row.absIdx) ? 'success' : 'info'"
                    effect="light"
                  >
                    {{ cue }}
                  </el-tag>
                </div>
              </div>
            </div>
          </div>
        </div>

        <el-input
          v-model="userSpeech"
          type="textarea"
          :rows="6"
          :placeholder="
            cueMode === 'structure'
              ? '看着上方抽象结构提词练习口述（仅本地自测，熟练后请关闭提词器正式考核）'
              : '脱稿口述整篇内容（可点击下方「语音输入」，允许自然换词与省略“和”字，系统按必讲锚点覆盖率判定）'
          "
          :disabled="submitting"
        />

        <div class="rf-input-toolbar">
          <SpeechInputButton :disabled="submitting" @transcript="appendFullSpeech" />
          <el-button
            v-if="cueMode === 'structure'"
            type="warning"
            @click="runFullTeleprompterPractice"
          >
            提词自测（不更新 FSRS）
          </el-button>
          <el-button
            v-else
            type="primary"
            :loading="submitting"
            @click="submitOfficialBlindToServer(userSpeech)"
          >
            {{ practiceOnly ? '提交脱稿自测（不更新 FSRS）' : '提交脱稿正式考核' }}
          </el-button>
        </div>

        <!-- Anti-wandering 10s stall wakeup + 0-latency stingy cue bar -->
        <div v-if="activeStuckIndex !== null" class="rf-stall-nudge">
          <div class="rf-stall-nudge-top">
            <span class="rf-stall-nudge-text">
              已停顿 {{ stallSec }} 秒 · 卡在「<strong>{{ formatParagraphLocation(activeStuckIndex) }}</strong>」了吗？
            </span>
            <div class="rf-stall-nudge-actions">
              <el-button
                size="small"
                :type="stallRevealedLevel >= 1 ? 'primary' : 'default'"
                plain
                title="仅显示抽象逻辑维度，不剧透原文（最高封顶 Good）"
                @click="revealStallNudge(1)"
              >
                提示维度
              </el-button>
              <el-button
                size="small"
                :type="stallRevealedLevel >= 2 ? 'warning' : 'default'"
                plain
                title="仅露出开头 2 个字打破舌尖效应（最高封顶 Hard）"
                @click="revealStallNudge(2)"
              >
                露前 2 字
              </el-button>
              <el-button
                size="small"
                text
                :title="stallSoundEnabled ? '已开启轻提示音（点击静音）' : '已静音（点击开启轻提示音）'"
                @click="toggleStallSound"
              >
                {{ stallSoundEnabled ? '🔔' : '🔕' }}
              </el-button>
              <el-button size="small" text @click="dismissStallNudge">忽略</el-button>
            </div>
          </div>

          <div v-if="stallRevealedLevel > 0" class="rf-stall-nudge-reveal">
            <div v-if="stallRevealedLevel >= 1" class="rf-stall-reveal-row">
              <span class="rf-stall-reveal-label">逻辑维度：</span>
              <el-tag
                v-for="(cue, idx) in activeStuckCues"
                :key="idx"
                size="small"
                type="primary"
                effect="light"
              >
                {{ cue }}
              </el-tag>
            </div>
            <div v-if="stallRevealedLevel >= 2" class="rf-stall-reveal-row">
              <span class="rf-stall-reveal-label">开头接茬：</span>
              <span class="rf-stall-leading">{{ activeStuckLeadingChars }}</span>
            </div>
            <div class="rf-stall-cap-note">
              {{
                stallRevealedLevel >= 2
                  ? '已使用开头接茬（本次最高封顶 Hard），并已记入断层点以便考后衔接闪练'
                  : '已使用逻辑维度线索（本次最高封顶 Good），并已记入断层点以便考后衔接闪练'
              }}
            </div>
          </div>
        </div>

        <HintPanel
          v-if="cueMode === 'off'"
          :card-id="card.id"
          :current-input="userSpeech"
          :disabled="submitting"
          @update:hint-level="hintLevelUsed = Math.max(hintLevelUsed, $event)"
        />

        <el-alert
          v-if="submitError"
          :title="submitError"
          type="error"
          show-icon
          :closable="false"
          style="margin-top: 12px"
        />
      </template>
    </div>

    <!-- Official blind submission result -->
    <div v-else-if="judgeResult" class="rf-result-box">
      <el-alert
        :title="
          result.passed
            ? result.recorded
              ? `脱稿口述过关！要点覆盖率 ${Math.round(judgeResult.coverage * 100)}%（${judgeResult.matchedCount}/${judgeResult.totalCount}），排期已推进`
              : `脱稿口述过关！要点覆盖率 ${Math.round(judgeResult.coverage * 100)}%（${judgeResult.matchedCount}/${judgeResult.totalCount}）— 仅练习，未更新 FSRS 排期`
            : result.recorded
              ? `要点覆盖率 ${Math.round(judgeResult.coverage * 100)}%（${judgeResult.matchedCount}/${judgeResult.totalCount}），遗漏要点较多，已标记为重来 (Again)`
              : `要点覆盖率 ${Math.round(judgeResult.coverage * 100)}%（${judgeResult.matchedCount}/${judgeResult.totalCount}）— 仅练习，未计错`
        "
        :type="result.passed ? 'success' : 'error'"
        show-icon
        :closable="false"
        style="margin-bottom: 14px"
      />

      <div class="rf-result-actions-bar">
        <div v-if="result.rating && result.ratingReason" class="rf-rating-reason">
          <el-tag size="small" :type="result.rating === 4 ? 'primary' : result.rating === 3 ? 'success' : result.rating === 2 ? 'warning' : 'danger'" effect="light">
            自动评级：{{ RATING_LABELS[result.rating] }}
          </el-tag>
          <span>{{ result.ratingReason }}</span>
        </div>
        <div class="rf-result-actions-right">
          <el-button
            v-if="officialTransitionTargets.length > 0"
            size="small"
            type="warning"
            plain
            @click="startTransitionDrill(officialTransitionTargets, { fromOfficialResult: true })"
          >
            衔接闪练焊牢 {{ officialTransitionTargets.length }} 处断点
          </el-button>
          <el-button
            v-if="officialResultMissed.length === 0 && judgeResult.paragraphResults.length > 3"
            size="small"
            text
            type="primary"
            @click="showOfficialDetails = !showOfficialDetails"
          >
            {{
              showOfficialDetails
                ? '收起逐句明细'
                : `展开全部 ${judgeResult.paragraphResults.length} 句核对明细`
            }}
          </el-button>
          <el-button type="primary" size="small" @click="emit('completed', result)">
            {{ isSingleCard ? '完成本次复习' : '下一题' }}
          </el-button>
        </div>
      </div>

      <div v-if="officialResultMissed.length > 0" class="rf-missed-summary">
        <div class="rf-missed-summary-head">
          <strong>
            漏讲要点速览（涉及 {{ officialResultMissed.length }} 句）：
          </strong>
          <el-button
            size="small"
            text
            type="primary"
            @click="showOnlyMissedInResult = !showOnlyMissedInResult"
          >
            {{
              showOnlyMissedInResult
                ? `显示全部 (${judgeResult.paragraphResults.length} 句)`
                : `只看漏讲句 (${officialResultMissed.length})`
            }}
          </el-button>
        </div>
        <div class="rf-missed-summary-rows">
          <div v-for="m in officialResultMissed" :key="m.index" class="rf-missed-summary-row">
            <span class="rf-missed-loc">
              {{ formatParagraphLocation(m.index) }}：
            </span>
            <el-tag
              v-for="kw in m.missedKeywords"
              :key="kw"
              size="small"
              type="danger"
              effect="light"
            >
              漏讲：{{ kw }}
            </el-tag>
            <el-tag v-if="m.missedKeywords.length === 0" size="small" type="danger" effect="light">
              覆盖率 {{ Math.round(m.coverage * 100) }}%
            </el-tag>
          </div>
        </div>
      </div>

      <div v-if="showOfficialDetails" class="rf-para-results">
        <div
          v-for="pr in displayedOfficialParagraphs"
          :key="pr.index"
          class="rf-para-result-card"
          :class="pr.passed ? 'is-ok' : 'is-miss'"
        >
          <div class="rf-para-result-tags">
            <strong>
              {{ formatParagraphLocation(pr.index) }}（{{ Math.round(pr.coverage * 100) }}%）：
            </strong>
            <el-tag v-for="kw in pr.matchedKeywords" :key="`m-${kw}`" size="small" type="success">
              {{ formatMatchedKwLabel(pr, kw) }}
            </el-tag>
            <el-tag v-for="kw in pr.missedKeywords" :key="`x-${kw}`" size="small" type="danger">
              漏讲：{{ kw }}
            </el-tag>
          </div>
          <div class="rf-para-ref"><strong>参考：</strong>{{ pr.text }}</div>
          <div
            v-if="judgeResult.paragraphResults.length === 1 && userSpeech.trim()"
            class="rf-para-spoken"
          >
            <strong>口述：</strong>
            <span
              v-for="(seg, sIdx) in buildSpeechHighlight(userSpeech, pr.matchedKeywords)"
              :key="sIdx"
              :class="{ 'rf-hit-kw': seg.hit }"
            >{{ seg.text }}</span>
          </div>
        </div>
      </div>

      <div
        v-if="judgeResult.paragraphResults.length > 1 && userSpeech.trim()"
        class="rf-user-speech"
      >
        <div class="rf-user-speech-label">你的完整口述：</div>
        <div class="rf-user-speech-text">
          <span
            v-for="(seg, sIdx) in buildSpeechHighlight(
              userSpeech,
              collectMatchedKeywords(judgeResult),
            )"
            :key="sIdx"
            :class="{ 'rf-hit-kw': seg.hit }"
          >{{ seg.text }}</span>
        </div>
      </div>

      <div v-if="content.notes" class="rf-notes">
        <strong>备注：</strong>{{ content.notes }}
      </div>

      <div v-if="showOfficialDetails && judgeResult.paragraphResults.length > 3" class="rf-next-bar">
        <el-button type="primary" @click="emit('completed', result)">
          {{ isSingleCard ? '完成本次复习' : '下一题' }}
        </el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rf-prompt {
  font-size: 17px;
  font-weight: 600;
  margin-bottom: 14px;
  white-space: pre-wrap;
}

.rf-toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.rf-cue-toggle,
.rf-pace-box {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.rf-pace-box :deep(.el-button + .el-button) {
  margin-left: 0;
}

.rf-cue-label {
  font-size: 13px;
  color: var(--rf-text-muted);
}

.rf-chunk-box {
  padding: 14px;
  background: #f9fafb;
  border: 1px solid var(--rf-border);
  border-radius: 8px;
}

.rf-mastery-map {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--rf-border);
}

.rf-section-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.rf-section-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  font-size: 12px;
  color: #374151;
  background: #ffffff;
  border: 1px solid var(--rf-border);
  border-radius: 999px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.rf-section-tab:hover {
  border-color: #93c5fd;
  color: #1d4ed8;
}

.rf-section-tab.is-done {
  background: #f0fdf4;
  border-color: #bbf7d0;
  color: #15803d;
}

.rf-section-tab.is-verified {
  background: #dcfce7;
  border-color: #22c55e;
  color: #14532d;
  font-weight: 600;
}

.rf-section-tab.is-active {
  background: #eff6ff;
  border-color: #3b82f6;
  color: #1d4ed8;
  font-weight: 600;
}

.rf-section-count {
  font-size: 11px;
  opacity: 0.85;
}

.rf-section-weak-dot {
  padding: 0 5px;
  font-size: 11px;
  font-weight: 600;
  color: #dc2626;
  background: #fee2e2;
  border-radius: 999px;
}

.rf-para-map-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.rf-para-pills {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.rf-para-pill {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-width: 28px;
  height: 24px;
  padding: 0 7px;
  font-size: 12px;
  color: #4b5563;
  background: #ffffff;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.rf-para-pill:hover {
  border-color: #60a5fa;
}

.rf-para-pill.is-mastered {
  background: #ecfdf5;
  border-color: #6ee7b7;
  color: #047857;
}

.rf-para-pill.is-weak {
  background: #fef2f2;
  border-color: #fca5a5;
  color: #b91c1c;
  font-weight: 600;
}

.rf-para-pill.is-active {
  box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.35);
  border-color: #2563eb;
  font-weight: 600;
}

.rf-para-pill.is-in-range {
  box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.35);
  border-color: #16a34a;
  font-weight: 600;
}

.rf-para-pill.is-weak.is-in-range {
  box-shadow: 0 0 0 2px rgba(220, 38, 38, 0.25);
  border-color: #ef4444;
}

.rf-chunk-head-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.rf-pill-sec {
  font-size: 11px;
  opacity: 0.8;
}

.rf-pill-mark {
  font-size: 11px;
}

.rf-map-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rf-map-right :deep(.el-button + .el-button) {
  margin-left: 0;
}

.rf-mastery-stat {
  font-size: 12px;
  color: var(--rf-text-muted);
}

.rf-weak-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  padding: 8px 12px;
  font-size: 13px;
  color: #92400e;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 8px;
}

.rf-weak-cleared-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  padding: 8px 12px;
  font-size: 13px;
  color: #166534;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  border-radius: 8px;
}

.rf-weak-banner-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.rf-weak-banner-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.rf-post-result-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 12px;
  margin-bottom: 12px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  border-radius: 6px;
  font-size: 12px;
  color: #1e40af;
}

.rf-post-result-strip-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.rf-post-result-strip-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.rf-transition-trigger {
  margin-bottom: 12px;
  padding: 12px 14px;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 8px;
}

.rf-transition-trigger-label {
  font-size: 12px;
  color: #92400e;
  margin-bottom: 6px;
}

.rf-transition-prev-text {
  font-size: 14px;
  line-height: 1.7;
  color: #4b5563;
}

.rf-transition-tail {
  color: #111827;
  background: #fef3c7;
  padding: 1px 4px;
  border-radius: 4px;
}

.rf-transition-arrow {
  margin-top: 8px;
  font-size: 12px;
  font-weight: 600;
  color: #b45309;
}

.rf-stall-nudge {
  margin-top: 12px;
  padding: 10px 12px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  border-radius: 8px;
  animation: rf-nudge-fade 0.25s ease-out;
}

@keyframes rf-nudge-fade {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.rf-stall-nudge-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.rf-stall-nudge-text {
  font-size: 13px;
  color: #1e3a8a;
}

.rf-stall-nudge-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.rf-stall-nudge-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.rf-stall-nudge-reveal {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed #bfdbfe;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rf-stall-reveal-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 13px;
}

.rf-stall-reveal-label {
  color: #1e40af;
  font-weight: 600;
}

.rf-stall-leading {
  font-size: 14px;
  font-weight: 700;
  color: #92400e;
  background: #fef3c7;
  padding: 1px 8px;
  border-radius: 4px;
}

.rf-stall-cap-note {
  font-size: 12px;
  color: #4b5563;
}

.rf-cue-groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 280px;
  overflow-y: auto;
}

.rf-cue-group-title {
  font-size: 12px;
  font-weight: 600;
  color: #0c4a6e;
  margin-bottom: 4px;
}

.rf-chunk-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--rf-text-muted);
  margin-bottom: 10px;
}

.rf-chunk-note {
  font-size: 12px;
}

.rf-para-preview {
  padding: 12px 14px;
  background: #ffffff;
  border: 1px solid var(--rf-border);
  border-radius: 6px;
  line-height: 1.8;
  font-size: 15px;
  margin-bottom: 10px;
}

.rf-para-kws {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--rf-text-muted);
  margin-bottom: 12px;
}

.rf-chunk-actions,
.rf-chunk-next-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rf-chunk-next-bar {
  margin-top: 12px;
}

.rf-cue-panel {
  margin-bottom: 12px;
  padding: 10px 12px;
  background: #f0f9ff;
  border: 1px solid #bae6fd;
  border-radius: 8px;
}

.rf-cue-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  font-weight: 600;
  color: #0369a1;
  margin-bottom: 8px;
}

.rf-cue-tip {
  font-weight: 400;
  color: #0284c7;
}

.rf-cue-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rf-cue-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 13px;
  transition: opacity 0.15s ease;
}

.rf-cue-row.is-done {
  opacity: 0.42;
}

.rf-cue-num {
  color: #0369a1;
  font-weight: 600;
  min-width: 22px;
}

.rf-input-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
  flex-wrap: wrap;
}

.rf-para-results {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rf-user-speech {
  margin-top: 10px;
  padding: 10px 12px;
  background: #ffffff;
  border: 1px solid var(--rf-border);
  border-radius: 6px;
  font-size: 13px;
  line-height: 1.65;
}

.rf-user-speech-label {
  font-weight: 600;
  color: var(--rf-text-muted);
  margin-bottom: 4px;
}

.rf-user-speech-text {
  color: #1f2937;
  white-space: pre-wrap;
  word-break: break-word;
}

.rf-para-spoken {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed rgba(0, 0, 0, 0.08);
  font-size: 13px;
  color: #1f2937;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.rf-hit-kw {
  background: #dcfce7;
  color: #166534;
  border-radius: 3px;
  padding: 0 2px;
}

.rf-para-result-card {
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--rf-border);
  font-size: 14px;
}

.rf-para-result-card.is-ok {
  background: #f0f9eb;
  border-color: #c2e7b0;
}

.rf-para-result-card.is-miss {
  background: #fef0f0;
  border-color: #fbc4c4;
}

.rf-para-result-tags {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}

.rf-para-ref {
  font-size: 13px;
  color: #4b5563;
  line-height: 1.6;
}

.rf-notes {
  margin-top: 12px;
  padding: 10px 12px;
  background: #f9fafb;
  border-radius: 6px;
  font-size: 13px;
}

.rf-next-bar {
  margin-top: 16px;
  display: flex;
  justify-content: flex-end;
}

.rf-result-actions-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.rf-result-actions-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.rf-result-actions-right :deep(.el-button + .el-button) {
  margin-left: 0;
}

.rf-rating-reason {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--rf-text-muted);
}

.rf-missed-summary {
  margin-bottom: 12px;
  padding: 10px 12px;
  background: #fef2f2;
  border: 1px solid #fecaca;
  border-radius: 8px;
  font-size: 13px;
}

.rf-missed-summary-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: #991b1b;
  margin-bottom: 6px;
}

.rf-missed-summary-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rf-missed-summary-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.rf-missed-loc {
  font-weight: 600;
  color: #7f1d1d;
}

.rf-peek-content {
  max-height: 280px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 14px;
  line-height: 1.7;
  color: #1f2937;
}

.rf-peek-para {
  display: flex;
  gap: 6px;
  white-space: pre-wrap;
  transition: opacity 0.15s ease;
}

.rf-peek-para.is-done {
  opacity: 0.42;
}

.rf-peek-num {
  color: var(--rf-text-muted);
  font-weight: 600;
  flex-shrink: 0;
}

@media (max-width: 640px) {
  .rf-prompt {
    font-size: 16px;
    margin-bottom: 10px;
  }

  .rf-toolbar-row {
    gap: 8px;
  }

  .rf-section-tab {
    padding: 6px 12px;
    font-size: 13px;
  }

  .rf-para-pill {
    min-width: 34px;
    height: 34px;
    font-size: 13px;
  }

  .rf-input-toolbar {
    flex-direction: column;
    align-items: stretch;
  }

  .rf-chunk-actions,
  .rf-weak-banner-actions,
  .rf-result-actions-right,
  .rf-stall-nudge-actions {
    width: 100%;
    justify-content: flex-end;
  }

  .rf-chunk-box {
    padding: 10px;
  }
}
</style>
