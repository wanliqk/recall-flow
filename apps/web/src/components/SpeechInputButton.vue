<script setup lang="ts">
import { Microphone, VideoPause } from '@element-plus/icons-vue';
import { onBeforeUnmount, onMounted } from 'vue';
import { useSpeechInput } from '@/composables/useSpeechInput';

const emit = defineEmits<{
  (e: 'transcript', text: string): void;
}>();

const props = withDefaults(
  defineProps<{
    disabled?: boolean;
    lang?: string;
  }>(),
  {
    disabled: false,
    lang: 'zh-CN',
  },
);

const { isSupported, isListening, interimText, notice, start, stop } = useSpeechInput(props.lang);

function toggle() {
  if (props.disabled || !isSupported.value) return;
  if (isListening.value) {
    stop();
  } else {
    start((text) => emit('transcript', text));
  }
}

function onVoiceShortcut(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyV') {
    if (!props.disabled && isSupported.value) {
      e.preventDefault();
      toggle();
    }
  }
}

onMounted(() => window.addEventListener('keydown', onVoiceShortcut));
onBeforeUnmount(() => window.removeEventListener('keydown', onVoiceShortcut));
</script>

<template>
  <div class="rf-speech-wrap">
    <el-button
      :type="isListening ? 'danger' : 'default'"
      :icon="isListening ? VideoPause : Microphone"
      size="small"
      :disabled="disabled || !isSupported"
      title="快捷键 Alt+V 开关语音输入"
      @click="toggle"
    >
      {{ isListening ? '停止语音 (Alt+V)' : isSupported ? '语音输入 (Alt+V)' : '语音不可用' }}
    </el-button>
    <span v-if="isListening && interimText" class="rf-speech-interim">
      识别中：{{ interimText }}
    </span>
    <span v-else-if="notice" class="rf-speech-notice">{{ notice }}</span>
  </div>
</template>

<style scoped>
.rf-speech-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rf-speech-interim {
  font-size: 12px;
  color: #409eff;
}

.rf-speech-notice {
  font-size: 12px;
  color: var(--rf-text-muted);
}
</style>
