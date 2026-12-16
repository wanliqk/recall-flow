<script setup lang="ts">
import {
  judgeSpeechAnswer,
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
}>();

const emit = defineEmits<{
  (e: 'completed', res: SubmitReviewResponse): void;
}>();

const content = computed(() => props.card.content as SpeechContent);
const paragraphs = computed(() => content.value.paragraphs ?? []);
const keywords = computed(() => content.value.keywords ?? []);
const targetSec = computed(() => content.value.targetDurationSec ?? 60);

type SubMode = 'full' | 'chunked';
type CueLevel = 'off' | 'first' | 'full';
type ChunkStage = 'preview' | 'practice_current' | 'practice_cumulative';

const subMode = ref<SubMode>('full');
const cueLevel = ref<CueLevel>('full');
const chunkIndex = ref(0);
const chunkStage = ref<ChunkStage>('preview');
const chunkSpeechText = ref('');
const chunkJudgeResult = ref<SpeechJudgeResult | null>(null);

const userSpeech = ref('');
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

const hasSavedKeywords = computed(() =>
  keywords.value.some((row) => row.length > 0),
);

const effectiveHintLevel = computed(() => {
  const cueHint = cueLevel.value === 'full' ? 2 : cueLevel.value === 'first' ? 1 : 0;
  return Math.max(hintLevelUsed.value, cueHint);
});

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

function buildCueRows(startIdx: number, paraSlice: string[], kwSlice: string[][]) {
  return paraSlice.map((para, offset) => {
    const absIdx = startIdx + offset;
    const saved = kwSlice[offset] ?? [];
    if (saved.length > 0) {
      const cues = cueLevel.value === 'first' ? saved.slice(0, 1) : saved;
      return { num: absIdx + 1, cues };
    }
    const clean = para.trim();
    const fallback = clean.slice(0, Math.min(4, clean.length)) + (clean.length > 4 ? '…' : '');
    return { num: absIdx + 1, cues: [fallback] };
  });
}

const fullCueRows = computed(() => buildCueRows(0, paragraphs.value, keywords.value));
const chunkCueRows = computed(() => {
  const start = chunkStage.value === 'practice_current' ? chunkIndex.value : 0;
  return buildCueRows(start, chunkTargetParagraphs.value, chunkTargetKeywords.value);
});

function resetChunk() {
  chunkStage.value = 'preview';
  chunkSpeechText.value = '';
  chunkJudgeResult.value = null;
}

function resetState() {
  resetStopwatch();
  subMode.value = 'full';
  cueLevel.value = hasSavedKeywords.value ? 'off' : 'off';
  chunkIndex.value = 0;
  resetChunk();
  userSpeech.value = '';
  hintLevelUsed.value = 0;
  submitError.value = '';
  result.value = null;
  startedAt.value = Date.now();
}

watch(() => props.card.id, resetState, { immediate: true });

watch(subMode, () => {
  chunkIndex.value = 0;
  resetChunk();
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
  chunkJudgeResult.value = judgeSpeechAnswer(
    chunkTargetParagraphs.value,
    chunkTargetKeywords.value,
    chunkSpeechText.value,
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

async function submitToServer(text: string) {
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
      hintLevelUsed: effectiveHintLevel.value,
    });
    result.value = res;
  } catch (err) {
    submitError.value =
      err instanceof ApiClientError ? err.message : '提交失败，你的口述内容已保留，请重试';
  } finally {
    submitting.value = false;
  }
}

function submitChunkPassedToFsrs() {
  userSpeech.value = chunkSpeechText.value;
  subMode.value = 'full';
  void submitToServer(chunkSpeechText.value);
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
        <el-radio-group v-model="cueLevel" size="small" :disabled="Boolean(result)">
          <el-radio-button value="off">脱稿</el-radio-button>
          <el-radio-button value="first">首词</el-radio-button>
          <el-radio-button value="full">完整骨架</el-radio-button>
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
        <span class="rf-chunk-note">允许自然换词表达，只需讲全本段关键锚点</span>
      </div>

      <template v-if="chunkStage === 'preview'">
        <div class="rf-para-preview">{{ paragraphs[chunkIndex] }}</div>
        <div v-if="(keywords[chunkIndex] ?? []).length > 0" class="rf-para-kws">
          <span>必讲锚点：</span>
          <el-tag
            v-for="(kw, idx) in keywords[chunkIndex]"
            :key="idx"
            size="small"
            type="warning"
            effect="light"
          >
            {{ kw }}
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
        <div v-if="cueLevel !== 'off'" class="rf-cue-panel">
          <div class="rf-cue-head">
            <span>{{ cueLevel === 'full' ? '提词骨架（看着关键词自然讲出）' : '首词提词' }}</span>
          </div>
          <div class="rf-cue-rows">
            <div v-for="row in chunkCueRows" :key="row.num" class="rf-cue-row">
              <span class="rf-cue-num">{{ row.num }}.</span>
              <el-tag
                v-for="(kw, idx) in row.cues"
                :key="idx"
                size="small"
                type="warning"
                effect="light"
              >
                {{ kw }}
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
            <el-button size="small" @click="resetChunk">看一眼原文</el-button>
            <el-button size="small" type="primary" @click="checkChunkSpeech">核对要点</el-button>
          </div>
        </div>
      </template>

      <div v-else class="rf-chunk-feedback">
        <el-alert
          :title="
            chunkJudgeResult.passed
              ? `要点覆盖 ${Math.round(chunkJudgeResult.coverage * 100)}%（${chunkJudgeResult.matchedCount}/${chunkJudgeResult.totalCount}），本阶段通过！`
              : `要点覆盖 ${Math.round(chunkJudgeResult.coverage * 100)}%（${chunkJudgeResult.matchedCount}/${chunkJudgeResult.totalCount}），请记住漏讲锚点后隐藏原文重讲`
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
            <div class="rf-para-ref">参考：{{ pr.text }}</div>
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
          <el-button
            v-if="isCoveringAllParagraphs"
            type="success"
            size="small"
            :loading="submitting"
            @click="submitChunkPassedToFsrs"
          >
            全篇要点已过关，直接提交更新 FSRS 排期
          </el-button>
        </div>
      </div>
    </div>

    <!-- Full speech official recall -->
    <div v-else-if="!result">
      <div v-if="cueLevel !== 'off'" class="rf-cue-panel">
        <div class="rf-cue-head">
          <span>
            {{
              cueLevel === 'full'
                ? '提词骨架（开启完整骨架提交，通过后最高计为 Hard）'
                : '首词提词（开启首词提交，通过后最高计为 Good）'
            }}
          </span>
          <span v-if="!hasSavedKeywords" class="rf-cue-tip">
            建议在编辑卡片时点击「AI 提取关键词」获得更精准的提词锚点
          </span>
        </div>
        <div class="rf-cue-rows">
          <div v-for="row in fullCueRows" :key="row.num" class="rf-cue-row">
            <span class="rf-cue-num">{{ row.num }}.</span>
            <el-tag
              v-for="(kw, idx) in row.cues"
              :key="idx"
              size="small"
              type="warning"
              effect="light"
            >
              {{ kw }}
            </el-tag>
          </div>
        </div>
      </div>

      <el-input
        v-model="userSpeech"
        type="textarea"
        :rows="6"
        placeholder="用自己的话流畅口述整篇内容（可点击下方「语音输入」，无需逐字死背“和/另外”等连接词，系统按核心锚点覆盖率判定）"
        :disabled="submitting"
      />

      <div class="rf-input-toolbar">
        <SpeechInputButton :disabled="submitting" @transcript="appendFullSpeech" />
        <el-button type="primary" :loading="submitting" @click="submitToServer(userSpeech)">
          提交要点判定
        </el-button>
      </div>

      <HintPanel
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
    </div>

    <!-- Official submission result -->
    <div v-else-if="judgeResult" class="rf-result-box">
      <el-alert
        :title="
          result.passed
            ? `口述过关！要点覆盖率 ${Math.round(judgeResult.coverage * 100)}%（${judgeResult.matchedCount}/${judgeResult.totalCount}），排期已推进`
            : `要点覆盖率 ${Math.round(judgeResult.coverage * 100)}%（${judgeResult.matchedCount}/${judgeResult.totalCount}），遗漏要点较多，已标记为重来 (Again)`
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
          <div class="rf-para-ref">参考讲稿：{{ pr.text }}</div>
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
  background: #fffbeb;
  border: 1px solid #fde68a;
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
  color: #92400e;
  margin-bottom: 8px;
}

.rf-cue-tip {
  font-weight: 400;
  color: #b45309;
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
  color: #92400e;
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
</style>
