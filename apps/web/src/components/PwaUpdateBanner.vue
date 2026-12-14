<script setup lang="ts">
import { applyPwaUpdate, pwaUpdateAvailable } from '@/pwa/registerSw';
</script>

<template>
  <div v-if="pwaUpdateAvailable" class="rf-pwa-banner" role="status">
    <span>发现 Recall Flow 新版本，刷新以应用更新</span>
    <el-button type="primary" size="small" @click="applyPwaUpdate">立即刷新</el-button>
  </div>
</template>

<style scoped>
.rf-pwa-banner {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 100;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  background: #1f2937;
  color: #ffffff;
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
  font-size: 13px;
}
</style>
