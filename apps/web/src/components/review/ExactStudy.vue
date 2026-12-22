<script setup lang="ts">
import {
  judgeExactAnswer,
  type CardDto,
  type ExactContent,
  type ExactJudgeResult,
  type ReviewContext,
  type SubmitReviewResponse,
} from '@recall-flow/shared';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ApiClientError } from '@/api/client';
import { RATING_LABELS, submitReview } from '@/api/decks';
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
  reviewContext?: ReviewContext;
}>();

const emit = defineEmits<{
  (e: 'completed', res: SubmitReviewResponse): void;
}>();

const content = computed(() => props.card.content as ExactContent);

type StudyPhase = 'direct' | 'chunked' | 'timed';
type ChunkStage = 'preview' | 'practice_current' | 'practice_cumulative';
type CueLevel = 'off' | 'first' | 'full';

const studyRoot = ref<HTMLElement | null>(null);
const studyMode = ref<StudyPhase>('direct');
const cueLevel = ref<CueLevel>('off');
const chunkSize = ref(2);
const chunkIndex = ref(0);
const chunkStage = ref<ChunkStage>('preview');
const chunkUserText = ref('');
const chunkJudgeResult = ref<ExactJudgeResult | null>(null);
const peekVisible = ref(false);
const peekCount = ref(0);
const warmedUpWithChunks = ref(false);
const inRecallStage = ref(true);

const timerLimitSec = ref(60);
const timerRemaining = ref(60);
const timerRunning = ref(false);
let timerId: ReturnType<typeof setInterval> | null = null;

const userText = ref('');
const hintLevelUsed = ref(0);
const submitting = ref(false);
const submitError = ref('');
const result = ref<SubmitReviewResponse | null>(null);
const startedAt = ref(Date.now());

const chunks = computed(() => {
  const items = content.value.items ?? [];
  const size = Math.max(1, chunkSize.value);
  const out: string[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
});

const currentChunkStartIndex = computed(() => chunkIndex.value * Math.max(1, chunkSize.value));

const cumulativeEndCount = computed(() =>
  Math.min(content.value.items.length, (chunkIndex.value + 1) * Math.max(1, chunkSize.value)),
);

const chunkPracticeTargetItems = computed(() => {
  if (chunkStage.value === 'practice_cumulative') {
    return content.value.items.slice(0, cumulativeEndCount.value);
  }
  return chunks.value[chunkIndex.value] ?? [];
});

const isCoveringAllItems = computed(
  () => chunkPracticeTargetItems.value.length === content.value.items.length,
);

const chunkPeekItems = computed(() => {
  const text = chunkUserText.value.trim();
  if (!peekVisible.value || !text) {
    return chunkPracticeTargetItems.value.map((item) => ({
      text: item,
      done: false,
    }));
  }
  const preview = judgeExactAnswer(
    chunkPracticeTargetItems.value,
    text,
    content.value.ordered,
  );
  return chunkPracticeTargetItems.value.map((item, idx) => ({
    text: item,
    done: Boolean(preview.itemResults[idx]?.matched),
  }));
});

const judgeResult = computed(
  () => (result.value?.judgeResult as ExactJudgeResult | undefined) ?? null,
);

const hasSavedKeywords = computed(() =>
  Boolean(content.value.keywords?.some((row) => row.length > 0)),
);

const effectiveHintLevel = computed(() => {
  const cueHint = cueLevel.value === 'full' ? 2 : cueLevel.value === 'first' ? 1 : 0;
  return Math.max(hintLevelUsed.value, cueHint);
});

function buildCueRows(startIdx: number, itemsSlice: string[]) {
  return itemsSlice.map((item, offset) => {
    const absIndex = startIdx + offset;
    const saved = content.value.keywords?.[absIndex] ?? [];
    if (saved.length > 0) {
      const cues = cueLevel.value === 'first' ? saved.slice(0, 1) : saved;
      return { lineNum: absIndex + 1, cues, fallback: false };
    }
    const clean = item.trim();
    const fallbackCue = clean.slice(0, Math.min(3, clean.length)) + (clean.length > 3 ? '…' : '');
    return { lineNum: absIndex + 1, cues: [fallbackCue], fallback: true };
  });
}

const fullCueRows = computed(() => buildCueRows(0, content.value.items ?? []));

const chunkCueRows = computed(() => {
  const start = chunkStage.value === 'practice_current' ? currentChunkStartIndex.value : 0;
  return buildCueRows(start, chunkPracticeTargetItems.value);
});

function pickDefaultChunkSize(): number {
  const items = content.value.items ?? [];
  if (items.length === 0) return 1;
  const avgLen = items.reduce((sum, s) => sum + s.length, 0) / items.length;
  // Long paragraphs default to 1 line per chunk so working memory isn't overloaded
  return avgLen >= 30 ? 1 : 2;
}

function clearTimer() {
  if (timerId !== null) {
    clearInterval(timerId);
    timerId = null;
  }
  timerRunning.value = false;
}

function startTimedRecall() {
  clearTimer();
  timerRemaining.value = timerLimitSec.value;
  timerRunning.value = true;
  inRecallStage.value = true;
  startedAt.value = Date.now();
  timerId = setInterval(() => {
    if (timerRemaining.value <= 1) {
      timerRemaining.value = 0;
      clearTimer();
    } else {
      timerRemaining.value -= 1;
    }
  }, 1000);
}

function resetChunkPractice() {
  chunkStage.value = 'preview';
  chunkUserText.value = '';
  chunkJudgeResult.value = null;
  peekVisible.value = false;
}

function resetState() {
  clearTimer();
  studyMode.value = 'direct';
  cueLevel.value = 'off';
  chunkSize.value = pickDefaultChunkSize();
  chunkIndex.value = 0;
  resetChunkPractice();
  inRecallStage.value = true;
  timerRemaining.value = timerLimitSec.value;
  userText.value = '';
  hintLevelUsed.value = 0;
  peekCount.value = 0;
  warmedUpWithChunks.value = false;
  submitError.value = '';
  result.value = null;
  startedAt.value = Date.now();
}

watch(() => props.card.id, resetState, { immediate: true });

watch(studyMode, (mode) => {
  clearTimer();
  if (mode === 'chunked') {
    chunkIndex.value = 0;
    resetChunkPractice();
    inRecallStage.value = false;
  } else if (mode === 'timed') {
    timerRemaining.value = timerLimitSec.value;
    inRecallStage.value = false;
  } else {
    inRecallStage.value = true;
  }
});

onBeforeUnmount(clearTimer);

function onChunkSizeChange() {
  chunkIndex.value = 0;
  resetChunkPractice();
}

function startChunkPractice(stage: 'practice_current' | 'practice_cumulative') {
  warmedUpWithChunks.value = true;
  chunkStage.value = stage;
  chunkUserText.value = '';
  chunkJudgeResult.value = null;
}

function onPeekShow() {
  peekVisible.value = true;
  peekCount.value += 1;
}

function retryChunkBlindRecall() {
  chunkUserText.value = '';
  chunkJudgeResult.value = null;
}

function checkChunkPractice() {
  chunkJudgeResult.value = judgeExactAnswer(
    chunkPracticeTargetItems.value,
    chunkUserText.value,
    content.value.ordered,
  );
}

function goToNextChunk() {
  if (chunkIndex.value < chunks.value.length - 1) {
    chunkIndex.value += 1;
    resetChunkPractice();
  }
}

function goToPrevChunk() {
  if (chunkIndex.value > 0) {
    chunkIndex.value -= 1;
    resetChunkPractice();
  }
}

function enterFullOfficialRecall() {
  inRecallStage.value = true;
  userText.value = '';
  submitError.value = '';
  startedAt.value = Date.now();
}

function appendSpeech(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  userText.value = userText.value ? `${userText.value}\n${trimmed}` : trimmed;
}

function appendChunkSpeech(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  chunkUserText.value = chunkUserText.value ? `${chunkUserText.value}\n${trimmed}` : trimmed;
}

async function submitTextToServer(textToSubmit: string) {
  if (!textToSubmit.trim()) {
    submitError.value = '请输入你的回忆内容后再提交';
    return;
  }
  clearTimer();
  submitError.value = '';
  submitting.value = true;
  try {
    const res = await submitReview({
      cardId: props.card.id,
      mode: 'exact',
      userText: textToSubmit,
      durationMs: Date.now() - startedAt.value,
      hintLevelUsed: effectiveHintLevel.value,
      ...(props.practiceOnly ? { practiceOnly: true } : {}),
      context: {
        ...props.reviewContext,
        queueSource: props.reviewContext?.queueSource ?? 'mixed',
        usedTimedPressure: studyMode.value === 'timed',
        peekCount: peekCount.value,
        warmedUpWithChunks: warmedUpWithChunks.value,
      },
    });
    result.value = res;
  } catch (err) {
    submitError.value =
      err instanceof ApiClientError ? err.message : '提交失败，你的答案已保留，请重试';
  } finally {
    submitting.value = false;
  }
}

function onSubmit() {
  void submitTextToServer(userText.value);
}

function submitPassedCumulativeToFsrs() {
  userText.value = chunkUserText.value;
  inRecallStage.value = true;
  void submitTextToServer(chunkUserText.value);
}

function diffTokenTitle(type: 'equal' | 'missing' | 'extra'): string {
  if (type === 'equal') return '正确命中';
  if (type === 'missing') return '漏掉的字（标准答案中有，你的作答缺失）';
  return '多写或写错的字（标准答案中没有）';
}

watch(
  [() => props.card.id, studyMode, inRecallStage, chunkStage, chunkJudgeResult, result],
  () => {
    const inActiveInput =
      !result.value &&
      (inRecallStage.value ||
        (studyMode.value === 'chunked' && chunkStage.value !== 'preview' && !chunkJudgeResult.value));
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
    if (result.value) {
      emit('completed', result.value);
      return;
    }
    if (studyMode.value === 'chunked' && !inRecallStage.value) {
      if (chunkStage.value !== 'preview' && !chunkJudgeResult.value) {
        checkChunkPractice();
      }
      return;
    }
    if (inRecallStage.value && !submitting.value) {
      onSubmit();
    }
  },
  onPrimaryAction() {
    if (result.value) {
      emit('completed', result.value);
      return;
    }
    if (studyMode.value === 'timed' && !inRecallStage.value) {
      startTimedRecall();
      return;
    }
    if (studyMode.value === 'chunked' && !inRecallStage.value) {
      if (chunkStage.value === 'preview') {
        startChunkPractice('practice_current');
        return;
      }
      if (chunkJudgeResult.value) {
        if (!chunkJudgeResult.value.passed) {
          retryChunkBlindRecall();
        } else if (chunkIndex.value < chunks.value.length - 1) {
          goToNextChunk();
        } else if (isCoveringAllItems.value) {
          submitPassedCumulativeToFsrs();
        } else {
          enterFullOfficialRecall();
        }
      }
    }
  },
  onSnowball() {
    if (result.value || studyMode.value !== 'chunked' || inRecallStage.value) return;
    if (chunkIndex.value <= 0) return;
    if (
      chunkStage.value === 'preview' ||
      (chunkStage.value === 'practice_current' && chunkJudgeResult.value?.passed)
    ) {
      startChunkPractice('practice_cumulative');
    }
  },
  onPrev() {
    if (!result.value && studyMode.value === 'chunked' && !inRecallStage.value && chunkStage.value === 'preview') {
      goToPrevChunk();
    }
  },
  onNext() {
    if (!result.value && studyMode.value === 'chunked' && !inRecallStage.value && chunkStage.value === 'preview') {
      goToNextChunk();
    }
  },
  onBack() {
    if (!result.value && studyMode.value === 'chunked' && !inRecallStage.value && chunkStage.value !== 'preview') {
      resetChunkPractice();
    }
  },
});
</script>

<template>
  <div ref="studyRoot" class="rf-study-box">
    <div class="rf-prompt">{{ card.prompt }}</div>

    <div class="rf-submode-bar">
      <el-radio-group v-model="studyMode" size="small" :disabled="Boolean(result)">
        <el-radio-button value="direct">直接回忆</el-radio-button>
        <el-radio-button value="chunked">分组滚雪球</el-radio-button>
        <el-radio-button value="timed">限时回忆</el-radio-button>
      </el-radio-group>

      <div class="rf-cue-toggle-wrap">
        <span class="rf-cue-label">关键词辅助：</span>
        <el-radio-group v-model="cueLevel" size="small" :disabled="Boolean(result)">
          <el-radio-button value="off">关闭</el-radio-button>
          <el-radio-button value="first">首词线索</el-radio-button>
          <el-radio-button value="full">完整骨架</el-radio-button>
        </el-radio-group>
      </div>

      <el-tag size="small" type="info" effect="plain">
        共 {{ content.items.length }} 条 · {{ content.ordered ? '严格顺序' : '不限顺序' }}
      </el-tag>
    </div>

    <!-- Chunked snowball memorization -->
    <div v-if="studyMode === 'chunked' && !inRecallStage && !result" class="rf-chunk-box">
      <div class="rf-chunk-head">
        <span>
          第 {{ chunkIndex + 1 }} / {{ chunks.length }} 组（第
          {{ currentChunkStartIndex + 1 }}–{{ cumulativeEndCount }} 条）
        </span>
        <el-select
          v-model="chunkSize"
          size="small"
          style="width: 112px"
          @change="onChunkSizeChange"
        >
          <el-option :value="1" label="每组 1 条" />
          <el-option :value="2" label="每组 2 条" />
          <el-option :value="3" label="每组 3 条" />
          <el-option :value="4" label="每组 4 条" />
        </el-select>
      </div>

      <!-- Stage 1: Preview current chunk -->
      <template v-if="chunkStage === 'preview'">
        <ol class="rf-chunk-list" :start="currentChunkStartIndex + 1">
          <li v-for="(item, idx) in chunks[chunkIndex]" :key="idx">{{ item }}</li>
        </ol>
        <div class="rf-chunk-actions">
          <el-button size="small" :disabled="chunkIndex === 0" @click="goToPrevChunk">
            上一组
          </el-button>
          <el-button
            size="small"
            type="primary"
            @click="startChunkPractice('practice_current')"
          >
            先默写本组（{{ (chunks[chunkIndex] ?? []).length }} 条）
          </el-button>
          <el-button
            v-if="chunkIndex > 0"
            size="small"
            type="success"
            plain
            @click="startChunkPractice('practice_cumulative')"
          >
            累计默写第 1–{{ cumulativeEndCount }} 条
          </el-button>
          <el-button
            v-if="chunkIndex < chunks.length - 1"
            size="small"
            text
            @click="goToNextChunk"
          >
            跳过看下一组
          </el-button>
          <el-button size="small" text type="primary" @click="enterFullOfficialRecall">
            直接全文考核
          </el-button>
        </div>
      </template>

      <!-- Stage 2: Practice current chunk OR cumulative 1..N -->
      <template v-else>
        <div class="rf-chunk-practice-tip">
          <el-tag size="small" :type="chunkStage === 'practice_cumulative' ? 'success' : 'primary'">
            {{
              chunkStage === 'practice_cumulative'
                ? `滚雪球累计默写：第 1–${cumulativeEndCount} 条`
                : `本组默写：第 ${currentChunkStartIndex + 1}–${cumulativeEndCount} 条`
            }}
          </el-tag>
          <span class="rf-chunk-practice-note">本阶段仅用于本地自测练习，不计入 FSRS 错题</span>
        </div>

        <!-- Blind input phase: hidden once checked so user cannot copy from revealed answer -->
        <template v-if="!chunkJudgeResult">
          <div v-if="cueLevel !== 'off'" class="rf-cue-panel">
            <div class="rf-cue-panel-head">
              <span>{{ cueLevel === 'full' ? '关键词骨架（看着锚点展开回忆）' : '首词线索（轻度提示）' }}</span>
              <span v-if="!hasSavedKeywords" class="rf-cue-fallback-tip">
                未保存 AI 关键词，当前展示首字线索
              </span>
            </div>
            <div class="rf-cue-rows">
              <div v-for="row in chunkCueRows" :key="row.lineNum" class="rf-cue-row">
                <span class="rf-cue-num">{{ row.lineNum }}.</span>
                <el-tag
                  v-for="(kw, kIdx) in row.cues"
                  :key="kIdx"
                  size="small"
                  effect="light"
                  type="warning"
                >
                  {{ kw }}
                </el-tag>
              </div>
            </div>
          </div>

          <el-input
            v-model="chunkUserText"
            type="textarea"
            :rows="Math.max(3, chunkPracticeTargetItems.length + 1)"
            :placeholder="
              content.ordered
                ? '可每行输入一条，也可按顺序连写在同一行（支持语音口述后微调再核对）'
                : '每行输入一条（不限顺序），支持语音口述后微调再核对'
            "
          />

          <div class="rf-input-toolbar">
            <SpeechInputButton @transcript="appendChunkSpeech" />
            <div class="rf-chunk-actions">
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
                <ol
                  class="rf-peek-list"
                  :start="chunkStage === 'practice_current' ? currentChunkStartIndex + 1 : 1"
                >
                  <li
                    v-for="(item, idx) in chunkPeekItems"
                    :key="idx"
                    :class="{ 'is-done': item.done }"
                  >
                    {{ item.text }}
                  </li>
                </ol>
              </el-popover>
              <el-button size="small" type="primary" @click="checkChunkPractice">
                核对本阶段
              </el-button>
            </div>
          </div>
        </template>

        <!-- Review/diff phase: read-only feedback; must hide answer & clear input to retry -->
        <div v-else class="rf-chunk-feedback">
          <el-alert
            :title="
              chunkJudgeResult.passed
                ? `本阶段全部命中（${chunkJudgeResult.matchedCount}/${chunkJudgeResult.totalCount}）！`
                : `命中 ${chunkJudgeResult.matchedCount}/${chunkJudgeResult.totalCount}，请先记住漏错字，再点击下方按钮隐藏答案重新盲默`
            "
            :type="chunkJudgeResult.passed ? 'success' : 'warning'"
            show-icon
            :closable="false"
            style="margin-bottom: 10px"
          />

          <div v-if="!chunkJudgeResult.passed" class="rf-diff-legend">
            <span>图例：</span>
            <span class="rf-tok-equal">绿色 命中</span>
            <span class="rf-tok-missing">红底下划线 漏字</span>
            <span class="rf-tok-extra">橙底删除线 多字/错字</span>
          </div>

          <div class="rf-diff-list">
            <div
              v-for="item in chunkJudgeResult.itemResults"
              :key="item.index"
              class="rf-diff-item"
              :class="item.matched ? 'is-ok' : 'is-miss'"
            >
              <span class="rf-diff-idx">
                {{
                  (chunkStage === 'practice_current' ? currentChunkStartIndex : 0) + item.index + 1
                }}.
              </span>
              <div class="rf-diff-body">
                <div><strong>标准：</strong>{{ item.expected }}</div>
                <div v-if="!item.matched && item.diff && item.diff.length > 0" class="rf-char-diff">
                  <strong>差异：</strong>
                  <span
                    v-for="(tok, tIdx) in item.diff"
                    :key="tIdx"
                    :class="`rf-tok-${tok.type}`"
                    :title="diffTokenTitle(tok.type)"
                  >{{ tok.text }}</span>
                </div>
                <div v-else-if="!item.matched" class="rf-diff-actual">
                  <strong>作答：</strong>{{ item.actual ?? '（缺失）' }}
                </div>
              </div>
              <el-tag :type="item.matched ? 'success' : 'danger'" size="small">
                {{ item.matched ? '正确' : '未命中' }}
              </el-tag>
            </div>
          </div>

          <div v-if="!chunkJudgeResult.passed" class="rf-chunk-next-bar">
            <el-button type="primary" size="small" @click="retryChunkBlindRecall">
              隐藏答案，清空重新盲默
            </el-button>
            <el-button size="small" @click="resetChunkPractice">
              回到本组原文再背一遍
            </el-button>
          </div>

          <div v-else class="rf-chunk-next-bar">
            <el-button
              v-if="chunkStage === 'practice_current' && chunkIndex > 0"
              type="success"
              size="small"
              @click="startChunkPractice('practice_cumulative')"
            >
              继续滚雪球：累计默写第 1–{{ cumulativeEndCount }} 条
            </el-button>
            <el-button
              v-if="chunkIndex < chunks.length - 1"
              type="primary"
              size="small"
              @click="goToNextChunk"
            >
              进入下一组（第 {{ chunkIndex + 2 }}/{{ chunks.length }} 组）→
            </el-button>
            <el-button
              v-if="isCoveringAllItems"
              type="success"
              size="small"
              :loading="submitting"
              @click="submitPassedCumulativeToFsrs"
            >
              全文已过关，直接提交更新 FSRS 排期
            </el-button>
            <el-button
              v-else-if="chunkIndex === chunks.length - 1"
              type="primary"
              size="small"
              @click="enterFullOfficialRecall"
            >
              进入全文正式考核 →
            </el-button>
          </div>
        </div>
      </template>
    </div>

    <!-- Timed recall setup -->
    <div v-else-if="studyMode === 'timed' && !inRecallStage && !result" class="rf-timed-setup">
      <span>选择限时：</span>
      <el-radio-group v-model="timerLimitSec" size="small">
        <el-radio-button :value="30">30 秒</el-radio-button>
        <el-radio-button :value="60">60 秒</el-radio-button>
        <el-radio-button :value="90">90 秒</el-radio-button>
      </el-radio-group>
      <el-button type="primary" size="small" @click="startTimedRecall">开始计时作答</el-button>
    </div>

    <!-- Official full recall input area -->
    <div v-if="inRecallStage && !result" class="rf-input-area">
      <div v-if="studyMode === 'timed'" class="rf-timer-banner">
        <el-tag :type="timerRemaining <= 10 ? 'danger' : 'warning'" size="small">
          剩余时间：{{ timerRemaining }} 秒
        </el-tag>
        <span v-if="timerRemaining === 0" class="rf-timer-done">时间到，请提交核对！</span>
      </div>

      <div v-if="cueLevel !== 'off'" class="rf-cue-panel">
        <div class="rf-cue-panel-head">
          <span>
            {{
              cueLevel === 'full'
                ? '关键词骨架（使用完整骨架提交，通过后最高计为 Hard）'
                : '首词线索（使用首词线索提交，通过后最高计为 Good）'
            }}
          </span>
          <span v-if="!hasSavedKeywords" class="rf-cue-fallback-tip">
            可在编辑卡片时点击「AI 提取关键词」生成更精准锚点
          </span>
        </div>
        <div class="rf-cue-rows">
          <div v-for="row in fullCueRows" :key="row.lineNum" class="rf-cue-row">
            <span class="rf-cue-num">{{ row.lineNum }}.</span>
            <el-tag
              v-for="(kw, kIdx) in row.cues"
              :key="kIdx"
              size="small"
              effect="light"
              type="warning"
            >
              {{ kw }}
            </el-tag>
          </div>
        </div>
      </div>

      <el-input
        v-model="userText"
        type="textarea"
        :rows="Math.max(4, content.items.length + 1)"
        :placeholder="
          content.ordered
            ? '可每行一条，也可按顺序连写在同一行（忽略空白、开头序号及标点，严格比对文字和数字）'
            : '每行输入一条（不限顺序，忽略空白、开头序号及标点，严格比对文字、数字和条目数）'
        "
        :disabled="submitting"
      />

      <div class="rf-input-toolbar">
        <SpeechInputButton :disabled="submitting" @transcript="appendSpeech" />
        <el-button type="primary" :loading="submitting" @click="onSubmit">
          提交判定
        </el-button>
      </div>

      <HintPanel
        :card-id="card.id"
        :current-input="userText"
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

    <!-- Official Judge result -->
    <div v-if="result && judgeResult" class="rf-result-box">
      <el-alert
        :title="
          result.passed
            ? result.recorded
              ? `全部命中（${judgeResult.matchedCount}/${judgeResult.totalCount}），排期已推进！`
              : `全部命中（${judgeResult.matchedCount}/${judgeResult.totalCount}）— 仅练习，未更新 FSRS 排期`
            : result.recorded
              ? `命中 ${judgeResult.matchedCount}/${judgeResult.totalCount}，已标记为重来 (Again)`
              : `命中 ${judgeResult.matchedCount}/${judgeResult.totalCount} — 仅练习，未计错`
        "
        :type="result.passed ? 'success' : 'error'"
        show-icon
        :closable="false"
        style="margin-bottom: 14px"
      />

      <div v-if="result.rating && result.ratingReason" class="rf-rating-reason">
        <el-tag size="small" :type="result.rating === 4 ? 'primary' : result.rating === 3 ? 'success' : result.rating === 2 ? 'warning' : 'danger'" effect="light">
          自动评级：{{ RATING_LABELS[result.rating] }}
        </el-tag>
        <span>{{ result.ratingReason }}</span>
      </div>

      <div v-if="!result.passed" class="rf-diff-legend">
        <span>图例：</span>
        <span class="rf-tok-equal">绿色 命中</span>
        <span class="rf-tok-missing">红底下划线 漏字</span>
        <span class="rf-tok-extra">橙底删除线 多字/错字</span>
      </div>

      <div class="rf-diff-list">
        <div
          v-for="item in judgeResult.itemResults"
          :key="item.index"
          class="rf-diff-item"
          :class="item.matched ? 'is-ok' : 'is-miss'"
        >
          <span class="rf-diff-idx">{{ item.index + 1 }}.</span>
          <div class="rf-diff-body">
            <div><strong>标准：</strong>{{ item.expected }}</div>
            <div v-if="!item.matched && item.diff && item.diff.length > 0" class="rf-char-diff">
              <strong>差异：</strong>
              <span
                v-for="(tok, tIdx) in item.diff"
                :key="tIdx"
                :class="`rf-tok-${tok.type}`"
                :title="diffTokenTitle(tok.type)"
              >{{ tok.text }}</span>
            </div>
            <div v-else-if="!item.matched" class="rf-diff-actual">
              <strong>作答：</strong>{{ item.actual ?? '（缺失）' }}
            </div>
          </div>
          <el-tag :type="item.matched ? 'success' : 'danger'" size="small">
            {{ item.matched ? '正确' : '未命中' }}
          </el-tag>
        </div>

        <div v-if="judgeResult.extraItems.length > 0" class="rf-extra-items">
          <strong>多余条目：</strong>{{ judgeResult.extraItems.join(' / ') }}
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

.rf-submode-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.rf-cue-toggle-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.rf-cue-label {
  font-size: 13px;
  color: var(--rf-text-muted);
}

.rf-cue-panel {
  margin-bottom: 12px;
  padding: 10px 12px;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 8px;
}

.rf-cue-panel-head {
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

.rf-cue-fallback-tip {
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

.rf-chunk-box,
.rf-timed-setup {
  padding: 14px;
  background: #f9fafb;
  border: 1px solid var(--rf-border);
  border-radius: 8px;
  margin-bottom: 14px;
}

.rf-chunk-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  color: var(--rf-text-muted);
  margin-bottom: 10px;
}

.rf-chunk-list {
  margin: 0 0 14px;
  padding-left: 22px;
  line-height: 1.9;
  font-size: 15px;
}

.rf-chunk-practice-tip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.rf-chunk-practice-note {
  font-size: 12px;
  color: var(--rf-text-muted);
}

.rf-chunk-feedback {
  margin-top: 12px;
}

.rf-chunk-next-bar {
  margin-top: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rf-chunk-actions,
.rf-timed-setup {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rf-timer-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.rf-timer-done {
  font-size: 13px;
  color: #f56c6c;
  font-weight: 600;
}

.rf-input-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
  flex-wrap: wrap;
}

.rf-diff-legend {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  font-size: 12px;
  color: var(--rf-text-muted);
}

.rf-diff-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rf-diff-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--rf-border);
  font-size: 14px;
}

.rf-diff-item.is-ok {
  background: #f0f9eb;
  border-color: #c2e7b0;
}

.rf-diff-item.is-miss {
  background: #fef0f0;
  border-color: #fbc4c4;
}

.rf-diff-body {
  flex: 1;
  line-height: 1.7;
}

.rf-diff-actual {
  color: #dc2626;
  margin-top: 2px;
}

.rf-char-diff {
  margin-top: 4px;
  word-break: break-all;
}

.rf-tok-equal {
  color: #166534;
}

.rf-tok-missing {
  background: #fecaca;
  color: #991b1b;
  font-weight: 600;
  padding: 0 2px;
  border-radius: 3px;
  text-decoration: underline;
}

.rf-tok-extra {
  background: #fed7aa;
  color: #9a3412;
  padding: 0 2px;
  border-radius: 3px;
  text-decoration: line-through;
}

.rf-extra-items,
.rf-notes {
  margin-top: 12px;
  padding: 10px 12px;
  background: #f9fafb;
  border-radius: 6px;
  font-size: 13px;
  color: #374151;
}

.rf-next-bar {
  margin-top: 16px;
  display: flex;
  justify-content: flex-end;
}

.rf-rating-reason {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  font-size: 12px;
  color: var(--rf-text-muted);
}

.rf-peek-list {
  margin: 0;
  padding-left: 20px;
  max-height: 280px;
  overflow-y: auto;
  line-height: 1.8;
  font-size: 14px;
  color: #1f2937;
  white-space: pre-wrap;
}

.rf-peek-list li {
  transition: opacity 0.15s ease;
}

.rf-peek-list li.is-done {
  opacity: 0.42;
}

@media (max-width: 640px) {
  .rf-input-toolbar {
    flex-direction: column;
    align-items: stretch;
  }

  .rf-chunk-actions {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
