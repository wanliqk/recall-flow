<script setup lang="ts">
import { Microphone, VideoPause } from '@element-plus/icons-vue';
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
  if (isListening.value) {
    stop();
  } else {
    start((text) => emit('transcript', text));
  }
}
</script>

<template>
  <div class="rf-speech-wrap">
    <el-button
      :type="isListening ? 'danger' : 'default'"
      :icon="isListening ? VideoPause : Microphone"
      size="small"
      :disabled="disabled || !isSupported"
      @click="toggle"
    >
      {{ isListening ? '停止语音' : isSupported ? '语音输入' : '语音不可用' }}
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
