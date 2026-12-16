<script setup lang="ts">
import type { CardDto, SubmitReviewResponse } from '@recall-flow/shared';
import { ElMessage } from 'element-plus';
import { computed, onMounted, ref, watch } from 'vue';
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

const route = useRoute();
const router = useRouter();

const deckId = computed(() => (route.params.id ? String(route.params.id) : undefined));
const queue = ref<CardDto[]>([]);
const currentIndex = ref(0);
const loading = ref(false);
const errorMessage = ref('');
const completedCount = ref(0);
const includeAllMode = ref(false);

const currentCard = computed(() => queue.value[currentIndex.value] ?? null);
const totalCount = computed(() => queue.value.length);
const progressPercent = computed(() => {
  if (totalCount.value === 0) return 100;
  return Math.round((completedCount.value / totalCount.value) * 100);
});

async function loadQueue(includeAll = false) {
  loading.value = true;
  errorMessage.value = '';
  includeAllMode.value = includeAll;
  try {
    const res = await fetchReviewQueue({
      deckId: deckId.value,
      includeAll,
    });
    queue.value = res.items;
    currentIndex.value = 0;
    completedCount.value = 0;
  } catch (err) {
    errorMessage.value = err instanceof ApiClientError ? err.message : '加载复习队列失败';
  } finally {
    loading.value = false;
  }
}

function handleCardCompleted(res: SubmitReviewResponse) {
  completedCount.value += 1;
  if (res.mode === 'flashcard') {
    ElMessage.success(
      res.schedule.scheduledDays > 0
        ? `已记录，下次复习在 ${res.schedule.scheduledDays} 天后`
        : '已记录复习进度',
    );
  }
  currentIndex.value += 1;
}

watch(deckId, () => loadQueue(false));
onMounted(() => loadQueue(false));
</script>

<template>
  <AppShell>
    <div class="rf-review-head">
      <div>
        <h1>{{ deckId ? '卡组专项复习' : '今日到期混刷' }}</h1>
        <p>
          {{
            deckId
              ? '按 FSRS 排期顺序复习当前卡组条目'
              : '跨卡组、跨模式连续复习今日所有到期条目'
          }}
        </p>
      </div>
      <div class="rf-head-actions">
        <el-button size="small" :loading="loading" @click="loadQueue(includeAllMode)">
          刷新队列
        </el-button>
        <el-button size="small" type="primary" plain @click="router.push('/decks')">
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
        <span class="rf-progress-text">{{ currentIndex + 1 }} / {{ totalCount }}</span>
      </div>

      <el-progress :percentage="progressPercent" :show-text="false" style="margin-bottom: 18px" />

      <ExactStudy
        v-if="currentCard.mode === 'exact'"
        :card="currentCard"
        @completed="handleCardCompleted"
      />
      <ClozeStudy
        v-else-if="currentCard.mode === 'cloze'"
        :card="currentCard"
        @completed="handleCardCompleted"
      />
      <FlashcardStudy
        v-else-if="currentCard.mode === 'flashcard'"
        :card="currentCard"
        @completed="handleCardCompleted"
      />
      <SemanticQaStudy
        v-else-if="currentCard.mode === 'semantic_qa'"
        :card="currentCard"
        @completed="handleCardCompleted"
      />
      <FeynmanStudy
        v-else-if="currentCard.mode === 'feynman'"
        :card="currentCard"
        @completed="handleCardCompleted"
      />
      <SpeechStudy
        v-else-if="currentCard.mode === 'speech'"
        :card="currentCard"
        @completed="handleCardCompleted"
      />
    </el-card>

    <el-card v-else shadow="never">
      <el-result
        icon="success"
        :title="completedCount > 0 ? '本轮复习已完成！' : '今日暂无到期条目'"
        :sub-title="
          completedCount > 0
            ? `本次共完成 ${completedCount} 条复习，FSRS 排期已全部更新。`
            : '可以前往卡组管理新建条目，或对单个卡组开启全量练习。'
        "
      >
        <template #extra>
          <el-button type="primary" @click="router.push('/decks')">前往卡组管理</el-button>
          <el-button v-if="deckId" @click="loadQueue(true)">全量练习本卡组</el-button>
          <el-button @click="loadQueue(false)">重新检查到期</el-button>
        </template>
      </el-result>
    </el-card>
  </AppShell>
</template>

<style scoped>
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
  gap: 8px;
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
</style>
