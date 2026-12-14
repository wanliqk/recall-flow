import { createRouter, createWebHistory, type RouterHistory } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import DeckDetailView from '@/views/DeckDetailView.vue';
import DecksView from '@/views/DecksView.vue';
import HistoryView from '@/views/HistoryView.vue';
import LoginView from '@/views/LoginView.vue';
import NoteImportView from '@/views/NoteImportView.vue';
import ReviewView from '@/views/ReviewView.vue';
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
        component: ReviewView,
        meta: { requiresAuth: true },
      },
      {
        path: '/decks',
        name: 'decks',
        component: DecksView,
        meta: { requiresAuth: true },
      },
      {
        path: '/decks/:id',
        name: 'deck-detail',
        component: DeckDetailView,
        meta: { requiresAuth: true },
      },
      {
        path: '/decks/:id/review',
        name: 'deck-review',
        component: ReviewView,
        meta: { requiresAuth: true },
      },
      {
        path: '/import',
        name: 'note-import',
        component: NoteImportView,
        meta: { requiresAuth: true },
      },
      {
        path: '/history',
        name: 'history',
        component: HistoryView,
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
