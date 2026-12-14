import { createRouter, createWebHistory, type RouterHistory } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import DashboardView from '@/views/DashboardView.vue';
import LoginView from '@/views/LoginView.vue';
import SetupView from '@/views/SetupView.vue';

export function createAppRouter(history: RouterHistory = createWebHistory()) {
  const router = createRouter({
    history,
    routes: [
      {
        path: '/setup',
        name: 'setup',
        component: SetupView,
        meta: { guestOnly: true },
      },
      {
        path: '/login',
        name: 'login',
        component: LoginView,
        meta: { guestOnly: true },
      },
      {
        path: '/',
        name: 'dashboard',
        component: DashboardView,
        meta: { requiresAuth: true },
      },
      {
        path: '/:pathMatch(.*)*',
        redirect: '/',
      },
    ],
  });

  router.beforeEach(async (to) => {
    const auth = useAuthStore();

    if (!auth.checked) {
      try {
        await auth.fetchStatus();
      } catch {
        // Allow rendering login/setup if status check fails transiently
        return true;
      }
    }

    if (!auth.initialized) {
      return to.name === 'setup' ? true : { name: 'setup' };
    }

    if (!auth.authenticated) {
      return to.name === 'login' ? true : { name: 'login' };
    }

    if (to.name === 'setup' || to.name === 'login') {
      return { name: 'dashboard' };
    }

    return true;
  });

  return router;
}
