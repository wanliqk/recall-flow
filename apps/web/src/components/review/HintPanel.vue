<script setup lang="ts">
import type { HintLevel, HintResponse } from '@recall-flow/shared';
import { computed, ref, watch } from 'vue';
import { requestCardHint } from '@/api/ai';
import { ApiClientError } from '@/api/client';

const props = defineProps<{
  cardId: string;
  currentInput?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:hintLevel', level: number): void;
}>();

const hints = ref<Partial<Record<HintLevel, HintResponse>>>({});
const loadingLevel = ref<HintLevel | null>(null);
const errorMessage = ref('');

const highestLevel = computed<number>(() => {
  if (hints.value[3]) return 3;
  if (hints.value[2]) return 2;
  if (hints.value[1]) return 1;
  return 0;
});

watch(
  () => props.cardId,
  () => {
    hints.value = {};
    loadingLevel.value = null;
    errorMessage.value = '';
    emit('update:hintLevel', 0);
  },
);

const LEVEL_LABELS: Record<HintLevel, string> = {
  1: '1 级：思路 / 类比',
  2: '2 级：关键词框架',
  3: '3 级：核心得分点',
};

async function fetchLevel(level: HintLevel) {
  if (hints.value[level]) return;
  errorMessage.value = '';
  loadingLevel.value = level;
  try {
    const res = await requestCardHint({
      cardId: props.cardId,
      level,
      currentInput: props.currentInput,
    });
    hints.value = { ...hints.value, [level]: res };
    emit('update:hintLevel', Math.max(highestLevel.value, level));
  } catch (err) {
    errorMessage.value =
      err instanceof ApiClientError
        ? `${err.message}（不影响继续作答）`
        : '获取提示失败，你可以继续直接作答';
  } finally {
    loadingLevel.value = null;
  }
}
</script>

<template>
  <div class="rf-hint-panel">
    <div class="rf-hint-bar">
      <span class="rf-hint-title">卡壳提示：</span>
      <el-button
        v-for="lvl in ([1, 2, 3] as const)"
        :key="lvl"
        size="small"
        :type="hints[lvl] ? 'warning' : 'default'"
        plain
        :loading="loadingLevel === lvl"
        :disabled="disabled || (lvl > 1 && !hints[(lvl - 1) as HintLevel])"
        @click="fetchLevel(lvl)"
      >
        {{ LEVEL_LABELS[lvl] }}
      </el-button>
    </div>

    <div v-if="errorMessage" class="rf-hint-error">{{ errorMessage }}</div>

    <div v-if="highestLevel > 0" class="rf-hint-list">
      <div
        v-for="lvl in ([1, 2, 3] as const)"
        :key="lvl"
      >
        <div v-if="hints[lvl]" class="rf-hint-item">
          <el-tag size="small" type="warning" effect="light">{{ lvl }} 级</el-tag>
          <span>{{ hints[lvl]?.hint }}</span>
        </div>
      </div>
      <div class="rf-hint-cap-note">
        {{ hints[highestLevel as HintLevel]?.ratingCapNote }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.rf-hint-panel {
  margin-top: 12px;
  padding: 10px 12px;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 8px;
}

.rf-hint-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.rf-hint-title {
  font-size: 13px;
  font-weight: 600;
  color: #92400e;
}

.rf-hint-error {
  margin-top: 8px;
  font-size: 12px;
  color: #b45309;
}

.rf-hint-list {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rf-hint-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 13px;
  line-height: 1.6;
  color: #451a03;
}

.rf-hint-cap-note {
  font-size: 12px;
  color: #92400e;
  margin-top: 2px;
}
</style>
