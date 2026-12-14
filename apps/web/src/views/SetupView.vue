<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ApiClientError } from '@/api/client';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const router = useRouter();

const form = reactive({
  password: '',
  confirmPassword: '',
});
const errorMessage = ref('');
const submitting = ref(false);

async function onSubmit() {
  errorMessage.value = '';

  if (form.password.length < 8) {
    errorMessage.value = '密码长度至少为 8 位';
    return;
  }

  if (form.password !== form.confirmPassword) {
    errorMessage.value = '两次输入的密码不一致';
    return;
  }

  submitting.value = true;
  try {
    await auth.setup(form.password);
    ElMessage.success('初始化完成，欢迎使用 Recall Flow');
    await router.replace({ name: 'dashboard' });
  } catch (err) {
    errorMessage.value =
      err instanceof ApiClientError ? err.message : '初始化失败，请重试';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <main class="rf-auth-page">
    <el-card class="rf-auth-card" shadow="hover">
      <div class="rf-auth-header">
        <h1>首次安装</h1>
        <p>为你的 Recall Flow 设置单用户登录密码（完成后不可重复初始化）</p>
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
        <el-form-item label="登录密码（至少 8 位）">
          <el-input
            v-model="form.password"
            type="password"
            show-password
            autocomplete="new-password"
            placeholder="请输入密码"
            size="large"
          />
        </el-form-item>

        <el-form-item label="确认密码">
          <el-input
            v-model="form.confirmPassword"
            type="password"
            show-password
            autocomplete="new-password"
            placeholder="请再次输入密码"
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
          完成初始化并登录
        </el-button>
      </el-form>
    </el-card>
  </main>
</template>
