<script setup lang="ts">
import type { CardMode, ReviewLogSummary, ReviewStatsResponse } from '@recall-flow/shared';
import { ElMessage } from 'element-plus';
import { onMounted, ref } from 'vue';
import { ApiClientError } from '@/api/client';
import { fetchReviewStats, MODE_LABELS, RATING_LABELS } from '@/api/decks';
import AppShell from '@/components/AppShell.vue';

const stats = ref<ReviewStatsResponse | null>(null);
const loading = ref(false);

async function loadStats() {
  loading.value = true;
  try {
    stats.value = await fetchReviewStats();
  } catch (err) {
    ElMessage.error(err instanceof ApiClientError ? err.message : '加载统计失败');
  } finally {
    loading.value = false;
  }
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

function ratingTagType(rating: number): 'danger' | 'warning' | 'success' | 'primary' {
  if (rating === 1) return 'danger';
  if (rating === 2) return 'warning';
  if (rating === 3) return 'success';
  return 'primary';
}

function formatRecallConditions(row: ReviewLogSummary): string {
  const parts: string[] = [];
  const src = row.context?.queueSource;
  if (src === 'mixed') parts.push('跨卡组混刷');
  else if (src === 'deck') parts.push('卡组专项');
  else if (src === 'single') parts.push('单条直达');

  parts.push(row.hintLevelUsed > 0 ? `${row.hintLevelUsed}级提示` : '零提示');

  if (row.context?.usedTimedPressure) parts.push('限时');
  if (row.context?.clearedWorkingMemory) parts.push('清缓存');
  if (row.context?.warmedUpWithChunks) parts.push('分段热身');
  if ((row.context?.peekCount ?? 0) > 0) parts.push(`偷看${row.context!.peekCount}次`);

  if (row.durationMs !== null && row.durationMs > 0) {
    const sec = Math.max(1, Math.round(row.durationMs / 1000));
    parts.push(sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m${sec % 60}s`);
  }
  return parts.join(' · ');
}

onMounted(loadStats);
</script>

<template>
  <AppShell>
    <div class="rf-page-head">
      <h1>历史与统计</h1>
      <el-button size="small" :loading="loading" @click="loadStats">刷新</el-button>
    </div>

    <div class="rf-kpi-grid">
      <el-card shadow="never">
        <div class="rf-kpi-label">今日待复习</div>
        <div class="rf-kpi-value rf-kpi-due">{{ stats?.dueCount ?? '-' }}</div>
      </el-card>
      <el-card shadow="never">
        <div class="rf-kpi-label">今日已复习</div>
        <div class="rf-kpi-value rf-kpi-done">{{ stats?.reviewedTodayCount ?? '-' }}</div>
      </el-card>
      <el-card shadow="never">
        <div class="rf-kpi-label">总条目数</div>
        <div class="rf-kpi-value">{{ stats?.totalCardsCount ?? '-' }}</div>
      </el-card>
      <el-card shadow="never">
        <div class="rf-kpi-label">活跃卡组</div>
        <div class="rf-kpi-value">{{ stats?.totalDecksCount ?? '-' }}</div>
      </el-card>
    </div>

    <el-card shadow="never" style="margin-top: 16px">
      <template #header>
        <span>最近复习记录</span>
      </template>

      <el-empty v-if="!stats || stats.recentLogs.length === 0" description="暂无复习记录" />

      <el-table v-else :data="stats.recentLogs" size="small" style="width: 100%">
        <el-table-column label="时间" width="120">
          <template #default="{ row }">{{ formatTime(row.reviewedAt) }}</template>
        </el-table-column>
        <el-table-column prop="deckName" label="卡组" min-width="110" />
        <el-table-column label="条目" min-width="180">
          <template #default="{ row }">
            {{ row.cardTitle || row.cardPrompt }}
          </template>
        </el-table-column>
        <el-table-column label="模式" width="95">
          <template #default="{ row }">
            {{ MODE_LABELS[row.mode as CardMode] ?? row.mode }}
          </template>
        </el-table-column>
        <el-table-column label="评级" width="115">
          <template #default="{ row }">
            <el-tag :type="ratingTagType(row.rating)" size="small">
              {{ RATING_LABELS[row.rating] ?? row.rating }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="回忆条件" min-width="190">
          <template #default="{ row }">
            <span class="rf-cond-text">{{ formatRecallConditions(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="下次间隔" width="90">
          <template #default="{ row }">
            {{ row.scheduledDays > 0 ? `${row.scheduledDays} 天` : '短时巩固' }}
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </AppShell>
</template>

<style scoped>
.rf-page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}

.rf-page-head h1 {
  margin: 0;
  font-size: 22px;
}

.rf-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 12px;
}

.rf-kpi-label {
  font-size: 13px;
  color: var(--rf-text-muted);
  margin-bottom: 6px;
}

.rf-kpi-value {
  font-size: 28px;
  font-weight: 700;
}

.rf-kpi-due {
  color: #f56c6c;
}

.rf-kpi-done {
  color: #67c23a;
}

.rf-cond-text {
  font-size: 12px;
  color: var(--rf-text-muted);
}
</style>
