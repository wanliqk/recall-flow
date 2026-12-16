<script setup lang="ts">
import type { DeckSummary } from '@recall-flow/shared';
import { ElMessage, ElMessageBox } from 'element-plus';
import { onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ApiClientError } from '@/api/client';
import { createDeck, deleteDeck, listDecks, updateDeck } from '@/api/decks';
import AppShell from '@/components/AppShell.vue';

const router = useRouter();
const decks = ref<DeckSummary[]>([]);
const loading = ref(false);
const dialogVisible = ref(false);
const saving = ref(false);
const editingDeck = ref<DeckSummary | null>(null);

const form = reactive({
  name: '',
  description: '',
});

async function loadDecks() {
  loading.value = true;
  try {
    const res = await listDecks();
    decks.value = res.items;
  } catch (err) {
    ElMessage.error(err instanceof ApiClientError ? err.message : '加载卡组失败');
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingDeck.value = null;
  form.name = '';
  form.description = '';
  dialogVisible.value = true;
}

function openEdit(deck: DeckSummary) {
  editingDeck.value = deck;
  form.name = deck.name;
  form.description = deck.description;
  dialogVisible.value = true;
}

async function onSave() {
  if (!form.name.trim()) {
    ElMessage.warning('请输入卡组名称');
    return;
  }
  saving.value = true;
  try {
    if (editingDeck.value) {
      await updateDeck(editingDeck.value.id, {
        name: form.name.trim(),
        description: form.description.trim(),
      });
      ElMessage.success('卡组已更新');
    } else {
      await createDeck({
        name: form.name.trim(),
        description: form.description.trim(),
      });
      ElMessage.success('卡组已创建');
    }
    dialogVisible.value = false;
    await loadDecks();
  } catch (err) {
    ElMessage.error(err instanceof ApiClientError ? err.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

async function onDelete(deck: DeckSummary) {
  try {
    await ElMessageBox.confirm(
      `确定删除卡组「${deck.name}」吗？其下所有条目与复习记录将一并删除。`,
      '删除确认',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  try {
    await deleteDeck(deck.id);
    ElMessage.success('卡组已删除');
    await loadDecks();
  } catch (err) {
    ElMessage.error(err instanceof ApiClientError ? err.message : '删除失败');
  }
}

onMounted(loadDecks);
</script>

<template>
  <AppShell>
    <div class="rf-page-head">
      <div>
        <h1>卡组管理</h1>
        <p>按主题组织记忆条目，支持进入单卡组专项练习或全部混刷</p>
      </div>
      <el-button type="primary" @click="openCreate">新建卡组</el-button>
    </div>

    <el-skeleton v-if="loading && decks.length === 0" :rows="4" animated />

    <el-empty
      v-else-if="decks.length === 0"
      description="还没有卡组，先创建一个卡组开始建卡吧"
    >
      <el-button type="primary" @click="openCreate">新建第一个卡组</el-button>
    </el-empty>

    <div v-else class="rf-deck-grid">
      <el-card v-for="deck in decks" :key="deck.id" shadow="hover" class="rf-deck-card">
        <div class="rf-deck-top">
          <h3 class="rf-deck-name">{{ deck.name }}</h3>
          <el-tag :type="deck.dueCount > 0 ? 'danger' : 'success'" size="small">
            到期 {{ deck.dueCount }} / 共 {{ deck.cardCount }}
          </el-tag>
        </div>

        <p class="rf-deck-desc">{{ deck.description || '暂无描述' }}</p>

        <div class="rf-deck-actions">
          <div class="rf-deck-actions-main">
            <el-button
              type="primary"
              size="small"
              @click="router.push(`/decks/${deck.id}/review`)"
            >
              专项复习
            </el-button>
            <el-button size="small" @click="router.push(`/decks/${deck.id}`)">
              管理条目
            </el-button>
          </div>
          <div class="rf-deck-actions-sub">
            <el-button size="small" text @click="openEdit(deck)">编辑</el-button>
            <el-button size="small" text type="danger" @click="onDelete(deck)">删除</el-button>
          </div>
        </div>
      </el-card>
    </div>

    <el-dialog
      v-model="dialogVisible"
      :title="editingDeck ? '编辑卡组' : '新建卡组'"
      width="min(440px, 92vw)"
    >
      <el-form label-position="top" @submit.prevent="onSave">
        <el-form-item label="卡组名称">
          <el-input v-model="form.name" placeholder="例如：计算机网络 / 面试八股" />
        </el-form-item>
        <el-form-item label="描述（可选）">
          <el-input v-model="form.description" type="textarea" :rows="3" placeholder="简短说明该卡组内容" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="onSave">保存</el-button>
      </template>
    </el-dialog>
  </AppShell>
</template>

<style scoped>
.rf-page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
  flex-wrap: wrap;
}

.rf-page-head h1 {
  margin: 0 0 4px;
  font-size: 22px;
}

.rf-page-head p {
  margin: 0;
  font-size: 13px;
  color: var(--rf-text-muted);
}

.rf-deck-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr));
  gap: 16px;
}

.rf-deck-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.rf-deck-name {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.rf-deck-desc {
  margin: 0 0 14px;
  font-size: 13px;
  color: var(--rf-text-muted);
  min-height: 20px;
}

.rf-deck-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: nowrap;
}

.rf-deck-actions-main,
.rf-deck-actions-sub {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.rf-deck-actions-sub {
  gap: 2px;
}

.rf-deck-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.rf-deck-actions-sub :deep(.el-button.is-text) {
  padding: 5px 6px;
}
</style>
