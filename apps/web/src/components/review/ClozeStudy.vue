<script setup lang="ts">
import {
  parseClozeTemplate,
  type CardDto,
  type ClozeContent,
  type ClozeJudgeResult,
  type ReviewContext,
  type SubmitReviewResponse,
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

const content = computed(() => props.card.content as ClozeContent);
const parsed = computed(() => parseClozeTemplate(content.value.template ?? ''));

const studyRoot = ref<HTMLElement | null>(null);
const inputMode = ref<'blanks' | 'full_text'>('blanks');
const blankAnswers = ref<string[]>([]);
const fullTextInput = ref('');
const hintLevelUsed = ref(0);
const activeBlankIndex = ref(0);
const submitting = ref(false);
const submitError = ref('');
const result = ref<SubmitReviewResponse | null>(null);
const startedAt = ref(Date.now());

const judgeResult = computed(() => (result.value?.judgeResult as ClozeJudgeResult | undefined) ?? null);

function resetState() {
  inputMode.value = 'blanks';
  blankAnswers.value = parsed.value.blanks.map(() => '');
  fullTextInput.value = '';
  hintLevelUsed.value = 0;
  activeBlankIndex.value = 0;
  submitError.value = '';
  result.value = null;
  startedAt.value = Date.now();
}

watch(() => props.card.id, resetState, { immediate: true });

function appendSpeech(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  if (inputMode.value === 'full_text') {
    fullTextInput.value = fullTextInput.value ? `${fullTextInput.value} ${trimmed}` : trimmed;
  } else {
    const idx = Math.min(activeBlankIndex.value, blankAnswers.value.length - 1);
    if (idx >= 0) {
      const current = blankAnswers.value[idx] ?? '';
      blankAnswers.value[idx] = current ? `${current} ${trimmed}` : trimmed;
    }
  }
}

async function onSubmit() {
  submitError.value = '';
  if (inputMode.value === 'full_text' && !fullTextInput.value.trim()) {
    submitError.value = '请输入整段回忆内容后再提交';
    return;
  }
  if (inputMode.value === 'blanks' && blankAnswers.value.every((v) => !v.trim())) {
    submitError.value = '请至少填写一个空位后再提交';
    return;
  }

  submitting.value = true;
  try {
    const res = await submitReview({
      cardId: props.card.id,
      mode: 'cloze',
      ...(inputMode.value === 'blanks'
        ? { userAnswers: blankAnswers.value }
        : { fullTextInput: fullTextInput.value }),
      durationMs: Date.now() - startedAt.value,
      hintLevelUsed: hintLevelUsed.value,
      ...(props.practiceOnly ? { practiceOnly: true } : {}),
      ...(props.reviewContext ? { context: props.reviewContext } : {}),
    });
    result.value = res;
  } catch (err) {
    submitError.value =
      err instanceof ApiClientError ? err.message : '提交失败，你的答案已保留，请重试';
  } finally {
    submitting.value = false;
  }
}

watch(
  [() => props.card.id, inputMode, result],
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

    <div class="rf-submode-bar">
      <el-radio-group v-model="inputMode" size="small" :disabled="Boolean(result)">
        <el-radio-button value="blanks">逐空回忆</el-radio-button>
        <el-radio-button value="full_text">整段回忆</el-radio-button>
      </el-radio-group>
      <el-tag size="small" type="info" effect="plain">
        共 {{ parsed.blanks.length }} 空
      </el-tag>
    </div>

    <div v-if="!result">
      <div v-if="inputMode === 'blanks'" class="rf-cloze-passage">
        <template v-for="(seg, idx) in parsed.segments" :key="idx">
          <span v-if="seg.type === 'text'">{{ seg.value }}</span>
          <input
            v-else
            v-model="blankAnswers[seg.index]"
            type="text"
            class="rf-blank-input"
            :placeholder="`空 ${seg.index + 1}`"
            :disabled="submitting"
            @focus="activeBlankIndex = seg.index"
            @keyup.enter="onSubmit"
          />
        </template>
      </div>

      <div v-else>
        <el-input
          v-model="fullTextInput"
          type="textarea"
          :rows="4"
          placeholder="完整回忆整段文本（忽略空白与标点）"
          :disabled="submitting"
        />
      </div>

      <div class="rf-input-toolbar">
        <SpeechInputButton :disabled="submitting" @transcript="appendSpeech" />
        <el-button type="primary" :loading="submitting" @click="onSubmit">
          提交判定
        </el-button>
      </div>

      <HintPanel
        :card-id="card.id"
        :current-input="inputMode === 'full_text' ? fullTextInput : blankAnswers.join(' ')"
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

    <div v-else-if="judgeResult" class="rf-result-box">
      <el-alert
        :title="
          result.passed
            ? result.recorded
              ? `全部填对（${judgeResult.matchedCount}/${judgeResult.totalCount}），排期已推进！`
              : `全部填对（${judgeResult.matchedCount}/${judgeResult.totalCount}）— 仅练习，未更新 FSRS 排期`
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

      <div class="rf-cloze-answer">
        <strong>完整原文：</strong>{{ judgeResult.expectedFullText }}
      </div>

      <div v-if="judgeResult.mode === 'blanks'" class="rf-blank-results">
        <div
          v-for="item in judgeResult.blankResults"
          :key="item.index"
          class="rf-blank-row"
          :class="item.matched ? 'is-ok' : 'is-miss'"
        >
          <span>空 {{ item.index + 1 }}：<strong>{{ item.expected }}</strong></span>
          <span v-if="!item.matched" class="rf-actual">（你的作答：{{ item.actual || '空' }}）</span>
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
  margin-bottom: 14px;
}

.rf-cloze-passage {
  padding: 16px;
  background: #f9fafb;
  border: 1px solid var(--rf-border);
  border-radius: 8px;
  line-height: 2.2;
  font-size: 15px;
}

.rf-blank-input {
  display: inline-block;
  width: 120px;
  margin: 0 4px;
  padding: 2px 8px;
  border: none;
  border-bottom: 2px solid #409eff;
  background: #ffffff;
  font-size: 15px;
  color: var(--rf-text);
  outline: none;
  border-radius: 4px 4px 0 0;
}

.rf-blank-input:focus {
  border-bottom-color: #1d4ed8;
  background: #eff6ff;
}

.rf-input-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
  flex-wrap: wrap;
}

.rf-cloze-answer {
  padding: 12px;
  background: #f9fafb;
  border-radius: 6px;
  margin-bottom: 12px;
  line-height: 1.7;
}

.rf-blank-results {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rf-blank-row {
  padding: 8px 12px;
  border-radius: 6px;
  font-size: 14px;
}

.rf-blank-row.is-ok {
  background: #f0f9eb;
}

.rf-blank-row.is-miss {
  background: #fef0f0;
}

.rf-actual {
  color: #dc2626;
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
