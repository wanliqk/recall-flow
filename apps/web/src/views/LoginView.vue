<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { ApiClientError } from '@/api/client';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const router = useRouter();

const password = ref('');
const errorMessage = ref('');
const submitting = ref(false);

async function onSubmit() {
  errorMessage.value = '';
  if (!password.value) {
    errorMessage.value = '请输入登录密码';
    return;
  }

  submitting.value = true;
  try {
    await auth.login(password.value);
    ElMessage.success('登录成功');
    await router.replace({ name: 'dashboard' });
  } catch (err) {
    errorMessage.value =
      err instanceof ApiClientError ? err.message : '登录失败，请重试';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <main class="rf-auth-page">
    <el-card class="rf-auth-card" shadow="hover">
      <div class="rf-auth-header">
        <h1>Recall Flow</h1>
        <p>输入密码进入今日主动回忆与间隔复习</p>
      </div>

      <el-alert
        v-if="errorMessage"
        :title="errorMessage"
        type="error"
        show-icon
        :closable="false"
        style="margin-bottom: 16px"
      />

      <el-form label-position="top" @submit.prevent="onSubmit">
        <el-form-item label="登录密码">
          <el-input
            v-model="password"
            type="password"
            show-password
            autocomplete="current-password"
            placeholder="请输入密码"
            size="large"
          />
        </el-form-item>

        <el-button
          type="primary"
          native-type="submit"
          size="large"
          class="rf-submit-btn"
          :loading="submitting"
        >
          登录
        </el-button>
      </el-form>
    </el-card>
  </main>
</template>
