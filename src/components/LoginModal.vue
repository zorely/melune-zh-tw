<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconX from '@iconify/icons-tabler/x';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconBrandWechat from '@iconify/icons-tabler/brand-wechat';
import iconSend from '@iconify/icons-tabler/send';
import iconQrcode from '@iconify/icons-tabler/qrcode';
import iconExternalLink from '@iconify/icons-tabler/external-link';
import iconScan from '@iconify/icons-tabler/scan';
import { useUiStore } from '@/stores/ui';
import { useAccountsStore } from '@/stores/accounts';
import { usePluginsStore } from '@/stores/plugins';
import { useDraggableSheet } from '@/composables/useDraggableSheet';
import { echoSystem } from '@/native/echoSystem';
import { isDesktopUiMode } from '@/platform/runtime';
import { extractAccountFromLogin, kugouApi } from '@/services/kugou/kugouEngine';
import PureToneMark from './PureToneMark.vue';

const ui = useUiStore();
const accounts = useAccountsStore();
const plugins = usePluginsStore();

const dragSheet = useDraggableSheet({
  onDismiss: () => {
    ui.loginModalOpen = false;
  },
});

type LoginMode = 'wechat' | 'sms' | 'password' | 'qr';
const isDesktop = isDesktopUiMode();
const mode = ref<LoginMode>(isDesktop ? 'qr' : 'wechat');

// SMS / Password state
const mobile = ref('');
const smsCode = ref('');
const smsCountdown = ref(0);
const username = ref('');
const password = ref('');
const submitting = ref(false);
const errorMsg = ref('');

// WeChat login state
const wxLoading = ref(false);
const wxUuid = ref('');
const wxRawBase64 = ref('');
const wxQrImg = ref('');
const wxStatusText = ref('');
const wxShowQr = ref(false);
let wxSessionSeq = 0;

// KuGou QR state (Same-device friendly!)
const qrKey = ref('');
const qrImg = ref('');
const qrRawBase64 = ref('');
const qrUrl = ref('');
const qrStatusText = ref('');
let qrTimer: ReturnType<typeof setInterval> | null = null;
let smsTimer: ReturnType<typeof setInterval> | null = null;

function stopAllPolling() {
  wxSessionSeq += 1;
  if (qrTimer) {
    clearInterval(qrTimer);
    qrTimer = null;
  }
}

onUnmounted(() => {
  stopAllPolling();
  if (smsTimer) clearInterval(smsTimer);
});

watch(
  () => ui.loginModalOpen,
  (open) => {
    errorMsg.value = '';
    if (!open) {
      stopAllPolling();
      wxStatusText.value = '';
      wxShowQr.value = false;
    } else if (mode.value === 'qr') {
      void loadKugouQr();
    }
  },
  { immediate: true },
);

watch(mode, (m) => {
  errorMsg.value = '';
  stopAllPolling();
  if (m === 'qr' && ui.loginModalOpen) {
    void loadKugouQr();
  } else if (m === 'wechat' && isDesktop && ui.loginModalOpen) {
    wxShowQr.value = true;
    void ensureWxSession().then((s) => {
      if (s) void startWxLongPoll(s.uuid);
    });
  }
});

async function finishLogin(body: Record<string, any>) {
  const profile = extractAccountFromLogin(body);
  if (!profile) {
    errorMsg.value = String(body?.error_msg || body?.msg || '登入未返回有效憑證，請重試');
    return;
  }
  stopAllPolling();
  echoSystem.haptic('success');
  await accounts.addOrUpdateAccount(profile);
  ui.loginModalOpen = false;
  ui.showToast(`歡迎回來，${profile.nickname}`);
  void plugins.notifyAuthLogin(profile.userid);
}

// ---- WeChat Login Flow ----

async function ensureWxSession(): Promise<{ uuid: string; rawBase64: string; qrImg: string } | null> {
  if (wxUuid.value && wxRawBase64.value) {
    return { uuid: wxUuid.value, rawBase64: wxRawBase64.value, qrImg: wxQrImg.value };
  }
  wxLoading.value = true;
  errorMsg.value = '';
  wxStatusText.value = '正在準備微信登入憑證…';
  try {
    const res = await kugouApi.createWxLogin();
    wxUuid.value = res.uuid;
    wxRawBase64.value = res.rawBase64;
    wxQrImg.value = res.qrImg;
    return res;
  } catch (e: any) {
    const msg = e?.body?.msg?.message || e?.body?.error_msg || e?.message || '獲取微信登入憑證失敗';
    errorMsg.value = String(msg);
    wxStatusText.value = '';
    return null;
  } finally {
    wxLoading.value = false;
  }
}

async function startWxLongPoll(uuid: string) {
  const mySeq = ++wxSessionSeq;
  wxStatusText.value = '等待你在微信中確認授權，完成後返回即自動登入…';

  while (mySeq === wxSessionSeq && ui.loginModalOpen && mode.value === 'wechat') {
    try {
      const check = await kugouApi.checkWxLogin(uuid);
      if (mySeq !== wxSessionSeq) break;
      const body = check?.body || {};
      const code = Number(body.wx_errcode ?? body.status ?? 0);

      if (code === 405 && body.wx_code) {
        wxStatusText.value = '微信已授權，正在登入酷狗帳號…';
        const loginRes = await kugouApi.loginByOpenPlat(String(body.wx_code));
        if (mySeq !== wxSessionSeq) break;
        await finishLogin(loginRes.body);
        return;
      } else if (code === 404) {
        wxStatusText.value = '已掃描，請在微信中點擊「允許」確認登入…';
      } else if (code === 402 || code === 403) {
        wxUuid.value = '';
        wxRawBase64.value = '';
        wxQrImg.value = '';
        wxStatusText.value = code === 403 ? '你已取消微信授權，請重新點擊登入' : '授權憑證已過期，請重新點擊登入';
        return;
      }
    } catch {
      if (mySeq !== wxSessionSeq) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

async function handleOneTapWeChat(action: 'scan' | 'share') {
  echoSystem.haptic('light');
  wxUuid.value = '';
  wxRawBase64.value = '';
  const session = await ensureWxSession();
  if (!session) return;

  void startWxLongPoll(session.uuid);

  if (action === 'scan') {
    const res = await echoSystem.launchWeChatScanWithQr(session.rawBase64);
    if (res.launched) {
      ui.showToast('已存相簿首張並喚起微信，點右下角相簿選取即登入', 3500);
    } else {
      wxShowQr.value = true;
      errorMsg.value = res.message || '未能自動喚起微信，可直接掃碼下方二維碼';
    }
  } else {
    const res = await echoSystem.shareQrToWeChat(session.rawBase64);
    if (res.launched) {
      ui.showToast('請發給檔案傳輸助手並長按識別登入', 3500);
    } else {
      wxShowQr.value = true;
      errorMsg.value = res.message || '未能喚起微信分享';
    }
  }
}

async function toggleShowWxQr() {
  wxShowQr.value = !wxShowQr.value;
  if (wxShowQr.value) {
    const session = await ensureWxSession();
    if (session) void startWxLongPoll(session.uuid);
  }
}

// ---- SMS & Password ----

async function handleSendSms() {
  const num = mobile.value.trim();
  if (!/^1\d{10}$/.test(num)) {
    errorMsg.value = '請輸入正確的 11 位手機號';
    return;
  }
  echoSystem.haptic('light');
  errorMsg.value = '';
  try {
    const res = await kugouApi.sendSmsCode(num);
    if (Number(res?.body?.status) === 0) {
      errorMsg.value = String(res?.body?.error_msg || res?.body?.data || '驗證碼傳送失敗');
      return;
    }
    ui.showToast('簡訊驗證碼已傳送');
    smsCountdown.value = 60;
    if (smsTimer) clearInterval(smsTimer);
    smsTimer = setInterval(() => {
      smsCountdown.value -= 1;
      if (smsCountdown.value <= 0 && smsTimer) {
        clearInterval(smsTimer);
        smsTimer = null;
      }
    }, 1000);
  } catch (e: any) {
    errorMsg.value = e?.body?.error_msg || e?.message || '傳送驗證碼失敗';
  }
}

async function submitSms() {
  if (!mobile.value.trim() || !smsCode.value.trim()) {
    errorMsg.value = '請填寫手機號與驗證碼';
    return;
  }
  submitting.value = true;
  errorMsg.value = '';
  try {
    const res = await kugouApi.loginBySms(mobile.value.trim(), smsCode.value.trim());
    await finishLogin(res.body);
  } catch (e: any) {
    errorMsg.value = e?.body?.error_msg || e?.message || '驗證碼登入失敗';
  } finally {
    submitting.value = false;
  }
}

async function submitPassword() {
  if (!username.value.trim() || !password.value) {
    errorMsg.value = '請填寫酷狗帳號與密碼';
    return;
  }
  submitting.value = true;
  errorMsg.value = '';
  try {
    const res = await kugouApi.loginByPassword(username.value.trim(), password.value);
    await finishLogin(res.body);
  } catch (e: any) {
    errorMsg.value = e?.body?.error_msg || e?.message || '帳號密碼登入失敗';
  } finally {
    submitting.value = false;
  }
}

// ---- KuGou App QR (Same-Device First!) ----

async function loadKugouQr() {
  stopAllPolling();
  qrStatusText.value = '正在生成酷狗登入二維碼…';
  qrImg.value = '';
  qrRawBase64.value = '';
  qrUrl.value = '';
  try {
    const qr = await kugouApi.createLoginQr();
    qrKey.value = qr.key;
    qrImg.value = qr.qrImg;
    qrRawBase64.value = qr.rawBase64;
    qrUrl.value = qr.url;
    qrStatusText.value = '點擊下方一鍵開啟酷狗掃碼，或截圖/直接掃碼登入';
    qrTimer = setInterval(async () => {
      if (!qrKey.value) return;
      try {
        const check = await kugouApi.checkLoginQr(qrKey.value);
        const st = Number(check?.body?.data?.status ?? 0);
        if (st === 0) {
          qrStatusText.value = '二維碼已過期，請點擊重新整理';
          stopAllPolling();
        } else if (st === 2) {
          qrStatusText.value = '已掃描，請在酷狗中點擊確認登入…';
        } else if (st === 4) {
          stopAllPolling();
          await finishLogin(check.body);
        }
      } catch {
        // continue polling
      }
    }, 2200);
  } catch (e: any) {
    qrStatusText.value = e?.message || '二維碼獲取失敗，請點擊重試';
  }
}

async function handleSameDeviceKugouQr() {
  echoSystem.haptic('light');
  if (!qrRawBase64.value) {
    await loadKugouQr();
  }
  if (!qrRawBase64.value) return;
  const res = await echoSystem.launchKugouWithQr(qrRawBase64.value);
  if (res.launched) {
    qrStatusText.value = `等待你在${res.appName || '酷狗'}中掃碼確認，返回後將自動登入…`;
    ui.showToast(res.message || '已存相簿首張並開啟酷狗', 3500);
  } else {
    ui.showToast(res.message || '二維碼已儲存至相簿首張，開啟酷狗掃一掃即可', 3200);
  }
}

async function handleOpenKugouH5() {
  echoSystem.haptic('light');
  if (!qrUrl.value) return;
  await echoSystem.openExternalUrl(qrUrl.value);
}
</script>

<template>
  <Transition name="lg-modal" appear>
    <div
      v-if="ui.loginModalOpen"
      class="fixed inset-0 z-[90] flex flex-col justify-end lg-scrim"
      @click="ui.loginModalOpen = false"
    >
      <div class="lg-sheet-slide" @click.stop>
        <div
          class="lg-sheet-panel rounded-t-[28px] px-5 pt-2 pb-[calc(var(--safe-bottom)+24px)] max-h-[88vh] am-scroll"
          :style="dragSheet.sheetStyle.value"
        >
        <div
          class="touch-none pt-1 pb-3"
          @touchstart="dragSheet.onHandleTouchStart"
          @touchmove="dragSheet.onHandleTouchMove"
          @touchend="dragSheet.onHandleTouchEnd"
          @touchcancel="dragSheet.onHandleTouchEnd"
        >
          <div class="w-11 h-1.5 rounded-full bg-[var(--text-tertiary)]/55 mx-auto" />
        </div>

        <div class="flex items-center justify-between mb-4">
          <div class="flex items-center gap-3">
            <PureToneMark :size="38" />
            <div>
              <h2 class="text-[20px] font-bold tracking-tight text-[var(--text-primary)]">登入酷狗帳號</h2>
              <p class="text-[12px] text-[var(--text-secondary)] mt-0.5">迷音本地直連 · 支援多號獨立領 VIP</p>
            </div>
          </div>
          <button
            type="button"
            class="w-9 h-9 rounded-full bg-[var(--bg-subtle)] border-0 flex items-center justify-center text-[var(--text-primary)] am-tap"
            @click="ui.loginModalOpen = false"
          >
            <Icon :icon="iconX" class="w-4 h-4" />
          </button>
        </div>

        <!-- 4-Way Segmented Control -->
        <div class="grid grid-cols-4 p-1 rounded-2xl bg-[var(--bg-subtle)] mb-5">
          <button
            v-for="tab in [
              { id: 'wechat', label: '微信' },
              { id: 'qr', label: '酷狗掃碼' },
              { id: 'sms', label: '驗證碼' },
              { id: 'password', label: '密碼' },
            ]"
            :key="tab.id"
            type="button"
            class="h-8 rounded-[11px] text-[13px] font-semibold border-0 transition-all"
            :class="
              mode === tab.id
                ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-sm'
                : 'bg-transparent text-[var(--text-secondary)]'
            "
            @click="echoSystem.haptic('selection'); mode = tab.id as LoginMode"
          >
            {{ tab.label }}
          </button>
        </div>

        <!-- TAB 1: ONE-TAP WECHAT LOGIN -->
        <div v-if="mode === 'wechat'" class="space-y-3">
          <div class="rounded-[20px] bg-[var(--bg-card)] p-4 text-center">
            <div class="w-14 h-14 rounded-2xl bg-[#07C160]/12 text-[#07C160] mx-auto flex items-center justify-center mb-3">
              <Icon :icon="iconBrandWechat" class="w-8 h-8" />
            </div>
            <template v-if="!isDesktop">
              <div class="text-[17px] font-bold text-[var(--text-primary)]">呼叫本機微信快速登入</div>
              <p class="text-[12px] text-[var(--text-secondary)] mt-1.5 leading-relaxed">
                點擊後將自動把授權圖存至相簿首張並喚起微信掃一掃，點右下角相簿選取確認後返回即可自動登入。
              </p>

              <button
                type="button"
                class="mt-4 w-full h-12 rounded-[14px] bg-[#07C160] text-white text-[16px] font-semibold border-0 flex items-center justify-center gap-2 am-tap"
                :disabled="wxLoading"
                @click="handleOneTapWeChat('scan')"
              >
                <Icon :icon="iconBrandWechat" class="w-5 h-5" />
                <span>{{ wxLoading ? '正在連線微信…' : '一鍵開啟微信掃一掃登入' }}</span>
              </button>

              <button
                type="button"
                class="mt-2.5 w-full h-11 rounded-[12px] bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[14px] font-semibold border-0 flex items-center justify-center gap-1.5 am-tap"
                :disabled="wxLoading"
                @click="handleOneTapWeChat('share')"
              >
                <Icon :icon="iconSend" class="w-4 h-4 text-[#07C160]" />
                <span>傳送到微信「檔案傳輸助手」長按識別</span>
              </button>
            </template>
            <template v-else>
              <div class="text-[16px] font-bold text-[var(--text-primary)]">手機微信掃碼登入</div>
              <p class="text-[12px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                開啟手機微信掃一掃下方二維碼確認授權即可自動同步帳號
              </p>
            </template>

            <p v-if="wxStatusText" class="text-[13px] am-accent-text font-medium mt-3 leading-snug">
              {{ wxStatusText }}
            </p>
            <p v-if="errorMsg" class="text-[13px] text-[#ff3b30] mt-2">{{ errorMsg }}</p>

            <div class="mt-4 pt-3 am-hairline-t">
              <button
                type="button"
                class="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-secondary)] bg-transparent border-0 p-1 am-tap"
                @click="toggleShowWxQr"
              >
                <Icon :icon="iconQrcode" class="w-4 h-4" />
                <span>{{ wxShowQr ? '收起二維碼' : '展開二維碼' }}</span>
              </button>

              <div v-if="wxShowQr" class="mt-3 flex flex-col items-center">
                <div class="w-44 h-44 rounded-2xl bg-white p-2.5 flex items-center justify-center shadow-sm">
                  <img v-if="wxQrImg" :src="wxQrImg" alt="微信登入二維碼" class="w-full h-full object-contain" />
                  <span v-else class="text-[12px] text-neutral-400">正在載入二維碼…</span>
                </div>
                <button
                  type="button"
                  class="mt-2.5 px-3.5 h-8 rounded-full bg-[var(--bg-subtle)] text-[12px] font-medium text-[var(--text-primary)] border-0 inline-flex items-center gap-1 am-tap"
                  @click="wxUuid = ''; wxRawBase64 = ''; wxQrImg = ''; ensureWxSession().then((s) => s && startWxLongPoll(s.uuid))"
                >
                  <Icon :icon="iconRefresh" class="w-3.5 h-3.5" />
                  <span>重新整理二維碼</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- TAB 2: KUGOU QR (Same-Device First, No "Other Device" Warning!) -->
        <div v-else-if="mode === 'qr'" class="rounded-[20px] bg-[var(--bg-card)] p-4 flex flex-col items-center">
          <div class="w-44 h-44 rounded-2xl bg-white p-2.5 flex items-center justify-center shadow-sm">
            <img v-if="qrImg" :src="qrImg" alt="酷狗登入二維碼" class="w-full h-full object-contain" />
            <span v-else class="text-[12px] text-neutral-400">載入中…</span>
          </div>

          <p class="text-[13px] text-[var(--text-secondary)] mt-3 text-center leading-snug px-2">
            {{ qrStatusText }}
          </p>

          <button
            v-if="!isDesktop"
            type="button"
            class="mt-4 w-full h-12 rounded-[14px] am-accent-bg text-[var(--accent-fg)] text-[15px] font-semibold border-0 flex items-center justify-center gap-2 am-tap"
            :disabled="!qrImg"
            @click="handleSameDeviceKugouQr"
          >
            <Icon :icon="iconScan" class="w-5 h-5" />
            <span>儲存二維碼並一鍵開啟酷狗</span>
          </button>

          <div class="grid grid-cols-2 gap-2.5 w-full mt-2.5">
            <button
              type="button"
              class="h-10 rounded-[12px] bg-[var(--bg-subtle)] text-[13px] font-semibold text-[var(--text-primary)] border-0 flex items-center justify-center gap-1.5 am-tap"
              :disabled="!qrUrl"
              @click="handleOpenKugouH5"
            >
              <Icon :icon="iconExternalLink" class="w-4 h-4" />
              <span>網頁授權跳轉</span>
            </button>
            <button
              type="button"
              class="h-10 rounded-[12px] bg-[var(--bg-subtle)] text-[13px] font-semibold text-[var(--text-primary)] border-0 flex items-center justify-center gap-1.5 am-tap"
              @click="loadKugouQr"
            >
              <Icon :icon="iconRefresh" class="w-4 h-4" />
              <span>重新整理二維碼</span>
            </button>
          </div>
        </div>

        <!-- TAB 3: SMS Form -->
        <form v-else-if="mode === 'sms'" class="space-y-3" @submit.prevent="submitSms">
          <div class="rounded-2xl bg-[var(--bg-card)] overflow-hidden divide-y divide-[var(--hairline)]">
            <input
              v-model="mobile"
              type="tel"
              inputmode="numeric"
              placeholder="輸入 11 位手機號"
              class="am-input"
            />
            <div class="flex items-center pr-2">
              <input
                v-model="smsCode"
                type="text"
                inputmode="numeric"
                placeholder="輸入簡訊驗證碼"
                class="am-input flex-1"
              />
              <button
                type="button"
                class="px-3.5 h-8 rounded-full text-[13px] font-semibold border-0 am-tap shrink-0"
                :class="smsCountdown > 0 ? 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]' : 'am-accent-text bg-transparent'"
                :disabled="smsCountdown > 0"
                @click="handleSendSms"
              >
                {{ smsCountdown > 0 ? `${smsCountdown}s` : '獲取驗證碼' }}
              </button>
            </div>
          </div>

          <p v-if="errorMsg" class="text-[13px] text-[#ff3b30] px-1">{{ errorMsg }}</p>

          <button
            type="submit"
            class="w-full h-12 rounded-[14px] am-accent-bg text-[var(--accent-fg)] text-[16px] font-semibold border-0 am-tap mt-2"
            :disabled="submitting"
          >
            {{ submitting ? '登入中…' : '登入' }}
          </button>
        </form>

        <!-- TAB 4: Password Form -->
        <form v-else class="space-y-3" @submit.prevent="submitPassword">
          <div class="rounded-2xl bg-[var(--bg-card)] overflow-hidden divide-y divide-[var(--hairline)]">
            <input v-model="username" type="text" placeholder="酷狗帳號 / 手機號" class="am-input" />
            <input v-model="password" type="password" placeholder="密碼" class="am-input" />
          </div>
          <p v-if="errorMsg" class="text-[13px] text-[#ff3b30] px-1">{{ errorMsg }}</p>
          <button
            type="submit"
            class="w-full h-12 rounded-[14px] am-accent-bg text-[var(--accent-fg)] text-[16px] font-semibold border-0 am-tap mt-2"
            :disabled="submitting"
          >
            {{ submitting ? '登入中…' : '登入' }}
          </button>
        </form>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.am-input {
  width: 100%;
  height: 48px;
  padding: 0 16px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-size: 16px;
  outline: none;
}
.am-input::placeholder {
  color: var(--text-tertiary);
}
</style>
