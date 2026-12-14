import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import { createPinia } from 'pinia';
import { createApp } from 'vue';
import { configureApiClient } from '@/api/client';
import App from '@/App.vue';
import { registerPwaServiceWorker } from '@/pwa/registerSw';
import { createAppRouter } from '@/router';
import { useAuthStore } from '@/stores/auth';
import '@/styles/main.css';

const app = createApp(App);
const pinia = createPinia();
const router = createAppRouter();

app.use(pinia);
app.use(router);
app.use(ElementPlus);

const authStore = useAuthStore(pinia);
configureApiClient({
  getCsrfToken: () => authStore.csrfToken,
  onUnauthorized: () => {
    authStore.clearSession();
    if (router.currentRoute.value.name !== 'login' && authStore.initialized) {
      void router.replace({ name: 'login' });
    }
  },
});

app.mount('#app');
registerPwaServiceWorker();
