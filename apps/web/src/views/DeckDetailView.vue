<script setup lang="ts">
import type { CardDto, CardMode, DeckSummary, MasteryTier } from '@recall-flow/shared';
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiClientError } from '@/api/client';
import { deleteCard, getDeck, listCards, MODE_LABELS } from '@/api/decks';
import AppShell from '@/components/AppShell.vue';
import CardFormDialog from '@/components/CardFormDialog.vue';

const route = useRoute();
const router = useRouter();
const deckId = computed(() => String(route.params.id));

const deck = ref<DeckSummary | null>(null);
const cards = ref<CardDto[]>([]);
const loading = ref(false);
const modeFilter = ref<CardMode | ''>('');
const searchQuery = ref('');

const dialogVisible = ref(false);
const editingCard = ref<CardDto | null>(null);
const nowTick = ref(Date.now());
let tickTimerId: ReturnType<typeof setInterval> | null = null;

const hasDueCards = computed(() => (deck.value?.dueCount ?? 0) > 0);

async function loadData() {
  loading.value = true;
  try {
    const [deckRes, cardsRes] = await Promise.all([
      getDeck(deckId.value),
      listCards({
        deckId: deckId.value,
        mode: modeFilter.value || undefined,
        search: searchQuery.value || undefined,
      }),
    ]);
    deck.value = deckRes.deck;
    cards.value = cardsRes.items;
  } catch (err) {
    ElMessage.error(err instanceof ApiClientError ? err.message : '加载卡组失败');
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingCard.value = null;
  dialogVisible.value = true;
}

function openEdit(card: CardDto) {
  editingCard.value = card;
  dialogVisible.value = true;
}

async function onDelete(card: CardDto) {
  try {
    await ElMessageBox.confirm(`确定删除条目「${card.title || card.prompt.slice(0, 20)}」吗？`, '删除确认', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }

  try {
    await deleteCard(card.id);
    ElMessage.success('条目已删除');
    await loadData();
  } catch (err) {
    ElMessage.error(err instanceof ApiClientError ? err.message : '删除失败');
  }
}

function formatDue(ts: number): string {
  const diffSec = Math.ceil((ts - nowTick.value) / 1000);
  if (diffSec <= 0) return '已到期';
  if (diffSec < 60) return `${diffSec} 秒后`;
  if (diffSec < 3600) return `${Math.max(1, Math.round(diffSec / 60))} 分钟后`;
  if (diffSec < 86400) return `${Math.max(1, Math.round(diffSec / 3600))} 小时后`;
  return `${Math.round(diffSec / 86400)} 天后`;
}

function getScheduleBadge(card: CardDto): {
  label: string;
  type: 'danger' | 'warning' | 'info';
} {
  const dueNow = card.schedule.due <= nowTick.value;
  const dueText = formatDue(card.schedule.due);
  if (card.schedule.state === 3) {
    return { label: `重学中 · ${dueText}`, type: 'danger' };
  }
  if (card.schedule.state === 1) {
    return { label: `短时巩固 · ${dueText}`, type: 'warning' };
  }
  return {
    label: dueNow ? '已到期' : `${dueText}复习`,
    type: dueNow ? 'danger' : 'info',
  };
}

function masteryTagType(tier: MasteryTier): 'info' | 'warning' | 'primary' | 'success' {
  if (tier === 'high_interference') return 'success';
  if (tier === 'low_interference') return 'primary';
  if (tier === 'prompt_assisted') return 'warning';
  return 'info';
}

onMounted(() => {
  void loadData();
  tickTimerId = setInterval(() => {
    nowTick.value = Date.now();
  }, 5000);
});

onBeforeUnmount(() => {
  if (tickTimerId !== null) {
    clearInterval(tickTimerId);
    tickTimerId = null;
  }
});
</script>

<template>
  <AppShell>
    <el-breadcrumb separator="/" class="rf-breadcrumb">
      <el-breadcrumb-item :to="{ path: '/decks' }">卡组管理</el-breadcrumb-item>
      <el-breadcrumb-item>{{ deck?.name ?? '卡组详情' }}</el-breadcrumb-item>
    </el-breadcrumb>

    <div class="rf-detail-head">
      <div>
        <h1>{{ deck?.name ?? '卡组详情' }}</h1>
        <p v-if="deck">
          <template v-if="deck.description">{{ deck.description }} · </template>
          共 {{ deck.cardCount }} 条，到期 {{ deck.dueCount }} 条
        </p>
      </div>
      <div class="rf-detail-actions">
        <el-button
          :type="hasDueCards ? 'primary' : 'default'"
          @click="router.push(`/decks/${deckId}/review`)"
        >
          {{ hasDueCards ? `开始专项复习 (${deck!.dueCount})` : '开始专项复习' }}
        </el-button>
        <el-button :type="hasDueCards ? 'default' : 'primary'" @click="openCreate">
          新建条目
        </el-button>
      </div>
    </div>

    <div class="rf-filters">
      <el-select
        v-model="modeFilter"
        placeholder="全部模式"
        clearable
        style="width: 150px"
        @change="loadData"
      >
        <el-option label="精确背诵" value="exact" />
        <el-option label="挖空填空" value="cloze" />
        <el-option label="闪卡" value="flashcard" />
        <el-option label="面试问答" value="semantic_qa" />
        <el-option label="费曼口述" value="feynman" />
        <el-option label="口述讲稿" value="speech" />
      </el-select>

      <el-input
        v-model="searchQuery"
        placeholder="搜索标题或内容..."
        clearable
        style="max-width: 260px"
        @keyup.enter="loadData"
        @clear="loadData"
      />
      <el-button @click="loadData">筛选</el-button>
    </div>

    <el-skeleton v-if="loading && cards.length === 0" :rows="4" animated />

    <el-empty v-else-if="cards.length === 0" description="该卡组暂无条目">
      <el-button type="primary" @click="openCreate">新建第一条卡片</el-button>
    </el-empty>

    <div v-else class="rf-card-list">
      <el-card v-for="card in cards" :key="card.id" shadow="never" class="rf-card-row">
        <div class="rf-card-layout">
          <div class="rf-card-main">
            <div class="rf-card-title">{{ card.title || card.prompt }}</div>
            <div v-if="card.title" class="rf-card-prompt">{{ card.prompt }}</div>
            <div class="rf-card-meta">
              <el-tag size="small" type="info" effect="plain">
                {{ MODE_LABELS[card.mode] }}
              </el-tag>
              <el-tag
                size="small"
                :type="getScheduleBadge(card).type"
                effect="plain"
              >
                {{ getScheduleBadge(card).label }}
              </el-tag>
              <el-tooltip
                v-if="card.mastery"
                :content="card.mastery.evidenceSummary"
                placement="top"
              >
                <el-tag
                  size="small"
                  :type="masteryTagType(card.mastery.tier)"
                  effect="light"
                  style="cursor: default"
                >
                  {{ card.mastery.label }}
                </el-tag>
              </el-tooltip>
              <span class="rf-card-reps">已复习 {{ card.schedule.reps }} 次</span>
            </div>
          </div>

          <div class="rf-card-actions">
            <el-button
              size="small"
              :type="card.schedule.due <= nowTick ? 'primary' : 'default'"
              plain
              @click="router.push({ path: `/decks/${deckId}/review`, query: { cardId: card.id } })"
            >
              复习
            </el-button>
            <el-button size="small" text @click="openEdit(card)">编辑</el-button>
            <el-button size="small" text type="danger" @click="onDelete(card)">删除</el-button>
          </div>
        </div>
      </el-card>
    </div>

    <CardFormDialog
      v-model="dialogVisible"
      :deck-id="deckId"
      :editing-card="editingCard"
      @saved="loadData"
    />
  </AppShell>
</template>

<style scoped>
.rf-breadcrumb {
  margin-bottom: 12px;
}

.rf-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}

.rf-detail-head h1 {
  margin: 0 0 4px;
  font-size: 22px;
}

.rf-detail-head p {
  margin: 0;
  font-size: 13px;
  color: var(--rf-text-muted);
}

.rf-detail-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.rf-detail-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.rf-filters {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}

.rf-card-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.rf-card-layout {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.rf-card-main {
  flex: 1;
  min-width: 0;
}

.rf-card-title {
  font-size: 15px;
  font-weight: 600;
  color: #111827;
  line-height: 1.5;
  word-break: break-word;
}

.rf-card-prompt {
  margin-top: 4px;
  font-size: 13px;
  color: #4b5563;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.rf-card-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 10px;
}

.rf-card-reps {
  font-size: 12px;
  color: var(--rf-text-muted);
  margin-left: 2px;
}

.rf-card-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.rf-card-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

@media (max-width: 640px) {
  .rf-detail-head h1 {
    font-size: 19px;
  }

  .rf-detail-actions {
    width: 100%;
  }

  .rf-detail-actions :deep(.el-button) {
    flex: 1;
  }

  .rf-filters > :deep(.el-select),
  .rf-filters > :deep(.el-input) {
    width: 100% !important;
    max-width: 100% !important;
  }

  .rf-card-layout {
    flex-direction: column;
    gap: 10px;
  }

  .rf-card-actions {
    width: 100%;
    padding-top: 8px;
    border-top: 1px dashed #eef0f4;
    justify-content: flex-end;
    gap: 8px;
  }
}
</style>
