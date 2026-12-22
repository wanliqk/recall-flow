<script setup lang="ts">
import type { CardDto, ReviewContext, SubmitReviewResponse } from '@recall-flow/shared';
import { ElMessage } from 'element-plus';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiClientError } from '@/api/client';
import { fetchReviewQueue, MODE_LABELS } from '@/api/decks';
import AppShell from '@/components/AppShell.vue';
import ClozeStudy from '@/components/review/ClozeStudy.vue';
import ExactStudy from '@/components/review/ExactStudy.vue';
import FeynmanStudy from '@/components/review/FeynmanStudy.vue';
import FlashcardStudy from '@/components/review/FlashcardStudy.vue';
import SemanticQaStudy from '@/components/review/SemanticQaStudy.vue';
import SpeechStudy from '@/components/review/SpeechStudy.vue';
import { useMobile } from '@/composables/useMobile';

const route = useRoute();
const router = useRouter();
const { isMobile, isTouchDevice } = useMobile();

const deckId = computed(() => (route.params.id ? String(route.params.id) : undefined));
const cardId = computed(() =>
  typeof route.query.cardId === 'string' && route.query.cardId ? route.query.cardId : undefined,
);
const isSingleCardMode = computed(() => Boolean(cardId.value));
const queue = ref<CardDto[]>([]);
const currentIndex = ref(0);
const loading = ref(false);
const errorMessage = ref('');
const completedCount = ref(0);
const includeAllMode = ref(false);
const updateFsrs = ref(true);
const currentCardSubmitted = ref(false);
const lastSubmitRecorded = ref(true);
const sessionRoundKey = ref(0);
const nextShortTermDueAt = ref<number | null>(null);
const upcomingShortTermCount = ref(0);
const nowTick = ref(Date.now());
let countdownTimerId: ReturnType<typeof setInterval> | null = null;

// Brown-Peterson working-memory distractor during short-term countdown
interface DistractorProblem {
  expression: string;
  answer: number;
}
const distractorProblem = ref<DistractorProblem>(createDistractorProblem());
const distractorInput = ref('');
const distractorFeedback = ref('');
const distractorSolvedCount = ref(0);
const clearedWorkingMemoryForNext = ref(false);

function createDistractorProblem(): DistractorProblem {
  const kind = Math.floor(Math.random() * 3);
  if (kind === 0) {
    const a = 23 + Math.floor(Math.random() * 65);
    const b = 12 + Math.floor(Math.random() * 45);
    return { expression: `${a} + ${b}`, answer: a + b };
  }
  if (kind === 1) {
    const a = 45 + Math.floor(Math.random() * 54);
    const b = 13 + Math.floor(Math.random() * (a - 20));
    return { expression: `${a} - ${b}`, answer: a - b };
  }
  const a = 11 + Math.floor(Math.random() * 9);
  const b = 3 + Math.floor(Math.random() * 7);
  return { expression: `${a} × ${b}`, answer: a * b };
}

function submitDistractor() {
  const raw = distractorInput.value.trim();
  if (!raw) return;
  const parsed = Number.parseInt(raw, 10);
  if (parsed === distractorProblem.value.answer) {
    distractorSolvedCount.value += 1;
    clearedWorkingMemoryForNext.value = true;
    distractorFeedback.value = `✓ 正确（已清缓存 ${distractorSolvedCount.value} 题）`;
  } else {
    distractorSolvedCount.value += 1;
    clearedWorkingMemoryForNext.value = true;
    distractorFeedback.value = `答案是 ${distractorProblem.value.answer}，换一题继续清缓存`;
  }
  distractorInput.value = '';
  distractorProblem.value = createDistractorProblem();
}

const currentCard = computed(() => queue.value[currentIndex.value] ?? null);
const currentDeckName = computed(
  () => currentCard.value?.deckName ?? queue.value[0]?.deckName ?? '当前卡组',
);
const effectivePracticeOnly = computed(() => isSingleCardMode.value && !updateFsrs.value);
const currentReviewContext = computed<ReviewContext>(() => ({
  queueSource: isSingleCardMode.value ? 'single' : deckId.value ? 'deck' : 'mixed',
  ...(clearedWorkingMemoryForNext.value ? { clearedWorkingMemory: true } : {}),
}));
const totalCount = computed(() => queue.value.length);
const progressPercent = computed(() => {
  if (totalCount.value === 0) return 100;
  return Math.round((completedCount.value / totalCount.value) * 100);
});

const shortTermRemainingSec = computed(() => {
  if (!nextShortTermDueAt.value) return null;
  return Math.max(0, Math.ceil((nextShortTermDueAt.value - nowTick.value) / 1000));
});

function formatIntervalSec(sec: number): string {
  const s = Math.max(1, Math.round(sec));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时`;
  return `${Math.round(s / 86400)} 天`;
}

function formatCountdown(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function stopCountdownTimer() {
  if (countdownTimerId !== null) {
    clearInterval(countdownTimerId);
    countdownTimerId = null;
  }
}

function syncCountdownTimer() {
  stopCountdownTimer();
  if (!currentCard.value && nextShortTermDueAt.value !== null) {
    distractorProblem.value = createDistractorProblem();
    distractorInput.value = '';
    distractorFeedback.value = '';
    distractorSolvedCount.value = 0;
    nowTick.value = Date.now();
    countdownTimerId = setInterval(() => {
      nowTick.value = Date.now();
      if (nextShortTermDueAt.value !== null && nowTick.value >= nextShortTermDueAt.value) {
        stopCountdownTimer();
        void loadQueue(false, { preserveCompleted: true });
      }
    }, 1000);
  }
}

async function loadQueue(
  includeAll = false,
  options?: { preserveCompleted?: boolean; learnAheadSec?: number },
) {
  stopCountdownTimer();
  loading.value = true;
  errorMessage.value = '';
  includeAllMode.value = includeAll;
  try {
    const res = await fetchReviewQueue({
      cardId: cardId.value,
      deckId: deckId.value,
      includeAll,
      learnAheadSec: options?.learnAheadSec,
    });
    queue.value = res.items;
    currentIndex.value = 0;
    currentCardSubmitted.value = false;
    sessionRoundKey.value += 1;
    if (!options?.preserveCompleted) {
      completedCount.value = 0;
    }
    nextShortTermDueAt.value = res.nextShortTermDueAt ?? null;
    upcomingShortTermCount.value = res.upcomingShortTermCount ?? 0;

    if (cardId.value && res.items[0]) {
      // Auto-select default based on due status: due/new (or explicit learn-ahead short-term) -> update FSRS
      const dueNow = res.items[0].schedule.due <= Date.now();
      const isLearnAheadShortTerm =
        Boolean(options?.learnAheadSec) &&
        (res.items[0].schedule.state === 1 || res.items[0].schedule.state === 3);
      updateFsrs.value = dueNow || isLearnAheadShortTerm;
    } else {
      updateFsrs.value = true;
    }
  } catch (err) {
    errorMessage.value = err instanceof ApiClientError ? err.message : '加载复习队列失败';
  } finally {
    loading.value = false;
    syncCountdownTimer();
  }
}

function handleCardCompleted(res: SubmitReviewResponse) {
  currentCardSubmitted.value = false;
  completedCount.value += 1;
  lastSubmitRecorded.value = res.recorded;
  clearedWorkingMemoryForNext.value = false;
  const intervalSec = Math.max(1, Math.round((res.schedule.due - res.schedule.updatedAt) / 1000));
  const isShortTerm = res.schedule.state === 1 || res.schedule.state === 3;

  if (!res.recorded) {
    if (res.mode === 'flashcard') {
      ElMessage.success('已完成练习（未更新 FSRS 排期）');
    }
  } else {
    ElMessage.success(
      isShortTerm
        ? `已记录，将在 ${formatIntervalSec(intervalSec)}后进行短时巩固`
        : `已记录，下次复习在 ${formatIntervalSec(intervalSec)}后`,
    );
    if (isShortTerm) {
      if (nextShortTermDueAt.value === null || res.schedule.due < nextShortTermDueAt.value) {
        nextShortTermDueAt.value = res.schedule.due;
      }
      upcomingShortTermCount.value = Math.max(1, upcomingShortTermCount.value);
    }
  }

  currentIndex.value += 1;

  if (currentIndex.value >= queue.value.length) {
    if (isSingleCardMode.value) {
      if (res.recorded && isShortTerm) {
        nextShortTermDueAt.value = res.schedule.due;
        upcomingShortTermCount.value = 1;
        syncCountdownTimer();
      } else {
        nextShortTermDueAt.value = null;
        upcomingShortTermCount.value = 0;
      }
    } else {
      // Check immediately if any 15s/30s short-term card already became due while finishing this batch
      void loadQueue(false, { preserveCompleted: true });
    }
  }
}

watch([deckId, cardId], () => loadQueue(false));
onMounted(() => loadQueue(false));
onBeforeUnmount(stopCountdownTimer);
</script>

<template>
  <AppShell>
    <el-breadcrumb v-if="deckId" separator="/" class="rf-breadcrumb">
      <el-breadcrumb-item :to="{ path: '/decks' }">卡组管理</el-breadcrumb-item>
      <el-breadcrumb-item :to="{ path: `/decks/${deckId}` }">
        {{ currentDeckName }}
      </el-breadcrumb-item>
      <el-breadcrumb-item>{{ isSingleCardMode ? '单条复习' : '专项复习' }}</el-breadcrumb-item>
    </el-breadcrumb>

    <div class="rf-review-head">
      <div>
        <h1>{{ isSingleCardMode ? '单条复习' : deckId ? '卡组专项复习' : '今日到期混刷' }}</h1>
        <p>
          {{
            isSingleCardMode
              ? updateFsrs
                ? '正式复习模式：提交后将同步更新 FSRS 排期'
                : '仅练习模式：提交后仅做判定反馈，不改动 FSRS 排期'
              : deckId
                ? '按 FSRS 排期顺序复习当前卡组条目'
                : '跨卡组、跨模式连续复习今日所有到期条目'
          }}
        </p>
      </div>
      <div class="rf-head-actions">
        <div v-if="isSingleCardMode && currentCard" class="rf-fsrs-switch">
          <el-switch
            v-model="updateFsrs"
            size="small"
            :disabled="currentCardSubmitted"
            active-text="更新 FSRS"
            inactive-text="仅练习"
          />
        </div>
        <el-popover
          v-if="!isMobile && !isTouchDevice"
          placement="bottom-end"
          trigger="hover"
          :width="300"
        >
          <template #reference>
            <el-button size="small" text>⌨ 快捷键</el-button>
          </template>
          <div class="rf-shortcut-list">
            <div class="rf-shortcut-row"><kbd>Ctrl + Enter</kbd><span>提交判定 / 核对 / 发送 / 翻面</span></div>
            <div class="rf-shortcut-row"><kbd>Alt + V</kbd><span>开始 / 停止语音输入</span></div>
            <div class="rf-shortcut-row"><kbd>Space / Enter</kbd><span>开始练习 / 重背 / 下一句 / 下一题</span></div>
            <div class="rf-shortcut-row"><kbd>1 / 2 / 3 / 4</kbd><span>闪卡与费曼一键自评</span></div>
            <div class="rf-shortcut-row"><kbd>R</kbd><span>进入滚雪球累计口述 / 默写</span></div>
            <div class="rf-shortcut-row"><kbd>← / →</kbd><span>分段预览切换上一句 / 下一句</span></div>
            <div class="rf-shortcut-row"><kbd>Esc</kbd><span>退出输入框 / 返回当前段预览</span></div>
          </div>
        </el-popover>
        <el-button
          v-if="!isSingleCardMode"
          size="small"
          :loading="loading"
          @click="loadQueue(includeAllMode)"
        >
          刷新队列
        </el-button>
        <el-button
          v-if="isSingleCardMode && !deckId"
          size="small"
          @click="router.push('/decks')"
        >
          返回卡组
        </el-button>
        <el-button
          v-else-if="!isSingleCardMode"
          size="small"
          type="primary"
          plain
          @click="router.push('/decks')"
        >
          管理卡组
        </el-button>
      </div>
    </div>

    <el-alert
      v-if="errorMessage"
      :title="errorMessage"
      type="error"
      show-icon
      style="margin-bottom: 16px"
    />

    <el-skeleton v-if="loading && queue.length === 0" :rows="5" animated />

    <el-card v-else-if="currentCard" shadow="never" class="rf-study-card">
      <div class="rf-progress-row">
        <div class="rf-card-badges">
          <el-tag size="small" effect="dark">{{ MODE_LABELS[currentCard.mode] }}</el-tag>
          <el-tag v-if="currentCard.deckName" size="small" type="info" effect="plain">
            {{ currentCard.deckName }}
          </el-tag>
          <span v-if="currentCard.title" class="rf-card-title">{{ currentCard.title }}</span>
        </div>
        <span v-if="!isSingleCardMode" class="rf-progress-text">
          {{ currentIndex + 1 }} / {{ totalCount }}
        </span>
      </div>

      <el-progress
        v-if="!isSingleCardMode"
        :percentage="progressPercent"
        :show-text="false"
        style="margin-bottom: 18px"
      />

      <ExactStudy
        v-if="currentCard.mode === 'exact'"
        :key="`${currentCard.id}-${sessionRoundKey}`"
        :card="currentCard"
        :practice-only="effectivePracticeOnly"
        :review-context="currentReviewContext"
        @completed="handleCardCompleted"
      />
      <ClozeStudy
        v-else-if="currentCard.mode === 'cloze'"
        :key="`${currentCard.id}-${sessionRoundKey}`"
        :card="currentCard"
        :practice-only="effectivePracticeOnly"
        :review-context="currentReviewContext"
        @completed="handleCardCompleted"
      />
      <FlashcardStudy
        v-else-if="currentCard.mode === 'flashcard'"
        :key="`${currentCard.id}-${sessionRoundKey}`"
        :card="currentCard"
        :practice-only="effectivePracticeOnly"
        :review-context="currentReviewContext"
        @completed="handleCardCompleted"
      />
      <SemanticQaStudy
        v-else-if="currentCard.mode === 'semantic_qa'"
        :key="`${currentCard.id}-${sessionRoundKey}`"
        :card="currentCard"
        :practice-only="effectivePracticeOnly"
        :review-context="currentReviewContext"
        @completed="handleCardCompleted"
      />
      <FeynmanStudy
        v-else-if="currentCard.mode === 'feynman'"
        :key="`${currentCard.id}-${sessionRoundKey}`"
        :card="currentCard"
        :practice-only="effectivePracticeOnly"
        :review-context="currentReviewContext"
        @completed="handleCardCompleted"
      />
      <SpeechStudy
        v-else-if="currentCard.mode === 'speech'"
        :key="`${currentCard.id}-${sessionRoundKey}`"
        :card="currentCard"
        :practice-only="effectivePracticeOnly"
        :is-single-card="isSingleCardMode"
        :review-context="currentReviewContext"
        @completed="handleCardCompleted"
        @result-shown="currentCardSubmitted = $event"
      />
    </el-card>

    <el-card v-else shadow="never">
      <el-result
        v-if="nextShortTermDueAt !== null && shortTermRemainingSec !== null"
        icon="info"
        :title="`短时巩固倒计时 ${formatCountdown(shortTermRemainingSec)}`"
        :sub-title="
          isSingleCardMode
            ? `该条目处于短时记忆巩固阶段，${formatIntervalSec(shortTermRemainingSec)}后自动弹出下一轮检验。`
            : `还有 ${upcomingShortTermCount} 条学习中卡片，下一条将在 ${formatIntervalSec(shortTermRemainingSec)}后自动弹出。`
        "
      >
        <template #extra>
          <div class="rf-distractor-box">
            <div class="rf-distractor-head">
              <span>抗干扰清缓存（防止默念硬撑，到点自动切回原卡）</span>
              <el-tag v-if="distractorSolvedCount > 0" size="small" type="success" effect="light">
                已清缓存 {{ distractorSolvedCount }} 题
              </el-tag>
            </div>
            <div class="rf-distractor-body">
              <span class="rf-distractor-expr">{{ distractorProblem.expression }} =</span>
              <el-input
                v-model="distractorInput"
                size="small"
                placeholder="心算结果"
                style="width: 110px"
                @keyup.enter="submitDistractor"
              />
              <el-button size="small" type="primary" plain @click="submitDistractor">
                确认
              </el-button>
            </div>
            <div v-if="distractorFeedback" class="rf-distractor-feedback">
              {{ distractorFeedback }}
            </div>
          </div>

          <div class="rf-countdown-actions">
            <el-button
              type="primary"
              @click="loadQueue(false, { preserveCompleted: true, learnAheadSec: 1800 })"
            >
              不等了，立即复习
            </el-button>
            <el-button
              v-if="isSingleCardMode"
              @click="router.push(deckId ? `/decks/${deckId}` : '/decks')"
            >
              返回卡组
            </el-button>
            <el-button v-else @click="router.push('/decks')">前往卡组管理</el-button>
          </div>
        </template>
      </el-result>

      <el-result
        v-else
        icon="success"
        :title="
          completedCount > 0
            ? isSingleCardMode
              ? lastSubmitRecorded
                ? '单条复习已完成！'
                : '单条练习已完成！'
              : '本轮复习已完成！'
            : '今日暂无到期条目'
        "
        :sub-title="
          completedCount > 0
            ? isSingleCardMode
              ? lastSubmitRecorded
                ? '本次结果已记录，FSRS 排期已更新。'
                : '本次为仅练习模式，未改动 FSRS 排期。'
              : `本次共完成 ${completedCount} 条复习，FSRS 排期已全部更新。`
            : '可以前往卡组管理新建条目，或对单个卡组开启全量练习。'
        "
      >
        <template #extra>
          <template v-if="isSingleCardMode">
            <el-button type="primary" @click="loadQueue(false)">再练一遍</el-button>
            <el-button @click="router.push(deckId ? `/decks/${deckId}` : '/decks')">
              返回卡组
            </el-button>
          </template>
          <template v-else>
            <el-button type="primary" @click="router.push('/decks')">前往卡组管理</el-button>
            <el-button v-if="deckId" @click="loadQueue(true)">全量练习本卡组</el-button>
            <el-button @click="loadQueue(false)">重新检查到期</el-button>
          </template>
        </template>
      </el-result>
    </el-card>
  </AppShell>
</template>

<style scoped>
.rf-breadcrumb {
  margin-bottom: 12px;
}

.rf-review-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}

.rf-review-head h1 {
  margin: 0 0 4px;
  font-size: 22px;
}

.rf-review-head p {
  margin: 0;
  font-size: 13px;
  color: var(--rf-text-muted);
}

.rf-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.rf-fsrs-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  background: #f9fafb;
  border: 1px solid var(--rf-border);
  border-radius: 6px;
}

.rf-progress-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}

.rf-card-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rf-card-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--rf-text);
}

.rf-progress-text {
  font-size: 13px;
  color: var(--rf-text-muted);
}

.rf-distractor-box {
  max-width: 420px;
  margin: 0 auto 16px;
  padding: 12px 14px;
  background: #f9fafb;
  border: 1px solid var(--rf-border);
  border-radius: 8px;
  text-align: left;
}

.rf-distractor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--rf-text-muted);
  margin-bottom: 10px;
}

.rf-distractor-body {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.rf-distractor-expr {
  font-size: 18px;
  font-weight: 700;
  color: var(--rf-text);
  font-variant-numeric: tabular-nums;
}

.rf-distractor-feedback {
  margin-top: 8px;
  font-size: 12px;
  color: #15803d;
  text-align: center;
}

.rf-countdown-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rf-shortcut-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: #374151;
}

.rf-shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.rf-shortcut-row kbd {
  padding: 2px 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  background: #f3f4f6;
  border: 1px solid #d1d5db;
  border-radius: 4px;
  color: #111827;
  white-space: nowrap;
}

@media (max-width: 640px) {
  .rf-review-head {
    margin-bottom: 12px;
  }

  .rf-review-head h1 {
    font-size: 19px;
  }

  .rf-head-actions {
    width: 100%;
    justify-content: space-between;
  }

  .rf-distractor-body {
    flex-wrap: wrap;
  }
}
</style>
