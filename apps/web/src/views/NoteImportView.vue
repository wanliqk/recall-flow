<script setup lang="ts">
import type {
  AiStatusResponse,
  CardDraft,
  CardMode,
  ClozeContent,
  DeckSummary,
  ExactContent,
  FeynmanContent,
  FlashcardContent,
  SemanticQaContent,
} from '@recall-flow/shared';
import { ElMessage } from 'element-plus';
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { batchCreateCards, fetchAiStatus, streamNoteToCards } from '@/api/ai';
import { ApiClientError } from '@/api/client';
import { listDecks, MODE_LABELS } from '@/api/decks';
import AppShell from '@/components/AppShell.vue';
import { useAuthStore } from '@/stores/auth';

interface EditableDraft extends CardDraft {
  selected: boolean;
  localId: number;
  contentText: string;
}

const auth = useAuthStore();
const router = useRouter();

const decks = ref<DeckSummary[]>([]);
const aiStatus = ref<AiStatusResponse | null>(null);
const targetDeckId = ref('');
const notes = ref('');
const maxCards = ref(6);
const preferredModes = ref<CardMode[]>([
  'exact',
  'cloze',
  'flashcard',
  'semantic_qa',
  'feynman',
]);

const streaming = ref(false);
const streamStatus = ref('');
const streamPreview = ref('');
const errorMessage = ref('');
const drafts = ref<EditableDraft[]>([]);
const importing = ref(false);

let nextLocalId = 1;

function contentToEditableText(mode: CardMode, content: unknown): string {
  if (mode === 'exact') {
    return ((content as ExactContent).items ?? []).join('\n');
  }
  if (mode === 'cloze') {
    return (content as ClozeContent).template ?? '';
  }
  if (mode === 'flashcard') {
    return (content as FlashcardContent).back ?? '';
  }
  if (mode === 'semantic_qa') {
    const c = content as SemanticQaContent;
    return [c.referenceAnswer ?? '', ...(c.keyPoints ?? []).map((k) => `- ${k}`)]
      .filter(Boolean)
      .join('\n');
  }
  const f = content as FeynmanContent;
  return [f.referenceOutline ?? '', ...(f.keyPoints ?? []).map((k) => `- ${k}`)]
    .filter(Boolean)
    .join('\n');
}

function buildContentFromDraft(draft: EditableDraft): unknown {
  if (draft.mode === 'exact') {
    const existing = draft.content as ExactContent;
    const items = draft.contentText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    return { ...existing, items };
  }
  if (draft.mode === 'cloze') {
    return { template: draft.contentText.trim() };
  }
  if (draft.mode === 'flashcard') {
    return { back: draft.contentText.trim() };
  }
  if (draft.mode === 'semantic_qa') {
    const lines = draft.contentText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const keyPoints = lines.filter((l) => l.startsWith('-')).map((l) => l.slice(1).trim());
    const refLines = lines.filter((l) => !l.startsWith('-'));
    return {
      referenceAnswer: refLines.join('\n'),
      keyPoints,
    };
  }
  const lines = draft.contentText
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const keyPoints = lines.filter((l) => l.startsWith('-')).map((l) => l.slice(1).trim());
  const outlineLines = lines.filter((l) => !l.startsWith('-'));
  return {
    referenceOutline: outlineLines.join('\n'),
    keyPoints,
    maxFollowUps: 3,
  };
}

async function loadInitial() {
  try {
    const [decksRes, statusRes] = await Promise.all([listDecks(), fetchAiStatus()]);
    decks.value = decksRes.items;
    aiStatus.value = statusRes;
    if (decksRes.items.length > 0 && !targetDeckId.value) {
      targetDeckId.value = decksRes.items[0]!.id;
    }
  } catch (err) {
    ElMessage.error(err instanceof ApiClientError ? err.message : '加载初始化数据失败');
  }
}

async function onGenerate() {
  errorMessage.value = '';
  if (notes.value.trim().length < 10) {
    errorMessage.value = '请粘贴至少 10 个字的笔记内容';
    return;
  }

  streaming.value = true;
  streamStatus.value = '正在连接 AI 网关...';
  streamPreview.value = '';
  drafts.value = [];

  try {
    await streamNoteToCards(
      {
        notes: notes.value,
        preferredModes: preferredModes.value,
        maxCards: maxCards.value,
      },
      auth.csrfToken,
      {
        onStatus: (msg) => {
          streamStatus.value = msg;
        },
        onDelta: (text) => {
          streamPreview.value += text;
        },
        onDrafts: (list) => {
          drafts.value = list.map((d) => ({
            ...d,
            selected: true,
            localId: nextLocalId++,
            contentText: contentToEditableText(d.mode, d.content),
          }));
          streamStatus.value = `已生成 ${list.length} 张候选草稿，请勾选并微调后确认入库。`;
        },
        onError: (_code, msg) => {
          errorMessage.value = msg;
        },
      },
    );
  } catch (err) {
    errorMessage.value = err instanceof ApiClientError ? err.message : '生成草稿失败，请重试';
  } finally {
    streaming.value = false;
  }
}

async function onBatchImport() {
  if (!targetDeckId.value) {
    ElMessage.warning('请先选择目标卡组');
    return;
  }

  const chosen = drafts.value.filter((d) => d.selected);
  if (chosen.length === 0) {
    ElMessage.warning('请至少勾选一张候选卡片');
    return;
  }

  importing.value = true;
  try {
    const res = await batchCreateCards({
      deckId: targetDeckId.value,
      cards: chosen.map((d) => ({
        mode: d.mode,
        title: d.title,
        prompt: d.prompt,
        content: buildContentFromDraft(d),
        tags: d.tags,
      })),
    });
    ElMessage.success(`已成功入库 ${res.items.length} 张卡片！`);
    drafts.value = [];
    notes.value = '';
    streamPreview.value = '';
    await router.push(`/decks/${targetDeckId.value}`);
  } catch (err) {
    ElMessage.error(err instanceof ApiClientError ? err.message : '批量入库失败，请检查卡片内容');
  } finally {
    importing.value = false;
  }
}

onMounted(loadInitial);
</script>

<template>
  <AppShell>
    <div class="rf-page-head">
      <div>
        <h1>笔记自动转题</h1>
        <p>粘贴 Markdown / 文本笔记，AI 流式生成结构化草稿，经你勾选微调后批量入库</p>
      </div>
      <el-tag
        v-if="aiStatus"
        :type="aiStatus.scenarios.note_to_cards?.configured ? 'success' : 'warning'"
        size="small"
      >
        {{
          aiStatus.scenarios.note_to_cards?.configured
            ? `模型：${aiStatus.scenarios.note_to_cards.model}`
            : '未配置 AI 模型'
        }}
      </el-tag>
    </div>

    <el-alert
      v-if="aiStatus && !aiStatus.scenarios.note_to_cards?.configured"
      title="当前服务端尚未配置 AI_BASE_URL / AI_API_KEY / AI_MODEL，笔记转题暂不可用；精确背诵、挖空和闪卡不受影响。"
      type="warning"
      show-icon
      :closable="false"
      style="margin-bottom: 16px"
    />

    <el-card shadow="never">
      <div class="rf-import-controls">
        <el-select v-model="targetDeckId" placeholder="选择入库卡组" style="width: 220px">
          <el-option
            v-for="deck in decks"
            :key="deck.id"
            :label="deck.name"
            :value="deck.id"
          />
        </el-select>

        <el-input-number v-model="maxCards" :min="1" :max="20" size="default" />

        <el-checkbox-group v-model="preferredModes" size="small">
          <el-checkbox-button value="exact">精确背诵</el-checkbox-button>
          <el-checkbox-button value="cloze">挖空</el-checkbox-button>
          <el-checkbox-button value="flashcard">闪卡</el-checkbox-button>
          <el-checkbox-button value="semantic_qa">面试问答</el-checkbox-button>
          <el-checkbox-button value="feynman">费曼口述</el-checkbox-button>
        </el-checkbox-group>
      </div>

      <el-input
        v-model="notes"
        type="textarea"
        :rows="8"
        placeholder="粘贴你的 Markdown 笔记、读书摘录或面试整理..."
        :disabled="streaming"
      />

      <div class="rf-import-actions">
        <span class="rf-stream-status">{{ streamStatus }}</span>
        <el-button type="primary" :loading="streaming" @click="onGenerate">
          AI 流式生成草稿
        </el-button>
      </div>

      <el-alert
        v-if="errorMessage"
        :title="errorMessage"
        type="error"
        show-icon
        :closable="false"
        style="margin-top: 12px"
      />

      <pre v-if="streaming && streamPreview" class="rf-stream-preview">{{ streamPreview }}</pre>
    </el-card>

    <div v-if="drafts.length > 0" class="rf-drafts-section">
      <div class="rf-drafts-head">
        <h2>候选卡片草稿（已选 {{ drafts.filter((d) => d.selected).length }} / {{ drafts.length }}）</h2>
        <el-button type="success" :loading="importing" @click="onBatchImport">
          确认批量入库
        </el-button>
      </div>

      <el-card
        v-for="draft in drafts"
        :key="draft.localId"
        shadow="never"
        class="rf-draft-card"
      >
        <div class="rf-draft-top">
          <el-checkbox v-model="draft.selected">
            <el-tag size="small">{{ MODE_LABELS[draft.mode] }}</el-tag>
          </el-checkbox>
          <el-input
            v-model="draft.title"
            size="small"
            placeholder="卡片标题"
            style="max-width: 280px"
          />
        </div>

        <el-form label-position="top" size="small" style="margin-top: 10px">
          <el-form-item label="题面 / 提示">
            <el-input v-model="draft.prompt" type="textarea" :rows="2" />
          </el-form-item>
          <el-form-item label="内容（精确背诵每行一条 / 挖空含 {{词条}} / 问答可含 - 得分点）">
            <el-input v-model="draft.contentText" type="textarea" :rows="3" />
          </el-form-item>
        </el-form>
      </el-card>
    </div>
  </AppShell>
</template>

<style scoped>
.rf-page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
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

.rf-import-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.rf-import-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
}

.rf-stream-status {
  font-size: 13px;
  color: var(--rf-text-muted);
}

.rf-stream-preview {
  margin-top: 12px;
  padding: 12px;
  background: #111827;
  color: #e5e7eb;
  border-radius: 6px;
  font-size: 12px;
  max-height: 200px;
  overflow: auto;
  white-space: pre-wrap;
}

.rf-drafts-section {
  margin-top: 20px;
}

.rf-drafts-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.rf-drafts-head h2 {
  margin: 0;
  font-size: 18px;
}

.rf-draft-card {
  margin-bottom: 12px;
}

.rf-draft-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
</style>
