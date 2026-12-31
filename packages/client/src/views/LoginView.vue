<script setup lang="ts">
import { deploymentUrl } from '@/utils/deployment-url'
import LanguageSwitch from '@/components/layout/LanguageSwitch.vue'
import ThemeSwitch from '@/components/layout/ThemeSwitch.vue'
import { copyToClipboard } from '@/utils/clipboard'
import { computed, ref, onMounted, onBeforeUnmount } from "vue";
import { NButton, NModal } from "naive-ui";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { setApiKey, clearApiKey, hasApiKey } from "@/api/client";
import { fetchAuthStatus, loginWithPassword, type LoginResponse } from "@/api/studio/auth";
import WeChatLogin from "@/components/auth/WeChatLogin.vue";
import type { DeviceLoginSession } from "@/api/studio/device-login";
import { useProfilesStore } from "@/stores/hermes/profiles";
import { desktopBridge, isDesktopShell } from "@/utils/desktop-bridge";
import { resolveLoginRedirect } from "@/utils/login-redirect";
import { useTheme } from "@/composables/useTheme";

const LOCK_CLEAR_COMMAND = 'hermes-web-ui clear-login-locks --restart'
const PASSWORD_RESET_COMMAND = 'hermes-web-ui reset-default-login'
const showPassword = ref(false)
const copiedCommand = ref('')
let copyTimer: ReturnType<typeof setTimeout> | null = null
onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
})

function clearError() {
  if (errorMsg.value) errorMsg.value = ''
}

function togglePasswordVisibility() {
  showPassword.value = !showPassword.value
}

async function copyCommand(command: string) {
  const ok = await copyToClipboard(command)
  if (!ok) return
  copiedCommand.value = command
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => {
    if (copiedCommand.value === command) copiedCommand.value = ''
  }, 2000)
}

const { t } = useI18n();
const router = useRouter();
const route = useRoute();
const { activateUserTheme } = useTheme();

const username = ref("");
const password = ref("");
const loading = ref(false);
const errorMsg = ref("");
const showLockResetHint = ref(false);
const tokenPlatformBaseUrl = ref("");
const showInitialCredentials = ref(false);
const showWeChatLogin = ref(false);
const desktopShell = isDesktopShell() && desktopBridge()?.remoteMode !== true;
const showWeChat = computed(() => Boolean(tokenPlatformBaseUrl.value));

if (desktopShell) {
  // Desktop login is a recovery path. Drop stale JWTs before any background
  // request can reuse them and show an unrelated expiry notice.
  clearApiKey();
} else if (hasApiKey()) {
  router.replace(resolveLoginRedirect(route.query.redirect));
}

onMounted(async () => {
  try {
    const status = await fetchAuthStatus();
    showInitialCredentials.value = status.hasUsers === false;
    tokenPlatformBaseUrl.value = status.tokenPlatformBaseUrl || "";
  } catch {
    // Login remains available; the submit request will surface connection errors.
  }
});

async function handleLogin() {
  await handlePasswordLogin();
}

function completeSignIn(session: LoginResponse) {
  if (session.activeProfile) {
    const profiles = useProfilesStore();
    profiles.activeProfileName = session.activeProfile;
    localStorage.setItem("hermes_active_profile_name", session.activeProfile);
  }
  setApiKey(session.token);
  activateUserTheme(session.userId, session.theme);
  void router.replace(resolveLoginRedirect(route.query.redirect));
}

function completeWeChatSignIn(session: DeviceLoginSession) {
  completeSignIn({
    ...session,
    userId: session.userId ?? session.user.id,
    activeProfile: session.activeProfile ?? session.user.active_profile,
  });
}

async function handlePasswordLogin() {
  if (!username.value.trim() || !password.value) {
    errorMsg.value = t("login.credentialsRequired");
    return;
  }

  loading.value = true;
  errorMsg.value = "";
  showLockResetHint.value = false;

  try {
    const session = await loginWithPassword(username.value.trim(), password.value);
    completeSignIn(session);
  } catch (err: any) {
    if (err.status === 429 || err.status === 503) {
      errorMsg.value = t("login.tooManyAttempts");
      showLockResetHint.value = true;
    } else {
      errorMsg.value = err.message || t("login.invalidCredentials");
    }
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="login-view">
    <div class="login-card" data-theme-surface="card">
      <div class="login-toolbar"><ThemeSwitch /><LanguageSwitch size="small" /></div>
      <div class="login-logo">
        <img :src="deploymentUrl('/logo.png')" alt="Quant Studio" width="80" height="80" />
      </div>
      <h1 class="login-title">{{ t("login.title") }}</h1>
      <p class="login-desc">{{ t("login.description") }}</p>
      <p v-if="showInitialCredentials" class="login-default-hint">{{ t("login.defaultCredentialsHint") }}</p>

      <form class="login-form" @submit.prevent="handleLogin">
        <input
          id="login-username" @input="clearError"
          v-model="username"
          type="text"
          class="login-input"
          :placeholder="t(showWeChat ? 'login.credentialIdentifier' : 'login.usernamePlaceholder')"
          autocomplete="username"
          autofocus
        />
        <div class="login-password">
          <input
          id="login-password" @input="clearError"
          v-model="password"
          :type="showPassword ? 'text' : 'password'"
          class="login-input"
          :placeholder="t('login.passwordPlaceholder')"
          autocomplete="current-password"
        />

              <button
                type="button"
                class="login-visibility-btn"
                :aria-label="showPassword ? t('login.hidePassword') : t('login.showPassword')"
                :aria-pressed="showPassword"
                :title="showPassword ? t('login.hidePassword') : t('login.showPassword')"
                :disabled="loading"
                @click="togglePasswordVisibility"
              >
                <svg v-if="showPassword" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-10-8-10-8a18.45 18.45 0 0 1 5.06-5.94" />
                  <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19" />
                  <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                  <line x1="1" y1="1" x2="23" y2="23" />
                </svg>
                <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M2 12s3-8 10-8 10 8 10 8-3 8-10 8-10-8-10-8Z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </button>
            </div>
        <div v-if="errorMsg" role="alert" class="login-error">{{ errorMsg }}</div>
        <div v-if="showLockResetHint" class="login-lock-hint">
          <template v-if="desktopShell">
            <span>{{ t("login.desktopLockResetHint") }}</span>
          </template>
          <template v-else>
            <span>{{ t("login.lockResetHint") }}</span>
              <div class="login-lock-cmd">
                <code>{{ LOCK_CLEAR_COMMAND }}</code>
                <button
                  type="button"
                  class="login-copy-btn"
                  :aria-label="copiedCommand === LOCK_CLEAR_COMMAND ? t('common.copied') : t('common.copy')"
                  :title="copiedCommand === LOCK_CLEAR_COMMAND ? t('common.copied') : t('common.copy')"
                  @click="copyCommand(LOCK_CLEAR_COMMAND)"
                >
                  <svg v-if="copiedCommand === LOCK_CLEAR_COMMAND" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="9" y="9" width="13" height="13" rx="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                </button>
              </div>
              <p class="login-lock-hint__text">{{ t('login.defaultLoginResetHint') }}</p>
              <div class="login-lock-cmd">
                <code>{{ PASSWORD_RESET_COMMAND }}</code>
                <button
                  type="button"
                  class="login-copy-btn"
                  :aria-label="copiedCommand === PASSWORD_RESET_COMMAND ? t('common.copied') : t('common.copy')"
                  :title="copiedCommand === PASSWORD_RESET_COMMAND ? t('common.copied') : t('common.copy')"
                  @click="copyCommand(PASSWORD_RESET_COMMAND)"
                >
                  <svg v-if="copiedCommand === PASSWORD_RESET_COMMAND" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="9" y="9" width="13" height="13" rx="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                </button>
              </div>
          </template>
        </div>
        <button type="submit" class="login-btn" :disabled="loading">
          {{ loading ? "..." : t("login.submit") }}
        </button>
      </form>
      <NButton v-if="showWeChat" class="wechat-login-trigger" secondary @click="showWeChatLogin = true">
        {{ t('login.wechatLogin') }}
      </NButton>
    </div>
    <NModal v-model:show="showWeChatLogin" preset="dialog" :title="t('login.wechatLogin')" :mask-closable="false">
      <WeChatLogin v-if="showWeChatLogin" :base-url="tokenPlatformBaseUrl" @signed-in="completeWeChatSignIn" />
    </NModal>
  </div>
</template>

<style scoped lang="scss">
@use "@/styles/variables" as *;

.login-view {
  min-height: calc(100 * var(--vh));
  padding-block: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--theme-content-bg, $bg-primary);
}

.login-card {
  width: 460px;
  max-width: calc(100vw - 32px);
  padding: 56px;
  border: var(--border-width, 1px) solid $border-color;
  border-radius: $radius-lg;
  background: var(--theme-card-bg, $bg-card);
  text-align: center;

  @media (max-width: $breakpoint-mobile) {
    padding: calc(32px * var(--spacing-scale, 1)) calc(24px * var(--spacing-scale, 1));
  }
}

.login-logo {
  margin-bottom: 24px;

  img {
    border-radius: 25%;
  }
}

.login-title {
  font-size: calc(var(--font-size-base, 14px) * 26 / 14);
  font-weight: 600;
  color: $text-primary;
  margin: 0 0 10px;
}

.login-desc {
  font-size: calc(var(--font-size-base, 14px) * 14 / 14);
  color: $text-muted;
  margin: 0 0 12px;
  line-height: var(--line-height, 1.6);
}

.login-default-hint {
  margin: 0 0 28px;
  font-family: var(--font-code, $font-code);
  font-size: calc(var(--font-size-base, 14px) * 13 / 14);
  color: $text-secondary;
}

.login-toolbar { display: flex; justify-content: flex-end; align-items: center; gap: 8px; }
.login-password { position: relative; }
.login-password .login-input { padding-inline-end: 48px; }
.login-visibility-btn, .login-copy-btn {
  display: inline-grid; place-items: center; flex: none; width: 36px; height: 36px;
  border: 0; background: transparent; color: $text-secondary; cursor: pointer;
}
.login-visibility-btn { position: absolute; inset-inline-end: 4px; top: 50%; transform: translateY(-50%); }
.login-lock-cmd { display: flex; align-items: center; text-align: start; }
.login-lock-cmd code { flex: 1; min-width: 0; overflow-wrap: anywhere; }

.login-form {
  display: flex;
  flex-direction: column;
  gap: calc(14px * var(--spacing-scale, 1));
}

.wechat-login-trigger {
  margin-top: 14px;
  width: 100%;
}

.login-input {
  width: 100%;
  padding: calc(14px * var(--spacing-scale, 1)) calc(16px * var(--spacing-scale, 1));
  border: var(--border-width, 1px) solid $border-color;
  border-radius: $radius-sm;
  font-size: calc(var(--font-size-base, 14px) * 15 / 14);
  color: $text-primary;
  background: var(--theme-input-bg, $bg-input);
  outline: none;
  transition: border-color $transition-fast;
  box-sizing: border-box;
  font-family: var(--font-code, $font-code);

  &::placeholder {
    color: $text-muted;
  }

  &:focus {
    border-color: $accent-primary;
  }
}

.login-error {
  font-size: calc(var(--font-size-base, 14px) * 13 / 14);
  color: $error;
  text-align: start;
}

.login-lock-hint {
  padding: calc(10px * var(--spacing-scale, 1)) calc(12px * var(--spacing-scale, 1));
  border: var(--border-width, 1px) solid rgba(var(--warning-rgb), 0.35);
  border-radius: $radius-sm;
  background: rgba(var(--warning-rgb), 0.08);
  color: $text-secondary;
  font-size: calc(var(--font-size-base, 14px) * 12 / 14);
  line-height: var(--line-height, 1.5);
  text-align: start;

  code {
    display: block;
    margin-top: 4px;
    color: $text-primary;
    font-family: var(--font-code, $font-code);
    word-break: break-all;
  }
}

.login-btn {
  width: 100%;
  padding: calc(14px * var(--spacing-scale, 1));
  border: none;
  border-radius: $radius-sm;
  background: $accent-primary;
  color: var(--text-on-accent);
  font-size: calc(var(--font-size-base, 14px) * 15 / 14);
  font-weight: 500;
  cursor: pointer;
  transition: opacity $transition-fast;

  &:hover {
    opacity: 0.85;
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}
</style>
