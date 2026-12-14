<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const loggingOut = ref(false);

const activeNav = computed(() => {
  if (route.path.startsWith('/decks')) return '/decks';
  if (route.path.startsWith('/import')) return '/import';
  if (route.path.startsWith('/history')) return '/history';
  return '/';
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
      <div class="rf-topbar-inner">
        <RouterLink to="/" class="rf-brand">
          <span class="rf-brand-title">Recall Flow</span>
        </RouterLink>

        <nav class="rf-nav">
          <RouterLink
            to="/"
            class="rf-nav-link"
            :class="{ 'is-active': activeNav === '/' }"
          >
            今日混刷
          </RouterLink>
          <RouterLink
            to="/decks"
            class="rf-nav-link"
            :class="{ 'is-active': activeNav === '/decks' }"
          >
            卡组管理
          </RouterLink>
          <RouterLink
            to="/import"
            class="rf-nav-link"
            :class="{ 'is-active': activeNav === '/import' }"
          >
            笔记转题
          </RouterLink>
          <RouterLink
            to="/history"
            class="rf-nav-link"
            :class="{ 'is-active': activeNav === '/history' }"
          >
            历史统计
          </RouterLink>
        </nav>

        <el-button size="small" :loading="loggingOut" @click="handleLogout">
          退出
        </el-button>
      </div>
    </header>

    <main class="rf-main">
      <slot />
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
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--rf-surface);
  border-bottom: 1px solid var(--rf-border);
}

.rf-topbar-inner {
  max-width: 960px;
  margin: 0 auto;
  height: 56px;
  padding: 0 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.rf-brand {
  text-decoration: none;
  color: var(--rf-text);
  flex-shrink: 0;
}

.rf-brand-title {
  font-size: 17px;
  font-weight: 700;
}

.rf-nav {
  display: flex;
  align-items: center;
  gap: 4px;
}

.rf-nav-link {
  text-decoration: none;
  color: var(--rf-text-muted);
  font-size: 14px;
  padding: 6px 12px;
  border-radius: 6px;
  transition: background-color 0.15s, color 0.15s;
}

.rf-nav-link:hover {
  background: #f3f4f6;
  color: var(--rf-text);
}

.rf-nav-link.is-active {
  background: #ecf5ff;
  color: #409eff;
  font-weight: 600;
}

.rf-main {
  width: 100%;
  max-width: 960px;
  margin: 20px auto 40px;
  padding: 0 16px;
  flex: 1;
}

@media (max-width: 600px) {
  .rf-brand-title {
    font-size: 15px;
  }
  .rf-nav-link {
    font-size: 13px;
    padding: 6px 8px;
  }
}
</style>
