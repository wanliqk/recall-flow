<script setup lang="ts">
import { Collection, DataAnalysis, DocumentAdd, Refresh } from '@element-plus/icons-vue';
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

const navItems = [
  { to: '/', label: '今日混刷', shortLabel: '混刷', icon: Refresh },
  { to: '/decks', label: '卡组管理', shortLabel: '卡组', icon: Collection },
  { to: '/import', label: '笔记转题', shortLabel: '转题', icon: DocumentAdd },
  { to: '/history', label: '记忆诊断', shortLabel: '诊断', icon: DataAnalysis },
] as const;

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
            v-for="item in navItems"
            :key="item.to"
            :to="item.to"
            class="rf-nav-link"
            :class="{ 'is-active': activeNav === item.to }"
          >
            {{ item.label }}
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

    <!-- Mobile bottom tab bar (< 640px) -->
    <nav class="rf-bottom-nav" aria-label="主导航">
      <RouterLink
        v-for="item in navItems"
        :key="item.to"
        :to="item.to"
        class="rf-bottom-tab"
        :class="{ 'is-active': activeNav === item.to }"
      >
        <el-icon :size="19"><component :is="item.icon" /></el-icon>
        <span>{{ item.shortLabel }}</span>
      </RouterLink>
    </nav>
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
  padding-top: env(safe-area-inset-top);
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

.rf-bottom-nav {
  display: none;
}

@media (max-width: 640px) {
  .rf-topbar-inner {
    height: 48px;
    padding: 0 12px;
  }

  .rf-brand-title {
    font-size: 16px;
  }

  .rf-nav {
    display: none;
  }

  .rf-main {
    margin: 12px auto 0;
    padding: 0 12px calc(76px + env(safe-area-inset-bottom));
  }

  .rf-bottom-nav {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 30;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    background: rgba(255, 255, 255, 0.96);
    backdrop-filter: blur(10px);
    border-top: 1px solid var(--rf-border);
    padding: 6px 4px calc(6px + env(safe-area-inset-bottom));
  }

  .rf-bottom-tab {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    padding: 4px 0;
    text-decoration: none;
    font-size: 11px;
    color: var(--rf-text-muted);
    border-radius: 8px;
    transition: color 0.15s ease;
  }

  .rf-bottom-tab.is-active {
    color: #409eff;
    font-weight: 600;
  }
}
</style>
