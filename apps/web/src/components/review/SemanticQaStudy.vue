<script setup lang="ts">
import type {
  CardDto,
  ReviewContext,
  SemanticJudgeResult,
  SemanticQaContent,
  SubmitReviewResponse,
} from '@recall-flow/shared';
import { computed, ref, watch } from 'vue';
import { ApiClientError } from '@/api/client';
import { RATING_LABELS, submitReview } from '@/api/decks';
import HintPanel from '@/components/review/HintPanel.vue';
import SpeechInputButton from '@/components/SpeechInputButton.vue';
import {
  blurActiveElement,
  focusFirstStudyInput,
  useStudyShortcuts,
} from '@/composables/useStudyShortcuts';

const props = defineProps<{
  card: CardDto;
  practiceOnly?: boolean;
  reviewContext?: ReviewContext;
}>();

const emit = defineEmits<{
  (e: 'completed', res: SubmitReviewResponse): void;
}>();

const content = computed(() => props.card.content as SemanticQaContent);

const studyRoot = ref<HTMLElement | null>(null);
const userAnswer = ref('');
const hintLevelUsed = ref(0);
const submitting = ref(false);
const submitError = ref('');
const unrecordedNotice = ref('');
const result = ref<SubmitReviewResponse | null>(null);
const startedAt = ref(Date.now());

const judgeResult = computed(
  () => (result.value?.judgeResult as SemanticJudgeResult | undefined) ?? null,
);

function resetState() {
  userAnswer.value = '';
  hintLevelUsed.value = 0;
  submitError.value = '';
  unrecordedNotice.value = '';
  result.value = null;
  startedAt.value = Date.now();
}

watch(() => props.card.id, resetState, { immediate: true });

function appendSpeech(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  userAnswer.value = userAnswer.value ? `${userAnswer.value} ${trimmed}` : trimmed;
}

async function onSubmit() {
  if (!userAnswer.value.trim()) {
    submitError.value = '请先输入或口述你的回答后再提交';
    return;
  }

  submitError.value = '';
  unrecordedNotice.value = '';
  submitting.value = true;

  try {
    const res = await submitReview({
      cardId: props.card.id,
      mode: 'semantic_qa',
      userAnswer: userAnswer.value,
      durationMs: Date.now() - startedAt.value,
      hintLevelUsed: hintLevelUsed.value,
      ...(props.practiceOnly ? { practiceOnly: true } : {}),
      ...(props.reviewContext ? { context: props.reviewContext } : {}),
    });

    // Critical rule: unverifiable / AI failure does NOT record an error; keep answer & allow retry
    if (res.retryable || (!res.recorded && !props.practiceOnly)) {
      const jr = res.judgeResult as SemanticJudgeResult | undefined;
      unrecordedNotice.value =
        jr?.feedback ?? 'AI 暂时无法可靠判定，本次不记错，你的答案已保留，可直接重试。';
      return;
    }

    result.value = res;
  } catch (err) {
    submitError.value =
      err instanceof ApiClientError
        ? `${err.message}（本次不记错，答案已保留）`
        : '提交失败，本次不记错，你的答案已保留，请重试';
  } finally {
    submitting.value = false;
  }
}

function verdictMeta(verdict?: string): { label: string; type: 'success' | 'warning' | 'danger' | 'info' } {
  if (verdict === 'correct') return { label: '回答正确 (Correct)', type: 'success' };
  if (verdict === 'partial') return { label: '部分正确 (Partial · Hard)', type: 'warning' };
  if (verdict === 'incorrect') return { label: '回答有误 (Incorrect · Again)', type: 'danger' };
  return { label: '暂不可判定 (Unverifiable)', type: 'info' };
}

watch(
  [() => props.card.id, result],
  () => {
    if (!result.value) {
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
    } else if (!submitting.value) {
      void onSubmit();
    }
  },
  onPrimaryAction() {
    if (result.value) {
      emit('completed', result.value);
    }
  },
});
</script>

<template>
  <div ref="studyRoot" class="rf-study-box">
    <div class="rf-prompt">{{ card.prompt }}</div>

    <div v-if="!result">
      <el-input
        v-model="userAnswer"
        type="textarea"
        :rows="5"
        placeholder="用自己的话作答（精确命中参考答案将本地短路通过，其余由 AI 进行语义四态判定）"
        :disabled="submitting"
      />

      <div class="rf-input-toolbar">
        <SpeechInputButton :disabled="submitting" @transcript="appendSpeech" />
        <el-button type="primary" :loading="submitting" @click="onSubmit">
          {{ unrecordedNotice ? '重试判定' : '提交语义判定' }}
        </el-button>
      </div>

      <HintPanel
        :card-id="card.id"
        :current-input="userAnswer"
        :disabled="submitting"
        @update:hint-level="hintLevelUsed = $event"
      />

      <el-alert
        v-if="unrecordedNotice"
        :title="unrecordedNotice"
        type="warning"
        show-icon
        :closable="false"
        style="margin-top: 12px"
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

    <div v-else-if="judgeResult" class="rf-result-box">
      <el-alert
        :title="verdictMeta(judgeResult.verdict).label"
        :description="judgeResult.feedback"
        :type="verdictMeta(judgeResult.verdict).type"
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

      <div v-if="!result.recorded" style="margin-bottom: 10px">
        <el-tag size="small" type="info" effect="plain">仅练习模式：未更新 FSRS 排期</el-tag>
      </div>
      <div v-if="judgeResult.shortCircuited" style="margin-bottom: 10px">
        <el-tag size="small" type="success" effect="plain">本地规则精确短路命中（零 AI 延迟）</el-tag>
      </div>

      <div v-if="judgeResult.matchedKeyPoints.length > 0" class="rf-kp-block">
        <strong>已覆盖要点：</strong>
        <el-tag
          v-for="(kp, idx) in judgeResult.matchedKeyPoints"
          :key="idx"
          type="success"
          size="small"
          style="margin: 2px 6px 2px 0"
        >
          {{ kp }}
        </el-tag>
      </div>

      <div v-if="judgeResult.missedKeyPoints.length > 0" class="rf-kp-block">
        <strong>遗漏要点：</strong>
        <el-tag
          v-for="(kp, idx) in judgeResult.missedKeyPoints"
          :key="idx"
          type="danger"
          size="small"
          style="margin: 2px 6px 2px 0"
        >
          {{ kp }}
        </el-tag>
      </div>

      <div v-if="content.referenceAnswer" class="rf-ref-box">
        <strong>参考答案：</strong>
        <div class="rf-ref-text">{{ content.referenceAnswer }}</div>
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

.rf-input-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
  flex-wrap: wrap;
}

.rf-kp-block {
  margin-bottom: 10px;
  font-size: 13px;
}

.rf-ref-box {
  margin-top: 12px;
  padding: 12px;
  background: #f9fafb;
  border-radius: 6px;
  font-size: 13px;
}

.rf-ref-text {
  margin-top: 4px;
  white-space: pre-wrap;
  line-height: 1.7;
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
</style>
