<script setup lang="ts">
import type {
  CardDto,
  ExactContent,
  ExactJudgeResult,
  SubmitReviewResponse,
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

const content = computed(() => props.card.content as ExactContent);

type StudyPhase = 'direct' | 'chunked' | 'timed';
const studyMode = ref<StudyPhase>('direct');
const chunkSize = ref(2);
const chunkIndex = ref(0);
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

const judgeResult = computed(() => (result.value?.judgeResult as ExactJudgeResult | undefined) ?? null);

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
  timerId = setInterval(() => {
    if (timerRemaining.value <= 1) {
      timerRemaining.value = 0;
      clearTimer();
    } else {
      timerRemaining.value -= 1;
    }
  }, 1000);
}

function resetState() {
  clearTimer();
  studyMode.value = 'direct';
  chunkIndex.value = 0;
  inRecallStage.value = true;
  timerRemaining.value = timerLimitSec.value;
  userText.value = '';
  hintLevelUsed.value = 0;
  submitError.value = '';
  result.value = null;
  startedAt.value = Date.now();
}

watch(() => props.card.id, resetState, { immediate: true });

watch(studyMode, (mode) => {
  clearTimer();
  if (mode === 'chunked') {
    chunkIndex.value = 0;
    inRecallStage.value = false;
  } else if (mode === 'timed') {
    timerRemaining.value = timerLimitSec.value;
    inRecallStage.value = false;
  } else {
    inRecallStage.value = true;
  }
});

onBeforeUnmount(clearTimer);

function appendSpeech(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  userText.value = userText.value ? `${userText.value}\n${trimmed}` : trimmed;
}

async function onSubmit() {
  if (!userText.value.trim()) {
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
      userText: userText.value,
      durationMs: Date.now() - startedAt.value,
      hintLevelUsed: hintLevelUsed.value,
    });
    result.value = res;
  } catch (err) {
    submitError.value =
      err instanceof ApiClientError ? err.message : '提交失败，你的答案已保留，请重试';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="rf-study-box">
    <div class="rf-prompt">{{ card.prompt }}</div>

    <div class="rf-submode-bar">
      <el-radio-group v-model="studyMode" size="small" :disabled="Boolean(result)">
        <el-radio-button value="direct">直接回忆</el-radio-button>
        <el-radio-button value="chunked">分组记忆</el-radio-button>
        <el-radio-button value="timed">限时回忆</el-radio-button>
      </el-radio-group>

      <el-tag size="small" type="info" effect="plain">
        共 {{ content.items.length }} 条 · {{ content.ordered ? '严格顺序' : '不限顺序' }}
      </el-tag>
    </div>

    <!-- Chunked memorization preview -->
    <div v-if="studyMode === 'chunked' && !inRecallStage && !result" class="rf-chunk-box">
      <div class="rf-chunk-head">
        <span>第 {{ chunkIndex + 1 }} / {{ chunks.length }} 组（先默记本组，再开始回忆）</span>
        <el-select v-model="chunkSize" size="small" style="width: 110px" @change="chunkIndex = 0">
          <el-option :value="2" label="每组 2 条" />
          <el-option :value="3" label="每组 3 条" />
          <el-option :value="4" label="每组 4 条" />
        </el-select>
      </div>
      <ol class="rf-chunk-list">
        <li v-for="(item, idx) in chunks[chunkIndex]" :key="idx">{{ item }}</li>
      </ol>
      <div class="rf-chunk-actions">
        <el-button size="small" :disabled="chunkIndex === 0" @click="chunkIndex--">上一组</el-button>
        <el-button
          v-if="chunkIndex < chunks.length - 1"
          size="small"
          type="primary"
          @click="chunkIndex++"
        >
          下一组
        </el-button>
        <el-button v-else size="small" type="success" @click="inRecallStage = true">
          开始整段回忆
        </el-button>
      </div>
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

    <!-- Recall input area -->
    <div v-if="inRecallStage && !result" class="rf-input-area">
      <div v-if="studyMode === 'timed'" class="rf-timer-banner">
        <el-tag :type="timerRemaining <= 10 ? 'danger' : 'warning'" size="small">
          剩余时间：{{ timerRemaining }} 秒
        </el-tag>
        <span v-if="timerRemaining === 0" class="rf-timer-done">时间到，请提交核对！</span>
      </div>

      <el-input
        v-model="userText"
        type="textarea"
        :rows="Math.max(4, content.items.length + 1)"
        placeholder="每行输入一条（忽略空白、开头序号及标点，严格比对文字、数字和条目数）"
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

    <!-- Judge result -->
    <div v-if="result && judgeResult" class="rf-result-box">
      <el-alert
        :title="
          result.passed
            ? `全部命中（${judgeResult.matchedCount}/${judgeResult.totalCount}），排期已推进！`
            : `命中 ${judgeResult.matchedCount}/${judgeResult.totalCount}，已标记为重来 (Again)`
        "
        :type="result.passed ? 'success' : 'error'"
        show-icon
        :closable="false"
        style="margin-bottom: 14px"
      />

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
            <div v-if="!item.matched" class="rf-diff-actual">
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
  margin: 0 0 12px;
  padding-left: 20px;
  line-height: 1.8;
}

.rf-chunk-actions,
.rf-timed-setup {
  display: flex;
  align-items: center;
  gap: 10px;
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
}

.rf-diff-actual {
  color: #dc2626;
  margin-top: 2px;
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
</style>
