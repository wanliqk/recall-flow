<script setup lang="ts">
import {
  judgeSpeechAnswer,
  normalizeChineseNumerals,
  normalizeExactText,
  type CardDto,
  type SpeechContent,
  type SpeechJudgeResult,
  type SubmitReviewResponse,
} from '@recall-flow/shared';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ApiClientError } from '@/api/client';
import { submitReview } from '@/api/decks';
import HintPanel from '@/components/review/HintPanel.vue';
import SpeechInputButton from '@/components/SpeechInputButton.vue';

const props = defineProps<{
  card: CardDto;
  practiceOnly?: boolean;
}>();

const emit = defineEmits<{
  (e: 'completed', res: SubmitReviewResponse): void;
}>();

const content = computed(() => props.card.content as SpeechContent);
const paragraphs = computed(() => content.value.paragraphs ?? []);
const keywords = computed(() => content.value.keywords ?? []);
const cues = computed(() => content.value.cues ?? []);
const targetSec = computed(() => content.value.targetDurationSec ?? 60);

type SubMode = 'full' | 'chunked';
type CueMode = 'off' | 'structure';
type ChunkStage = 'preview' | 'practice_current' | 'practice_cumulative';

const subMode = ref<SubMode>('full');
const cueMode = ref<CueMode>('off');
const chunkIndex = ref(0);
const chunkStage = ref<ChunkStage>('preview');
const chunkSpeechText = ref('');
const chunkJudgeResult = ref<SpeechJudgeResult | null>(null);
const peekVisible = ref(false);

const userSpeech = ref('');
const fullPracticeResult = ref<SpeechJudgeResult | null>(null);
const hintLevelUsed = ref(0);
const submitting = ref(false);
const submitError = ref('');
const result = ref<SubmitReviewResponse | null>(null);
const startedAt = ref(Date.now());

// Non-blocking pacing stopwatch
const elapsedSec = ref(0);
const timerActive = ref(false);
let stopwatchId: ReturnType<typeof setInterval> | null = null;

function stopStopwatch() {
  if (stopwatchId !== null) {
    clearInterval(stopwatchId);
    stopwatchId = null;
  }
  timerActive.value = false;
}

function toggleStopwatch() {
  if (timerActive.value) {
    stopStopwatch();
    return;
  }
  timerActive.value = true;
  stopwatchId = setInterval(() => {
    elapsedSec.value += 1;
  }, 1000);
}

function resetStopwatch() {
  stopStopwatch();
  elapsedSec.value = 0;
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
  for (const kwNorm of normKeywords) {
    let from = 0;
    while (from < normStr.length) {
      const idx = normStr.indexOf(kwNorm, from);
      if (idx === -1) break;
      const rawStart = spans[idx]![0];
      const rawEnd = spans[idx + kwNorm.length - 1]![1];
      for (let p = rawStart; p < rawEnd; p++) {
        hitMask[p] = true;
      }
      from = idx + kwNorm.length;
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

const hasSavedCues = computed(() => cues.value.some((row) => row.length > 0));

const judgeResult = computed(
  () => (result.value?.judgeResult as SpeechJudgeResult | undefined) ?? null,
);

const chunkTargetParagraphs = computed(() => {
  if (chunkStage.value === 'practice_cumulative') {
    return paragraphs.value.slice(0, chunkIndex.value + 1);
  }
  const single = paragraphs.value[chunkIndex.value];
  return single ? [single] : [];
});

const chunkTargetKeywords = computed(() => {
  if (chunkStage.value === 'practice_cumulative') {
    return keywords.value.slice(0, chunkIndex.value + 1);
  }
  return [keywords.value[chunkIndex.value] ?? []];
});

const isCoveringAllParagraphs = computed(
  () => chunkTargetParagraphs.value.length === paragraphs.value.length,
);

const chunkPeekRows = computed(() => {
  const startNum = chunkStage.value === 'practice_current' ? chunkIndex.value + 1 : 1;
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
  const rows: Array<{ num: number; cues: string[]; fallback: boolean }> = [];
  for (let offset = 0; offset < count; offset++) {
    const absIdx = startIdx + offset;
    const saved = cues.value[absIdx] ?? [];
    if (saved.length > 0) {
      rows.push({ num: absIdx + 1, cues: saved, fallback: false });
    } else {
      const kwCount = (keywords.value[absIdx] ?? []).length;
      rows.push({
        num: absIdx + 1,
        cues: [kwCount > 0 ? `第 ${absIdx + 1} 段（需覆盖 ${kwCount} 个核心要点）` : `第 ${absIdx + 1} 段`],
        fallback: true,
      });
    }
  }
  return rows;
}

const fullStructureRows = computed(() => buildStructureRows(0, paragraphs.value.length));
const chunkStructureRows = computed(() => {
  const start = chunkStage.value === 'practice_current' ? chunkIndex.value : 0;
  return buildStructureRows(start, chunkTargetParagraphs.value.length);
});

function resetChunk() {
  chunkStage.value = 'preview';
  chunkSpeechText.value = '';
  chunkJudgeResult.value = null;
  peekVisible.value = false;
}

function resetState() {
  resetStopwatch();
  subMode.value = 'full';
  cueMode.value = 'off';
  chunkIndex.value = 0;
  resetChunk();
  userSpeech.value = '';
  fullPracticeResult.value = null;
  hintLevelUsed.value = 0;
  submitError.value = '';
  result.value = null;
  startedAt.value = Date.now();
}

watch(() => props.card.id, resetState, { immediate: true });

watch(subMode, () => {
  chunkIndex.value = 0;
  resetChunk();
  fullPracticeResult.value = null;
});

watch(cueMode, () => {
  // Switching between teleprompter practice and blind exam resets in-progress practice result
  fullPracticeResult.value = null;
});

onBeforeUnmount(stopStopwatch);

function appendFullSpeech(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  userSpeech.value = userSpeech.value ? `${userSpeech.value} ${trimmed}` : trimmed;
}

function appendChunkSpeech(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  chunkSpeechText.value = chunkSpeechText.value ? `${chunkSpeechText.value} ${trimmed}` : trimmed;
}

function startChunkPractice(stage: 'practice_current' | 'practice_cumulative') {
  chunkStage.value = stage;
  chunkSpeechText.value = '';
  chunkJudgeResult.value = null;
}

function checkChunkSpeech() {
  // Chunk snowball practice requires 100% anchor coverage before advancing
  chunkJudgeResult.value = judgeSpeechAnswer(
    chunkTargetParagraphs.value,
    chunkTargetKeywords.value,
    chunkSpeechText.value,
    { passThreshold: 1 },
  );
}

function retryChunkBlind() {
  chunkSpeechText.value = '';
  chunkJudgeResult.value = null;
}

function goNextChunk() {
  if (chunkIndex.value < paragraphs.value.length - 1) {
    chunkIndex.value += 1;
    resetChunk();
  }
}

function goPrevChunk() {
  if (chunkIndex.value > 0) {
    chunkIndex.value -= 1;
    resetChunk();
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
  fullPracticeResult.value = judgeSpeechAnswer(paragraphs.value, keywords.value, userSpeech.value);
}

function retryFullPractice() {
  userSpeech.value = '';
  fullPracticeResult.value = null;
  resetStopwatch();
}

function startBlindOfficialExam() {
  cueMode.value = 'off';
  subMode.value = 'full';
  userSpeech.value = '';
  fullPracticeResult.value = null;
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
  try {
    const res = await submitReview({
      cardId: props.card.id,
      mode: 'speech',
      userSpeech: text,
      durationMs: elapsedSec.value > 0 ? elapsedSec.value * 1000 : Date.now() - startedAt.value,
      hintLevelUsed: hintLevelUsed.value,
      ...(props.practiceOnly ? { practiceOnly: true } : {}),
    });
    result.value = res;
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
</script>

<template>
  <div class="rf-study-box">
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
        <el-tag :type="elapsedSec > targetSec ? 'warning' : 'info'" size="small" effect="plain">
          用时 {{ formatClock(elapsedSec) }} / 目标 {{ formatClock(targetSec) }}
        </el-tag>
        <el-button size="small" text @click="toggleStopwatch">
          {{ timerActive ? '暂停' : '计时' }}
        </el-button>
        <el-button v-if="elapsedSec > 0" size="small" text @click="resetStopwatch">重置</el-button>
      </div>
    </div>

    <!-- Chunked snowball speech practice -->
    <div v-if="subMode === 'chunked' && !result" class="rf-chunk-box">
      <div class="rf-chunk-head">
        <span>第 {{ chunkIndex + 1 }} / {{ paragraphs.length }} 段</span>
        <span class="rf-chunk-note">
          {{
            cueMode === 'structure'
              ? '当前为结构提词练习，全篇通关后需关闭提词器再脱稿提交 FSRS'
              : '脱稿滚雪球：允许自然换词表达，讲全核心锚点即可'
          }}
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
            口述本段
          </el-button>
          <el-button
            v-if="chunkIndex > 0"
            size="small"
            type="success"
            plain
            @click="startChunkPractice('practice_cumulative')"
          >
            滚雪球累计口述（第 1–{{ chunkIndex + 1 }} 段）
          </el-button>
          <el-button
            v-if="chunkIndex < paragraphs.length - 1"
            size="small"
            text
            @click="goNextChunk"
          >
            跳过看下一段
          </el-button>
        </div>
      </template>

      <template v-else-if="!chunkJudgeResult">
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
          :rows="4"
          placeholder="点击左下角「语音输入」直接开口讲，无需手动换行，说完可微调再核对要点"
        />

        <div class="rf-input-toolbar">
          <SpeechInputButton @transcript="appendChunkSpeech" />
          <div class="rf-chunk-actions">
            <el-popover
              placement="top"
              trigger="hover"
              :width="400"
              popper-class="rf-peek-popover"
              @show="peekVisible = true"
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
            chunkJudgeResult.passed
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
              <strong>第 {{ (chunkStage === 'practice_current' ? chunkIndex : 0) + pr.index + 1 }} 段：</strong>
              <el-tag
                v-for="kw in pr.matchedKeywords"
                :key="`m-${kw}`"
                size="small"
                type="success"
              >
                ✓ {{ kw }}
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
            隐藏参考，清空重新口述
          </el-button>
          <el-button size="small" @click="resetChunk">回到本段原文</el-button>
        </div>
        <div v-else class="rf-chunk-next-bar">
          <el-button
            v-if="chunkStage === 'practice_current' && chunkIndex > 0"
            type="success"
            size="small"
            @click="startChunkPractice('practice_cumulative')"
          >
            滚雪球：累计口述第 1–{{ chunkIndex + 1 }} 段
          </el-button>
          <el-button
            v-if="chunkIndex < paragraphs.length - 1"
            type="primary"
            size="small"
            @click="goNextChunk"
          >
            进入下一段（第 {{ chunkIndex + 2 }}/{{ paragraphs.length }} 段）→
          </el-button>
          <!-- Hard isolation: only allow direct FSRS submit when teleprompter is OFF -->
          <el-button
            v-if="isCoveringAllParagraphs && cueMode === 'off'"
            type="success"
            size="small"
            :loading="submitting"
            @click="submitBlindChunkPassedToFsrs"
          >
            全篇脱稿已过关，直接提交更新 FSRS 排期
          </el-button>
          <el-button
            v-else-if="isCoveringAllParagraphs && cueMode === 'structure'"
            type="primary"
            size="small"
            @click="startBlindOfficialExam"
          >
            练习已熟！关闭提词器，开始脱稿正式考核 →
          </el-button>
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

        <div class="rf-para-results">
          <div
            v-for="pr in fullPracticeResult.paragraphResults"
            :key="pr.index"
            class="rf-para-result-card"
            :class="pr.passed ? 'is-ok' : 'is-miss'"
          >
            <div class="rf-para-result-tags">
              <strong>第 {{ pr.index + 1 }} 段（{{ Math.round(pr.coverage * 100) }}%）：</strong>
              <el-tag v-for="kw in pr.matchedKeywords" :key="`m-${kw}`" size="small" type="success">
                ✓ {{ kw }}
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
          <el-button type="primary" @click="startBlindOfficialExam">
            关闭提词器，清空开始脱稿正式考核 →
          </el-button>
          <el-button @click="retryFullPractice">继续提词练习（清空重讲）</el-button>
        </div>
      </div>

      <!-- Active input phase -->
      <template v-else>
        <div v-if="cueMode === 'structure'" class="rf-cue-panel">
          <div class="rf-cue-head">
            <span>抽象结构提词（练习态：仅做本地要点自测，不更新 FSRS 排期）</span>
            <span v-if="!hasSavedCues" class="rf-cue-tip">
              可在编辑卡片时点「AI 提取提词与锚点」生成更细结构提示
            </span>
          </div>
          <div class="rf-cue-rows">
            <div v-for="row in fullStructureRows" :key="row.num" class="rf-cue-row">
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
            提交脱稿正式考核
          </el-button>
        </div>

        <HintPanel
          v-if="cueMode === 'off'"
          :card-id="card.id"
          :current-input="userSpeech"
          :disabled="submitting"
          @update:hint-level="hintLevelUsed = $event"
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

      <div class="rf-para-results">
        <div
          v-for="pr in judgeResult.paragraphResults"
          :key="pr.index"
          class="rf-para-result-card"
          :class="pr.passed ? 'is-ok' : 'is-miss'"
        >
          <div class="rf-para-result-tags">
            <strong>第 {{ pr.index + 1 }} 段（{{ Math.round(pr.coverage * 100) }}%）：</strong>
            <el-tag v-for="kw in pr.matchedKeywords" :key="`m-${kw}`" size="small" type="success">
              ✓ {{ kw }}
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

      <div class="rf-next-bar">
        <el-button type="primary" @click="emit('completed', result)">下一题</el-button>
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
</style>
