<script setup lang="ts">
import type { HealthResponse } from '@recall-flow/shared';
import { ElMessage } from 'element-plus';
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const router = useRouter();

const health = ref<HealthResponse | null>(null);
const loggingOut = ref(false);

onMounted(async () => {
  try {
    health.value = await auth.fetchHealth();
  } catch {
    health.value = null;
  }
});

async function handleLogout() {
  loggingOut.value = true;
  try {
    await auth.logout();
    ElMessage.success('已退出登录');
    await router.replace({ name: 'login' });
  } finally {
    loggingOut.value = false;
  }
}
</script>

<template>
  <div class="rf-shell">
    <header class="rf-topbar">
      <div class="rf-brand">
        <span class="rf-brand-title">Recall Flow</span>
        <el-tag size="small" type="success" effect="light">M1 已就绪</el-tag>
      </div>
      <el-button :loading="loggingOut" @click="handleLogout">退出登录</el-button>
    </header>

    <main class="rf-main">
      <el-card shadow="never">
        <template #header>
          <div class="rf-card-header">
            <span>今日到期混刷</span>
            <el-tag type="info" size="small">M2 即将上线</el-tag>
          </div>
        </template>
        <el-empty description="认证与数据底座已就绪，下一阶段将接入卡组管理、基础记忆模式与 FSRS 混刷队列。" />
      </el-card>

      <el-card shadow="never" style="margin-top: 16px">
        <template #header>
          <span>系统状态</span>
        </template>
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="服务状态">
            <el-tag :type="health?.status === 'ok' ? 'success' : 'warning'" size="small">
              {{ health?.status === 'ok' ? '正常' : '检查中' }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="数据库">
            {{ health?.db === 'ok' ? 'SQLite 已连接' : '-' }}
          </el-descriptions-item>
          <el-descriptions-item label="版本">
            {{ health?.version ?? '-' }}
          </el-descriptions-item>
          <el-descriptions-item label="CSRF 令牌">
            {{ auth.csrfToken ? '已激活' : '未激活' }}
          </el-descriptions-item>
        </el-descriptions>
      </el-card>
    </main>
  </div>
</template>

<style scoped>
.rf-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

.rf-topbar {
  height: 56px;
  padding: 0 20px;
  background: var(--rf-surface);
  border-bottom: 1px solid var(--rf-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.rf-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.rf-brand-title {
  font-size: 18px;
  font-weight: 700;
}

.rf-main {
  width: 100%;
  max-width: 880px;
  margin: 24px auto;
  padding: 0 16px;
}

.rf-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
</style>
