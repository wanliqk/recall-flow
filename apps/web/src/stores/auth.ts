import type {
  AuthStatusResponse,
  HealthResponse,
  LogoutResponse,
} from '@recall-flow/shared';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { apiRequest } from '@/api/client';

export const useAuthStore = defineStore('auth', () => {
  const initialized = ref(false);
  const authenticated = ref(false);
  const csrfToken = ref<string | null>(null);
  const checked = ref(false);
  const loading = ref(false);

  function applyStatus(status: AuthStatusResponse) {
    initialized.value = status.initialized;
    authenticated.value = status.authenticated;
    csrfToken.value = status.csrfToken ?? null;
    checked.value = true;
  }

  function clearSession() {
    authenticated.value = false;
    csrfToken.value = null;
  }

  async function fetchStatus(): Promise<AuthStatusResponse> {
    loading.value = true;
    try {
      const status = await apiRequest<AuthStatusResponse>('/api/auth/status');
      applyStatus(status);
      return status;
    } finally {
      loading.value = false;
    }
  }

  async function setup(password: string): Promise<AuthStatusResponse> {
    loading.value = true;
    try {
      const status = await apiRequest<AuthStatusResponse>('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      applyStatus(status);
      return status;
    } finally {
      loading.value = false;
    }
  }

  async function login(password: string): Promise<AuthStatusResponse> {
    loading.value = true;
    try {
      const status = await apiRequest<AuthStatusResponse>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      applyStatus(status);
      return status;
    } finally {
      loading.value = false;
    }
  }

  async function logout(): Promise<void> {
    loading.value = true;
    try {
      await apiRequest<LogoutResponse>('/api/auth/logout', {
        method: 'POST',
      });
    } finally {
      clearSession();
      loading.value = false;
    }
  }

  async function fetchHealth(): Promise<HealthResponse> {
    return apiRequest<HealthResponse>('/api/health');
  }

  return {
    initialized,
    authenticated,
    csrfToken,
    checked,
    loading,
    fetchStatus,
    setup,
    login,
    logout,
    clearSession,
    fetchHealth,
  };
});
