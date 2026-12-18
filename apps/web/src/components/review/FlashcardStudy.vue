<script setup lang="ts">
import type {
  CardDto,
  FlashcardContent,
  FsrsRating,
  ReviewContext,
  SubmitReviewResponse,
} from '@recall-flow/shared';
import { computed, ref, watch } from 'vue';
import { ApiClientError } from '@/api/client';
import { submitReview } from '@/api/decks';
import HintPanel from '@/components/review/HintPanel.vue';
import SpeechInputButton from '@/components/SpeechInputButton.vue';
import { blurActiveElement, useStudyShortcuts } from '@/composables/useStudyShortcuts';

const props = defineProps<{
  card: CardDto;
  practiceOnly?: boolean;
  reviewContext?: ReviewContext;
}>();

const emit = defineEmits<{
  (e: 'completed', res: SubmitReviewResponse): void;
}>();

const content = computed(() => props.card.content as FlashcardContent);

const revealed = ref(false);
const scratchpad = ref('');
const hintLevelUsed = ref(0);
const submitting = ref(false);
const submitError = ref('');
const startedAt = ref(Date.now());

function resetState() {
  revealed.value = false;
  scratchpad.value = '';
  hintLevelUsed.value = 0;
  submitError.value = '';
  startedAt.value = Date.now();
}

watch(() => props.card.id, resetState, { immediate: true });

function appendSpeech(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  scratchpad.value = scratchpad.value ? `${scratchpad.value} ${trimmed}` : trimmed;
}

async function rate(rating: FsrsRating) {
  submitError.value = '';
  submitting.value = true;
  try {
    const res = await submitReview({
      cardId: props.card.id,
      mode: 'flashcard',
      rating,
      durationMs: Date.now() - startedAt.value,
      hintLevelUsed: hintLevelUsed.value,
      ...(props.practiceOnly ? { practiceOnly: true } : {}),
      ...(props.reviewContext ? { context: props.reviewContext } : {}),
    });
    emit('completed', res);
  } catch (err) {
    submitError.value =
      err instanceof ApiClientError ? err.message : '保存排期失败，请点击评级按钮重试';
  } finally {
    submitting.value = false;
  }
}

// Keep scratchpad optional so Space flips immediately on front and 1-4 rates immediately on back
watch([() => props.card.id, revealed], () => blurActiveElement(), {
  immediate: true,
  flush: 'post',
});

useStudyShortcuts({
  onPrimarySubmit() {
    if (!revealed.value) {
      revealed.value = true;
    }
  },
  onPrimaryAction() {
    if (!revealed.value) {
      revealed.value = true;
    }
  },
  onRate(r) {
    if (revealed.value && !submitting.value) {
      void rate(r);
    }
  },
});
</script>

<template>
  <div class="rf-study-box">
    <div class="rf-front-card">
      <div class="rf-side-label">正面回忆</div>
      <div class="rf-prompt">{{ card.prompt }}</div>
    </div>

    <div v-if="!revealed" class="rf-scratch">
      <el-input
        v-model="scratchpad"
        type="textarea"
        :rows="3"
        placeholder="可选：先在此默写或语音口述你的回忆，再翻面核对"
      />
      <div class="rf-scratch-bar">
        <SpeechInputButton @transcript="appendSpeech" />
        <el-button type="primary" size="large" @click="revealed = true">
          翻面核对
        </el-button>
      </div>

      <HintPanel
        :card-id="card.id"
        :current-input="scratchpad"
        @update:hint-level="hintLevelUsed = $event"
      />
    </div>

    <div v-else class="rf-back-section">
      <div class="rf-back-card">
        <div class="rf-side-label">参考答案</div>
        <div class="rf-back-text">{{ content.back }}</div>
        <div v-if="content.notes" class="rf-notes">
          <strong>备注：</strong>{{ content.notes }}
        </div>
      </div>

      <div v-if="scratchpad.trim()" class="rf-user-scratch">
        <strong>你的回忆草稿：</strong>{{ scratchpad }}
      </div>

      <el-alert
        v-if="submitError"
        :title="submitError"
        type="error"
        show-icon
        :closable="false"
        style="margin-bottom: 12px"
      />

      <div class="rf-rating-hint">
        {{
          practiceOnly
            ? '仅练习模式：完成自评不会更新 FSRS 下次复习时间：'
            : '请根据回忆质量自评（同步更新 FSRS 下次复习时间）：'
        }}
      </div>
      <div class="rf-rating-grid">
        <el-button type="danger" plain :loading="submitting" @click="rate(1)">
          1 · 重来 (Again)
        </el-button>
        <el-button type="warning" plain :loading="submitting" @click="rate(2)">
          2 · 困难 (Hard)
        </el-button>
        <el-button type="success" plain :loading="submitting" @click="rate(3)">
          3 · 良好 (Good)
        </el-button>
        <el-button type="primary" plain :loading="submitting" @click="rate(4)">
          4 · 简单 (Easy)
        </el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rf-front-card,
.rf-back-card {
  padding: 16px;
  border-radius: 8px;
  border: 1px solid var(--rf-border);
  margin-bottom: 14px;
}

.rf-front-card {
  background: #f9fafb;
}

.rf-back-card {
  background: #f0f9ff;
  border-color: #bae6fd;
}

.rf-side-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--rf-text-muted);
  margin-bottom: 6px;
}

.rf-prompt {
  font-size: 17px;
  font-weight: 600;
  white-space: pre-wrap;
  line-height: 1.6;
}

.rf-back-text {
  font-size: 15px;
  white-space: pre-wrap;
  line-height: 1.7;
}

.rf-notes {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px dashed #bae6fd;
  font-size: 13px;
  color: #374151;
}

.rf-user-scratch {
  margin-bottom: 12px;
  padding: 10px 12px;
  background: #f9fafb;
  border-radius: 6px;
  font-size: 13px;
  white-space: pre-wrap;
}

.rf-scratch-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
  flex-wrap: wrap;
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
