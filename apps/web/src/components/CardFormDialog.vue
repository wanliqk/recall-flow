<script setup lang="ts">
import {
  countSpeechSpokenUnits,
  estimateSpeechDurationSec,
  formatSpeechDraftText,
  parseClozeTemplate,
  parseSpeechDraftText,
  splitTextIntoSemanticClauses,
  type CardDto,
  type CardMode,
  type ClozeContent,
  type ExactContent,
  type FeynmanContent,
  type FlashcardContent,
  type SemanticQaContent,
  type SpeechContent,
} from '@recall-flow/shared';
import { ElMessage } from 'element-plus';
import { computed, reactive, ref, watch } from 'vue';
import { extractExactKeywords, generateClozeTemplate, structureSpeechScript } from '@/api/ai';
import { ApiClientError } from '@/api/client';
import { createCard, updateCard } from '@/api/decks';

const props = defineProps<{
  modelValue: boolean;
  deckId: string;
  editingCard?: CardDto | null;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'saved'): void;
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
});

const saving = ref(false);
const extractingKeywords = ref(false);
const structuringSpeech = ref(false);
const generatingCloze = ref(false);
const speechDurationManual = ref(false);
const errorMessage = ref('');
const clauseTargetChars = ref(30);
const clozeTextBeforeAi = ref<string | null>(null);
const snapshotBeforeTransform = ref<{
  items: string;
  keywords: string;
  cues: string;
} | null>(null);

const form = reactive<{
  mode: CardMode;
  title: string;
  prompt: string;
  exactItemsText: string;
  exactKeywordsText: string;
  speechCuesText: string;
  exactOrdered: boolean;
  clozeTemplate: string;
  flashcardBack: string;
  semanticRefAnswer: string;
  semanticKeyPointsText: string;
  feynmanOutline: string;
  feynmanKeyPointsText: string;
  feynmanMaxFollowUps: number;
  speechTargetDurationSec: number;
  notes: string;
}>({
  mode: 'flashcard',
  title: '',
  prompt: '',
  exactItemsText: '',
  exactKeywordsText: '',
  speechCuesText: '',
  exactOrdered: true,
  clozeTemplate: '',
  flashcardBack: '',
  semanticRefAnswer: '',
  semanticKeyPointsText: '',
  feynmanOutline: '',
  feynmanKeyPointsText: '',
  feynmanMaxFollowUps: 3,
  speechTargetDurationSec: 60,
  notes: '',
});

const clozePreview = computed(() => parseClozeTemplate(form.clozeTemplate));
const parsedSpeechDraft = computed(() => parseSpeechDraftText(form.exactItemsText));
const activeItemLines = computed(() =>
  form.mode === 'speech' ? parsedSpeechDraft.value.paragraphs : splitLines(form.exactItemsText),
);
const exactLineCount = computed(() => activeItemLines.value.length);
const speechSectionCount = computed(() => parsedSpeechDraft.value.sections.length);
const longParagraphs = computed(() =>
  activeItemLines.value
    .map((line, idx) => ({ index: idx + 1, length: line.length }))
    .filter((row) => row.length > 60),
);
const keywordLineMismatch = computed(() => {
  if (!form.exactKeywordsText.trim()) return false;
  const kwLines = splitLines(form.exactKeywordsText).length;
  return exactLineCount.value > 0 && kwLines !== exactLineCount.value;
});

function saveTransformSnapshot() {
  snapshotBeforeTransform.value = {
    items: form.exactItemsText,
    keywords: form.exactKeywordsText,
    cues: form.speechCuesText,
  };
}

function onSplitSemanticClauses() {
  if (!form.exactItemsText.trim()) return;

  if (form.mode === 'speech' && parsedSpeechDraft.value.sections.length > 0) {
    // Preserve ## 模块名 headings while splitting clauses inside each module
    const { paragraphs, sections } = parsedSpeechDraft.value;
    const rebuilt: string[] = [];
    let totalClauses = 0;
    for (const sec of sections) {
      const secText = paragraphs.slice(sec.startIndex, sec.endIndex + 1).join('\n');
      const secClauses = splitTextIntoSemanticClauses(secText, {
        targetMaxChars: clauseTargetChars.value,
      });
      totalClauses += secClauses.length;
      rebuilt.push(`## ${sec.title}\n${secClauses.join('\n')}`);
    }
    const nextText = rebuilt.join('\n\n');
    if (nextText.trim() === form.exactItemsText.trim()) {
      ElMessage.info('当前内容已经是合适的短句，无需再拆分');
      return;
    }
    saveTransformSnapshot();
    form.exactItemsText = nextText;
    const hasExistingAnchors = Boolean(form.exactKeywordsText.trim() || form.speechCuesText.trim());
    ElMessage.success(
      hasExistingAnchors
        ? `已保留 ${sections.length} 个模块并拆分为 ${totalClauses} 条短句，建议重新点击「AI 提取提词与锚点」对齐`
        : `已保留 ${sections.length} 个模块并拆分为 ${totalClauses} 条短句`,
    );
    return;
  }

  const clauses = splitTextIntoSemanticClauses(form.exactItemsText, {
    targetMaxChars: clauseTargetChars.value,
  });
  if (clauses.length === 0) return;
  const nextText = clauses.join('\n');
  if (nextText === form.exactItemsText.trim()) {
    ElMessage.info('当前内容已经是合适的短句，无需再拆分');
    return;
  }
  saveTransformSnapshot();
  form.exactItemsText = nextText;
  const hasExistingAnchors = Boolean(form.exactKeywordsText.trim() || form.speechCuesText.trim());
  ElMessage.success(
    hasExistingAnchors
      ? `已拆分为 ${clauses.length} 条短句，建议重新点击「${form.mode === 'speech' ? 'AI 提取提词与锚点' : 'AI 提取关键词'}」对齐各段`
      : `已按意群拆分为 ${clauses.length} 条短句，可直接微调或撤销`,
  );
}

async function onAiStructureSpeech() {
  const rawParagraphs = parsedSpeechDraft.value.paragraphs;
  const rawText = rawParagraphs.join('\n').trim();
  if (rawText.length < 10) {
    ElMessage.warning('请先粘贴完整的讲稿内容（至少 10 个字）');
    return;
  }

  structuringSpeech.value = true;
  errorMessage.value = '';
  try {
    const res = await structureSpeechScript({
      rawText,
      prompt: form.prompt.trim() || undefined,
    });
    saveTransformSnapshot();
    form.exactItemsText = formatSpeechDraftText(res.paragraphs, res.sections);
    form.exactKeywordsText = res.keywords.map((row) => row.join(' · ')).join('\n');
    form.speechCuesText = res.cues.map((row) => row.join(' · ')).join('\n');
    if (!speechDurationManual.value) {
      form.speechTargetDurationSec = estimateSpeechDurationSec(res.paragraphs);
    }
    ElMessage.success(
      `AI 已将讲稿拆解为 ${res.sections.length} 个逻辑模块、${res.paragraphs.length} 条短句，并自动生成提词与锚点`,
    );
  } catch (err) {
    errorMessage.value =
      err instanceof ApiClientError
        ? err.message
        : 'AI 智能拆解失败，你也可以直接使用「本地短句拆分」或手动编辑';
  } finally {
    structuringSpeech.value = false;
  }
}

function parseKeywordsText(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .map((line) =>
      line
        .split(/[·、,，/|]+/)
        .map((k) => k.trim())
        .filter(Boolean),
    );
}

async function onExtractKeywords() {
  const items = activeItemLines.value;
  if (items.length === 0) {
    ElMessage.warning('请先填写标准条目');
    return;
  }
  extractingKeywords.value = true;
  errorMessage.value = '';
  try {
    const res = await extractExactKeywords({
      items,
      prompt: form.prompt.trim() || undefined,
    });
    form.exactKeywordsText = res.keywords.map((row) => row.join(' · ')).join('\n');
    if (res.cues && res.cues.length > 0) {
      form.speechCuesText = res.cues.map((row) => row.join(' · ')).join('\n');
    }
    ElMessage.success(
      form.mode === 'speech'
        ? `已为 ${res.keywords.length} 段生成抽象结构提词与必讲评分锚点，可自由微调`
        : `已为 ${res.keywords.length} 条内容提取关键词锚点，可自由微调`,
    );
  } catch (err) {
    errorMessage.value =
      err instanceof ApiClientError ? err.message : 'AI 提取关键词失败，你也可以手动输入';
  } finally {
    extractingKeywords.value = false;
  }
}

function onUndoSplit() {
  if (!snapshotBeforeTransform.value) return;
  form.exactItemsText = snapshotBeforeTransform.value.items;
  form.exactKeywordsText = snapshotBeforeTransform.value.keywords;
  form.speechCuesText = snapshotBeforeTransform.value.cues;
  snapshotBeforeTransform.value = null;
}

async function onAiGenerateCloze() {
  const plain = form.clozeTemplate.replace(/\{\{([^{}]+)\}\}/g, '$1').trim();
  if (plain.length < 5) {
    ElMessage.warning('请先填写需要挖空的原文内容（至少 5 个字）');
    return;
  }

  generatingCloze.value = true;
  errorMessage.value = '';
  try {
    const res = await generateClozeTemplate({
      rawText: form.clozeTemplate,
      prompt: form.prompt.trim() || undefined,
    });
    clozeTextBeforeAi.value = form.clozeTemplate;
    form.clozeTemplate = res.template;
    ElMessage.success(`AI 已自动生成 ${res.blanks.length} 个核心空位，可直接微调或撤销`);
  } catch (err) {
    errorMessage.value =
      err instanceof ApiClientError
        ? err.message
        : 'AI 一键挖空失败，你也可以直接使用 {{词条}} 手动标记';
  } finally {
    generatingCloze.value = false;
  }
}

function onUndoCloze() {
  if (clozeTextBeforeAi.value === null) return;
  form.clozeTemplate = clozeTextBeforeAi.value;
  clozeTextBeforeAi.value = null;
}

watch(
  () => [props.modelValue, props.editingCard] as const,
  ([open, card]) => {
    if (!open) return;
    errorMessage.value = '';
    snapshotBeforeTransform.value = null;
    clozeTextBeforeAi.value = null;
    if (card) {
      form.mode = card.mode;
      form.title = card.title;
      form.prompt = card.prompt;
      if (card.mode === 'exact') {
        const c = card.content as ExactContent;
        form.exactItemsText = (c.items ?? []).join('\n');
        form.exactKeywordsText = (c.keywords ?? []).map((row) => row.join(' · ')).join('\n');
        form.exactOrdered = c.ordered ?? true;
        form.notes = c.notes ?? '';
      } else if (card.mode === 'cloze') {
        const c = card.content as ClozeContent;
        form.clozeTemplate = c.template ?? '';
        form.notes = c.notes ?? '';
      } else if (card.mode === 'flashcard') {
        const c = card.content as FlashcardContent;
        form.flashcardBack = c.back ?? '';
        form.notes = c.notes ?? '';
      } else if (card.mode === 'semantic_qa') {
        const c = card.content as SemanticQaContent;
        form.semanticRefAnswer = c.referenceAnswer ?? '';
        form.semanticKeyPointsText = (c.keyPoints ?? []).join('\n');
        form.notes = c.notes ?? '';
      } else if (card.mode === 'feynman') {
        const c = card.content as FeynmanContent;
        form.feynmanOutline = c.referenceOutline ?? '';
        form.feynmanKeyPointsText = (c.keyPoints ?? []).join('\n');
        form.feynmanMaxFollowUps = c.maxFollowUps ?? 3;
        form.notes = '';
      } else {
        const c = card.content as SpeechContent;
        form.exactItemsText = formatSpeechDraftText(c.paragraphs ?? [], c.sections);
        form.exactKeywordsText = (c.keywords ?? []).map((row) => row.join(' · ')).join('\n');
        form.speechCuesText = (c.cues ?? []).map((row) => row.join(' · ')).join('\n');
        form.speechTargetDurationSec = c.targetDurationSec ?? 60;
        speechDurationManual.value = true;
        form.notes = c.notes ?? '';
      }
    } else {
      speechDurationManual.value = false;
      form.mode = 'flashcard';
      form.title = '';
      form.prompt = '';
      form.exactItemsText = '';
      form.exactKeywordsText = '';
      form.speechCuesText = '';
      form.exactOrdered = true;
      form.clozeTemplate = '';
      form.flashcardBack = '';
      form.semanticRefAnswer = '';
      form.semanticKeyPointsText = '';
      form.feynmanOutline = '';
      form.feynmanKeyPointsText = '';
      form.feynmanMaxFollowUps = 3;
      form.speechTargetDurationSec = 60;
      form.notes = '';
    }
  },
  { immediate: true },
);

const estimatedSpeechUnits = computed(() =>
  form.mode === 'speech' ? countSpeechSpokenUnits(parsedSpeechDraft.value.paragraphs) : 0,
);

const estimatedSpeechDurationSec = computed(() =>
  form.mode === 'speech' ? estimateSpeechDurationSec(parsedSpeechDraft.value.paragraphs) : 60,
);

watch(
  () => [form.mode, form.exactItemsText] as const,
  ([mode]) => {
    if (mode !== 'speech' || speechDurationManual.value) return;
    if (parsedSpeechDraft.value.paragraphs.length > 0) {
      form.speechTargetDurationSec = estimatedSpeechDurationSec.value;
    }
  },
);

function applyEstimatedSpeechDuration() {
  form.speechTargetDurationSec = estimatedSpeechDurationSec.value;
  speechDurationManual.value = false;
}

function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function onSubmit() {
  errorMessage.value = '';

  if (!form.prompt.trim()) {
    errorMessage.value = '请填写题面 / 提示';
    return;
  }

  let content: unknown;
  if (form.mode === 'exact') {
    const items = splitLines(form.exactItemsText);
    if (items.length === 0) {
      errorMessage.value = '精确背诵至少需要填写一条内容（每行一条）';
      return;
    }
    const rawKwRows = form.exactKeywordsText.trim()
      ? parseKeywordsText(form.exactKeywordsText)
      : [];
    const hasKeywords = rawKwRows.some((r) => r.length > 0);
    const alignedKeywords = hasKeywords
      ? items.map((_, idx) => rawKwRows[idx] ?? [])
      : undefined;
    content = {
      items,
      ordered: form.exactOrdered,
      ...(alignedKeywords ? { keywords: alignedKeywords } : {}),
      ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
    };
  } else if (form.mode === 'cloze') {
    if (clozePreview.value.blanks.length === 0) {
      errorMessage.value = '挖空模板中请至少使用一个 {{词条}} 标记';
      return;
    }
    content = {
      template: form.clozeTemplate.trim(),
      ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
    };
  } else if (form.mode === 'flashcard') {
    if (!form.flashcardBack.trim()) {
      errorMessage.value = '请填写闪卡背面答案';
      return;
    }
    content = {
      back: form.flashcardBack.trim(),
      ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
    };
  } else if (form.mode === 'semantic_qa') {
    content = {
      ...(form.semanticRefAnswer.trim() ? { referenceAnswer: form.semanticRefAnswer.trim() } : {}),
      keyPoints: splitLines(form.semanticKeyPointsText),
      ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
    };
  } else if (form.mode === 'feynman') {
    content = {
      ...(form.feynmanOutline.trim() ? { referenceOutline: form.feynmanOutline.trim() } : {}),
      keyPoints: splitLines(form.feynmanKeyPointsText),
      maxFollowUps: form.feynmanMaxFollowUps,
    };
  } else {
    const { paragraphs, sections } = parseSpeechDraftText(form.exactItemsText);
    if (paragraphs.length === 0) {
      errorMessage.value = '口述讲稿至少需要填写一段内容';
      return;
    }
    const rawKwRows = form.exactKeywordsText.trim()
      ? parseKeywordsText(form.exactKeywordsText)
      : [];
    const keywords = rawKwRows.some((r) => r.length > 0)
      ? paragraphs.map((_, idx) => rawKwRows[idx] ?? [])
      : [];
    const rawCueRows = form.speechCuesText.trim()
      ? parseKeywordsText(form.speechCuesText)
      : [];
    const cues = rawCueRows.some((r) => r.length > 0)
      ? paragraphs.map((_, idx) => rawCueRows[idx] ?? [])
      : [];
    content = {
      paragraphs,
      keywords,
      cues,
      sections,
      targetDurationSec: form.speechTargetDurationSec,
      ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
    };
  }

  saving.value = true;
  try {
    if (props.editingCard) {
      await updateCard(props.editingCard.id, {
        title: form.title.trim(),
        prompt: form.prompt.trim(),
        content,
      });
      ElMessage.success('条目已更新');
    } else {
      await createCard({
        deckId: props.deckId,
        mode: form.mode,
        title: form.title.trim(),
        prompt: form.prompt.trim(),
        content,
        tags: [],
      });
      ElMessage.success('条目已创建');
    }
    visible.value = false;
    emit('saved');
  } catch (err) {
    errorMessage.value = err instanceof ApiClientError ? err.message : '保存失败，请重试';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="editingCard ? '编辑条目' : '新建条目'"
    width="min(600px, 94vw)"
    destroy-on-close
  >
    <el-alert
      v-if="errorMessage"
      :title="errorMessage"
      type="error"
      show-icon
      :closable="false"
      style="margin-bottom: 14px"
    />

    <el-form label-position="top" @submit.prevent="onSubmit">
      <el-form-item label="记忆模式">
        <el-radio-group v-model="form.mode" :disabled="Boolean(editingCard)" size="small">
          <el-radio-button value="exact">精确背诵</el-radio-button>
          <el-radio-button value="cloze">挖空填空</el-radio-button>
          <el-radio-button value="flashcard">闪卡</el-radio-button>
          <el-radio-button value="semantic_qa">面试问答</el-radio-button>
          <el-radio-button value="feynman">费曼口述</el-radio-button>
          <el-radio-button value="speech">口述讲稿</el-radio-button>
        </el-radio-group>
      </el-form-item>

      <el-form-item label="标题（可选）">
        <el-input v-model="form.title" placeholder="例如：TCP 三次握手 / SQLite WAL" />
      </el-form-item>

      <el-form-item label="题面 / 回忆提示">
        <el-input
          v-model="form.prompt"
          type="textarea"
          :rows="2"
          placeholder="填写需要回忆的问题或主题"
        />
      </el-form-item>

      <template v-if="form.mode === 'exact' || form.mode === 'speech'">
        <el-form-item>
          <template #label>
            <div class="rf-exact-label-row">
              <span>
                {{
                  form.mode === 'speech'
                    ? speechSectionCount > 0
                      ? `讲稿内容（${speechSectionCount} 个模块 · ${exactLineCount} 句）`
                      : `讲稿内容（当前 ${exactLineCount} 句）`
                    : `标准条目（每行一条 · 当前 ${exactLineCount} 条）`
                }}
              </span>
              <div class="rf-split-tools">
                <el-button
                  v-if="form.mode === 'speech'"
                  size="small"
                  type="primary"
                  :loading="structuringSpeech"
                  :disabled="!form.exactItemsText.trim()"
                  @click="onAiStructureSpeech"
                >
                  AI 智能拆解讲稿
                </el-button>
                <el-select
                  v-if="form.mode === 'exact'"
                  v-model="clauseTargetChars"
                  size="small"
                  style="width: 108px"
                >
                  <el-option :value="22" label="较短 ~22字" />
                  <el-option :value="30" label="适中 ~30字" />
                  <el-option :value="42" label="较长 ~42字" />
                </el-select>
                <el-button
                  size="small"
                  :type="form.mode === 'exact' ? 'primary' : undefined"
                  plain
                  :disabled="!form.exactItemsText.trim() || structuringSpeech"
                  @click="onSplitSemanticClauses"
                >
                  {{ form.mode === 'speech' ? '本地短句拆分' : '按意群短句拆分' }}
                </el-button>
                <el-button
                  v-if="snapshotBeforeTransform !== null"
                  size="small"
                  text
                  @click="onUndoSplit"
                >
                  撤销拆解
                </el-button>
              </div>
            </div>
          </template>
          <el-input
            v-model="form.exactItemsText"
            type="textarea"
            :rows="7"
            :placeholder="
              form.mode === 'speech'
                ? '直接粘贴整篇原始讲稿，点右上角「AI 智能拆解讲稿」即可自动划分逻辑模块、切分短句并生成提词与锚点'
                : '可直接粘贴一整段文字，再点右上角「按意群短句拆分」自动按短句分行'
            "
          />
          <el-alert
            v-if="longParagraphs.length > 0"
            :title="
              form.mode === 'speech'
                ? `第 ${longParagraphs.map((p) => `${p.index}（${p.length}字）`).join('、')} 句偏长，建议点击上方「AI 智能拆解讲稿」自动划分模块与短句`
                : `第 ${longParagraphs.map((p) => `${p.index}（${p.length}字）`).join('、')} 条偏长，滚雪球记忆会较吃力，建议点击上方「按意群短句拆分」拆成短意群`
            "
            type="warning"
            show-icon
            :closable="false"
            style="margin-top: 8px"
          />
        </el-form-item>
        <el-form-item>
          <template #label>
            <div class="rf-exact-label-row">
              <span>
                {{
                  form.mode === 'speech'
                    ? '必讲评分锚点（后台判定覆盖率用，绝不直接显示在提词器中）'
                    : '关键词锚点（可选，每行对应上方一条，用 · 或 、 分隔）'
                }}
              </span>
              <el-button
                size="small"
                type="success"
                plain
                :loading="extractingKeywords"
                :disabled="!form.exactItemsText.trim()"
                @click="onExtractKeywords"
              >
                {{ form.mode === 'speech' ? 'AI 提取提词与锚点' : 'AI 提取关键词' }}
              </el-button>
            </div>
          </template>
          <el-input
            v-model="form.exactKeywordsText"
            type="textarea"
            :rows="4"
            :placeholder="
              form.mode === 'speech'
                ? '每行对应上方一句，用 · 分隔原文必讲短词（可由「AI 智能拆解讲稿」自动生成）\n例如：\n项目背景 · 核心目标 · 关键数据\n实施方案 · 关键亮点 · 落地效果'
                : '每行对应上方一条，用 · 分隔核心关键词（可点击右上角「AI 提取关键词」自动生成）\n例如：\n核心概念 · 适用条件 · 关键结论\n第一阶段 · 核心动作 · 最终状态'
            "
          />
          <el-alert
            v-if="keywordLineMismatch"
            :title="`当前锚点行数与上方${form.mode === 'speech' ? '段落' : '条目'}数（${exactLineCount} 行）不一致，建议重新点击「${form.mode === 'speech' ? 'AI 提取提词与锚点' : 'AI 提取关键词'}」对齐`"
            type="info"
            show-icon
            :closable="false"
            style="margin-top: 8px"
          />
        </el-form-item>
        <el-form-item
          v-if="form.mode === 'speech'"
          label="抽象结构提词（练习提词器专用，只提示逻辑维度、不剧透具体答案）"
        >
          <el-input
            v-model="form.speechCuesText"
            type="textarea"
            :rows="3"
            placeholder="每行对应上方一句，用 · 分隔抽象逻辑维度（只提示讲什么方向，不剧透原词）&#10;例如：&#10;开场切入 · 背景引入&#10;核心论点 · 案例支撑 · 总结收尾"
          />
        </el-form-item>
        <el-form-item v-if="form.mode === 'exact'" label="顺序要求">
          <el-switch
            v-model="form.exactOrdered"
            active-text="严格按顺序"
            inactive-text="不限顺序"
          />
        </el-form-item>
        <el-form-item v-else label="目标口述时长（秒）">
          <div class="rf-duration-row">
            <el-input-number
              v-model="form.speechTargetDurationSec"
              :min="15"
              :max="600"
              :step="15"
              @change="speechDurationManual = true"
            />
            <span v-if="estimatedSpeechUnits > 0" class="rf-duration-hint">
              约 {{ estimatedSpeechUnits }} 字，按正常语速推荐 {{ estimatedSpeechDurationSec }} 秒
              <el-button
                v-if="form.speechTargetDurationSec !== estimatedSpeechDurationSec"
                size="small"
                text
                type="primary"
                @click="applyEstimatedSpeechDuration"
              >
                应用推荐值
              </el-button>
            </span>
          </div>
        </el-form-item>
      </template>

      <template v-else-if="form.mode === 'cloze'">
        <el-form-item>
          <template #label>
            <div class="rf-exact-label-row">
              <span>挖空模板（使用 &#123;&#123;词条&#125;&#125; 标记空位）</span>
              <div class="rf-split-tools">
                <el-button
                  size="small"
                  type="primary"
                  :loading="generatingCloze"
                  :disabled="!form.clozeTemplate.trim()"
                  @click="onAiGenerateCloze"
                >
                  AI 一键挖空
                </el-button>
                <el-button
                  v-if="clozeTextBeforeAi !== null"
                  size="small"
                  text
                  @click="onUndoCloze"
                >
                  撤销挖空
                </el-button>
              </div>
            </div>
          </template>
          <el-input
            v-model="form.clozeTemplate"
            type="textarea"
            :rows="4"
            placeholder="可直接粘贴普通原文后点右上角「AI 一键挖空」，或手动输入 {{词条}} 标记空位"
          />
        </el-form-item>
        <div v-if="clozePreview.blanks.length > 0" class="rf-cloze-preview">
          <span>检测到 {{ clozePreview.blanks.length }} 个空位：</span>
          <el-tag
            v-for="(blank, idx) in clozePreview.blanks"
            :key="idx"
            size="small"
            style="margin-right: 6px"
          >
            {{ idx + 1 }}. {{ blank }}
          </el-tag>
        </div>
      </template>

      <template v-else-if="form.mode === 'flashcard'">
        <el-form-item label="背面答案">
          <el-input
            v-model="form.flashcardBack"
            type="textarea"
            :rows="4"
            placeholder="填写标准答案或核心要点"
          />
        </el-form-item>
      </template>

      <template v-else-if="form.mode === 'semantic_qa'">
        <el-form-item label="参考答案（可选，精确命中将本地短路通过）">
          <el-input
            v-model="form.semanticRefAnswer"
            type="textarea"
            :rows="3"
            placeholder="填写参考答案"
          />
        </el-form-item>
        <el-form-item label="关键得分点（可选，每行一条）">
          <el-input
            v-model="form.semanticKeyPointsText"
            type="textarea"
            :rows="3"
            placeholder="每行一个关键得分点，供 AI 语义判定对照"
          />
        </el-form-item>
      </template>

      <template v-else>
        <el-form-item label="参考讲解提纲（可选）">
          <el-input
            v-model="form.feynmanOutline"
            type="textarea"
            :rows="3"
            placeholder="用于辅助 AI 识别讲解中的跳步与盲区"
          />
        </el-form-item>
        <el-form-item label="核心要点（可选，每行一条）">
          <el-input
            v-model="form.feynmanKeyPointsText"
            type="textarea"
            :rows="3"
            placeholder="每行一个核心概念或因果链"
          />
        </el-form-item>
        <el-form-item label="最大追问轮次">
          <el-input-number v-model="form.feynmanMaxFollowUps" :min="1" :max="5" />
        </el-form-item>
      </template>

      <el-form-item v-if="form.mode !== 'feynman'" label="补充备注（可选）">
        <el-input v-model="form.notes" type="textarea" :rows="2" placeholder="口诀、出处或易错提醒" />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="onSubmit">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.rf-exact-label-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.rf-split-tools {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.rf-cloze-preview {
  margin-bottom: 14px;
  font-size: 13px;
  color: var(--rf-text-muted);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.rf-duration-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.rf-duration-hint {
  font-size: 12px;
  color: var(--rf-text-muted);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
</style>
