<script setup lang="ts">
import type {
  CardDto,
  FeynmanContent,
  FeynmanSummary,
  FeynmanTurn,
  FsrsRating,
  ReviewContext,
  SubmitReviewResponse,
} from '@recall-flow/shared';
import { computed, ref, watch } from 'vue';
import { sendFeynmanTurn } from '@/api/ai';
import { ApiClientError } from '@/api/client';
import { submitReview } from '@/api/decks';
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

const content = computed(() => props.card.content as FeynmanContent);
const maxRounds = computed(() => content.value.maxFollowUps ?? 3);

const studyRoot = ref<HTMLElement | null>(null);
const history = ref<FeynmanTurn[]>([]);
const currentInput = ref('');
const hintLevelUsed = ref(0);
const sending = ref(false);
const saving = ref(false);
const errorMessage = ref('');
const summary = ref<FeynmanSummary | null>(null);
const startedAt = ref(Date.now());

const currentRound = computed(() => history.value.filter((t) => t.role === 'user').length + 1);

function resetState() {
  history.value = [];
  currentInput.value = '';
  hintLevelUsed.value = 0;
  sending.value = false;
  saving.value = false;
  errorMessage.value = '';
  summary.value = null;
  startedAt.value = Date.now();
}

watch(() => props.card.id, resetState, { immediate: true });

function appendSpeech(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  currentInput.value = currentInput.value ? `${currentInput.value} ${trimmed}` : trimmed;
}

async function onSendTurn(finishNow = false) {
  const explanation = currentInput.value.trim();
  if (!explanation) {
    errorMessage.value = '请先口述或输入你的讲解内容';
    return;
  }

  errorMessage.value = '';
  sending.value = true;
  try {
    const res = await sendFeynmanTurn({
      cardId: props.card.id,
      history: history.value,
      userExplanation: explanation,
      finishNow,
    });

    history.value = [...history.value, { role: 'user', content: explanation }];
    currentInput.value = '';

    if (res.done && res.summary) {
      summary.value = res.summary;
    } else if (res.followUpQuestion) {
      history.value = [
        ...history.value,
        { role: 'assistant', content: res.followUpQuestion },
      ];
    }
  } catch (err) {
    errorMessage.value =
      err instanceof ApiClientError
        ? `${err.message}（本次不记错，讲解内容已保留，可重试）`
        : 'AI 追问失败，本次不记错，讲解内容已保留，请重试';
  } finally {
    sending.value = false;
  }
}

async function commitRating(rating: FsrsRating) {
  if (!summary.value) return;
  errorMessage.value = '';
  saving.value = true;
  try {
    const res = await submitReview({
      cardId: props.card.id,
      mode: 'feynman',
      rating,
      summary: summary.value,
      turns: history.value,
      durationMs: Date.now() - startedAt.value,
      hintLevelUsed: hintLevelUsed.value,
      ...(props.practiceOnly ? { practiceOnly: true } : {}),
      ...(props.reviewContext ? { context: props.reviewContext } : {}),
    });
    emit('completed', res);
  } catch (err) {
    errorMessage.value =
      err instanceof ApiClientError ? err.message : '保存排期失败，请点击评级按钮重试';
  } finally {
    saving.value = false;
  }
}

watch(
  [() => props.card.id, () => history.value.length, summary],
  () => {
    if (!summary.value) {
      focusFirstStudyInput(studyRoot.value);
    } else {
      blurActiveElement();
    }
  },
  { immediate: true, flush: 'post' },
);

useStudyShortcuts({
  onPrimarySubmit() {
    if (!summary.value && !sending.value) {
      void onSendTurn(false);
    }
  },
  onRate(r) {
    if (summary.value && !saving.value) {
      void commitRating(r);
    }
  },
});
</script>

<template>
  <div ref="studyRoot" class="rf-study-box">
    <div class="rf-prompt-head">
      <div class="rf-prompt">{{ card.prompt }}</div>
      <el-tag size="small" type="info" effect="plain">
        追问轮次 {{ Math.min(currentRound, maxRounds) }} / {{ maxRounds }}
      </el-tag>
    </div>

    <div v-if="history.length > 0" class="rf-dialogue">
      <div
        v-for="(turn, idx) in history"
        :key="idx"
        class="rf-bubble"
        :class="turn.role === 'user' ? 'is-user' : 'is-ai'"
      >
        <div class="rf-bubble-role">{{ turn.role === 'user' ? '你的讲解' : 'AI 追问' }}</div>
        <div class="rf-bubble-text">{{ turn.content }}</div>
      </div>
    </div>

    <div v-if="!summary">
      <el-input
        v-model="currentInput"
        type="textarea"
        :rows="4"
        :placeholder="
          history.length === 0
            ? '像给初学者讲课一样，用自己的话讲透这个知识点（支持语音转可编辑文本）'
            : '针对上面的追问继续补充解释...'
        "
        :disabled="sending"
      />

      <div class="rf-input-toolbar">
        <SpeechInputButton :disabled="sending" @transcript="appendSpeech" />
        <div class="rf-feynman-btns">
          <el-button
            v-if="history.length > 0 || currentInput.trim().length > 0"
            :loading="sending"
            @click="onSendTurn(true)"
          >
            结束并总结
          </el-button>
          <el-button type="primary" :loading="sending" @click="onSendTurn(false)">
            {{ currentRound >= maxRounds ? '提交最终讲解并总结' : '发送讲解' }}
          </el-button>
        </div>
      </div>

      <HintPanel
        :card-id="card.id"
        :current-input="currentInput"
        :disabled="sending"
        @update:hint-level="hintLevelUsed = $event"
      />

      <el-alert
        v-if="errorMessage"
        :title="errorMessage"
        type="warning"
        show-icon
        :closable="false"
        style="margin-top: 12px"
      />
    </div>

    <div v-else class="rf-summary-box">
      <el-alert
        :title="summary.passed ? '费曼讲解总结完成' : '发现关键盲区，建议再次巩固'"
        :description="summary.summary"
        :type="summary.passed ? 'success' : 'warning'"
        show-icon
        :closable="false"
        style="margin-bottom: 14px"
      />

      <div v-if="summary.strengths.length > 0" class="rf-summary-section">
        <strong>讲得清晰的点：</strong>
        <ul>
          <li v-for="(s, idx) in summary.strengths" :key="idx">{{ s }}</li>
        </ul>
      </div>

      <div v-if="summary.blindSpots.length > 0" class="rf-summary-section">
        <strong>待补齐的盲区 / 跳步：</strong>
        <ul>
          <li v-for="(b, idx) in summary.blindSpots" :key="idx">{{ b }}</li>
        </ul>
      </div>

      <el-alert
        v-if="errorMessage"
        :title="errorMessage"
        type="error"
        show-icon
        :closable="false"
        style="margin-bottom: 12px"
      />

      <div class="rf-rating-hint">
        {{
          practiceOnly
            ? '仅练习模式：确认掌握评级不会更新 FSRS 排期（AI 建议评级已高亮）：'
            : '确认本次掌握评级并推进 FSRS 排期（AI 建议评级已高亮）：'
        }}
      </div>
      <div class="rf-rating-grid">
        <el-button
          type="danger"
          :plain="summary.masteryRating !== 1"
          :loading="saving"
          @click="commitRating(1)"
        >
          1 · 重来 (Again)
        </el-button>
        <el-button
          type="warning"
          :plain="summary.masteryRating !== 2"
          :loading="saving"
          @click="commitRating(2)"
        >
          2 · 困难 (Hard)
        </el-button>
        <el-button
          type="success"
          :plain="summary.masteryRating !== 3"
          :loading="saving"
          @click="commitRating(3)"
        >
          3 · 良好 (Good)
        </el-button>
        <el-button
          type="primary"
          :plain="summary.masteryRating !== 4"
          :loading="saving"
          @click="commitRating(4)"
        >
          4 · 简单 (Easy)
        </el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rf-prompt-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
}

.rf-prompt {
  font-size: 17px;
  font-weight: 600;
  white-space: pre-wrap;
}

.rf-dialogue {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 14px;
}

.rf-bubble {
  padding: 10px 14px;
  border-radius: 8px;
  font-size: 14px;
  line-height: 1.6;
}

.rf-bubble.is-user {
  background: #eff6ff;
  border: 1px solid #bfdbfe;
}

.rf-bubble.is-ai {
  background: #f9fafb;
  border: 1px solid var(--rf-border);
}

.rf-bubble-role {
  font-size: 12px;
  font-weight: 600;
  color: var(--rf-text-muted);
  margin-bottom: 4px;
}

.rf-bubble-text {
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

.rf-feynman-btns {
  display: flex;
  gap: 8px;
}

.rf-summary-section {
  margin-bottom: 12px;
  font-size: 14px;
}

.rf-summary-section ul {
  margin: 6px 0 0;
  padding-left: 20px;
  line-height: 1.7;
}

.rf-rating-hint {
  font-size: 13px;
  color: var(--rf-text-muted);
  margin-bottom: 10px;
}

.rf-rating-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}

@media (max-width: 540px) {
  .rf-rating-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}
</style>
