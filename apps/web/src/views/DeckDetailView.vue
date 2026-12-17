<script setup lang="ts">
import type { CardDto, CardMode, DeckSummary, MasteryTier } from '@recall-flow/shared';
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onMounted, ref } from 'vue';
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
  const diffSec = Math.ceil((ts - Date.now()) / 1000);
  if (diffSec <= 0) return '已到期';
  if (diffSec < 60) return `${diffSec} 秒后`;
  if (diffSec < 3600) return `${Math.max(1, Math.round(diffSec / 60))} 分钟后`;
  if (diffSec < 86400) return `${Math.max(1, Math.round(diffSec / 3600))} 小时后`;
  return `${Math.round(diffSec / 86400)} 天后`;
}

function scheduleStateLabel(state: number): string | null {
  if (state === 1) return '短时巩固中';
  if (state === 3) return '重学中';
  return null;
}

function masteryTagType(tier: MasteryTier): 'info' | 'warning' | 'primary' | 'success' {
  if (tier === 'high_interference') return 'success';
  if (tier === 'low_interference') return 'primary';
  if (tier === 'prompt_assisted') return 'warning';
  return 'info';
}

onMounted(loadData);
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
        <p v-if="deck">{{ deck.description || '暂无描述' }} · 共 {{ deck.cardCount }} 条，到期 {{ deck.dueCount }} 条</p>
      </div>
      <div class="rf-detail-actions">
        <el-button @click="router.push(`/decks/${deckId}/review`)">开始专项复习</el-button>
        <el-button type="primary" @click="openCreate">新建条目</el-button>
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
        <div class="rf-card-row-top">
          <div class="rf-card-meta">
            <el-tag size="small" effect="light">{{ MODE_LABELS[card.mode] }}</el-tag>
            <el-tag
              size="small"
              :type="card.schedule.due <= Date.now() ? 'danger' : 'info'"
              effect="plain"
            >
              {{ formatDue(card.schedule.due) }}
            </el-tag>
            <el-tag
              v-if="scheduleStateLabel(card.schedule.state)"
              size="small"
              :type="card.schedule.state === 3 ? 'warning' : 'success'"
              effect="plain"
            >
              {{ scheduleStateLabel(card.schedule.state) }}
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
          <div>
            <el-button
              size="small"
              text
              type="primary"
              @click="router.push({ path: `/decks/${deckId}/review`, query: { cardId: card.id } })"
            >
              复习
            </el-button>
            <el-button size="small" text @click="openEdit(card)">编辑</el-button>
            <el-button size="small" text type="danger" @click="onDelete(card)">删除</el-button>
          </div>
        </div>
        <div v-if="card.title" class="rf-card-title">{{ card.title }}</div>
        <div class="rf-card-prompt">{{ card.prompt }}</div>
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
  gap: 8px;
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

.rf-card-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.rf-card-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.rf-card-reps {
  font-size: 12px;
  color: var(--rf-text-muted);
}

.rf-card-title {
  font-weight: 600;
  margin-bottom: 4px;
}

.rf-card-prompt {
  font-size: 14px;
  color: #374151;
  white-space: pre-wrap;
}
</style>
