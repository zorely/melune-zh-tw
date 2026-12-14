<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconChevronDown from '@iconify/icons-tabler/chevron-down';
import iconDevices from '@iconify/icons-tabler/devices';
import iconDeviceMobile from '@iconify/icons-tabler/device-mobile';
import iconDeviceDesktop from '@iconify/icons-tabler/device-desktop';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconLogout from '@iconify/icons-tabler/logout';
import iconX from '@iconify/icons-tabler/x';
import {
  groupKugouLoginDevices,
  kugouApi,
  type KugouLoginDeviceGroup,
  type KugouLoginDeviceItem,
} from '@/services/kugou/kugouEngine';
import { useUiStore } from '@/stores/ui';
import SmoothCollapse from './SmoothCollapse.vue';
import { echoSystem } from '@/native/echoSystem';

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const ui = useUiStore();
const loading = ref(false);
const errorMsg = ref('');
const devices = ref<KugouLoginDeviceItem[]>([]);
const kickingKey = ref('');
const expandedGroups = ref<Set<string>>(new Set());

const deviceGroups = computed<KugouLoginDeviceGroup[]>(() => groupKugouLoginDevices(devices.value));

const headerBadgeText = computed(() => {
  const gCount = deviceGroups.value.length;
  const sCount = devices.value.length;
  if (sCount <= 0) return '';
  return gCount === sCount ? `${gCount} 台` : `${gCount} 台 · ${sCount} 会话`;
});

function formatShortActiveTime(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  const nowYear = String(new Date().getFullYear());
  if (clean.startsWith(`${nowYear}-`)) {
    return clean.slice(nowYear.length + 1);
  }
  return clean;
}

function formatShortPlatform(raw: string): string {
  return String(raw || '')
    .replace(/^安卓酷狗概念版$/i, '酷狗概念版')
    .replace(/^安卓酷狗音乐$/i, '酷狗安卓')
    .trim();
}

function formatDeviceSubtitle(dev: KugouLoginDeviceItem, includeMidTail = false): string {
  const parts: string[] = [];
  const plat = formatShortPlatform(dev.platform);
  if (plat) parts.push(plat);
  const t = formatShortActiveTime(dev.loginTime);
  if (t) parts.push(t);
  if (dev.ip) parts.push(dev.ip);
  if (includeMidTail && dev.mid) {
    parts.push(`#${dev.mid.slice(-4)}`);
  }
  return parts.join(' · ') || '線上會話';
}

function toggleGroupExpand(key: string) {
  echoSystem.haptic('selection');
  const next = new Set(expandedGroups.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expandedGroups.value = next;
}

async function loadDevices() {
  loading.value = true;
  errorMsg.value = '';
  try {
    const res = await kugouApi.getLoginDevices();
    if (!res.ok) {
      devices.value = [];
      errorMsg.value = res.errorMessage || '獲取登入裝置失敗，登入狀態可能已失效';
    } else {
      devices.value = res.devices;
    }
  } catch (err: any) {
    errorMsg.value = err?.message || '獲取登入裝置列表失敗，請稍後重試';
  } finally {
    loading.value = false;
  }
}

async function kickDevice(dev: KugouLoginDeviceItem) {
  if (!dev.canKick || dev.isCurrent || kickingKey.value) return;
  echoSystem.haptic('medium');
  kickingKey.value = dev.id;
  try {
    const res = await kugouApi.kickLoginDevice({
      mid: dev.mid,
      tokenTag: dev.tokenTag,
      appId: dev.appId,
      clientVer: dev.clientVer,
    });
    if (res.ok) {
      devices.value = devices.value.filter((d) => d.id !== dev.id);
      echoSystem.haptic('success');
      ui.showToast(`已將「${dev.deviceName}」踢下線`);
    } else {
      ui.showToast(res.message || '下線失敗，請稍後重試');
    }
  } finally {
    kickingKey.value = '';
  }
}

async function kickGroup(group: KugouLoginDeviceGroup) {
  const targets = group.kickableSessions;
  if (!targets.length || kickingKey.value) return;
  if (targets.length === 1) {
    await kickDevice(targets[0]);
    return;
  }
  echoSystem.haptic('medium');
  kickingKey.value = group.key;
  const succeededIds = new Set<string>();
  try {
    for (const dev of targets) {
      const res = await kugouApi.kickLoginDevice({
        mid: dev.mid,
        tokenTag: dev.tokenTag,
        appId: dev.appId,
        clientVer: dev.clientVer,
      });
      if (res.ok) succeededIds.add(dev.id);
    }
    if (succeededIds.size > 0) {
      devices.value = devices.value.filter((d) => !succeededIds.has(d.id));
      echoSystem.haptic('success');
      ui.showToast(`已清理「${group.primary.deviceName}」下 ${succeededIds.size} 個歷史會話`);
    } else {
      ui.showToast('批次下線失敗，請稍後重試');
    }
  } finally {
    kickingKey.value = '';
  }
}

function isDesktopDevice(dev: KugouLoginDeviceItem): boolean {
  return (
    dev.appId === '1001' ||
    dev.appId === '1014' ||
    /pc|win|mac|desktop|web|電腦|網頁/i.test(`${dev.deviceName} ${dev.platform}`)
  );
}

watch(
  () => props.open,
  (val) => {
    if (val) {
      expandedGroups.value = new Set();
      void loadDevices();
    }
  },
  { immediate: true },
);
</script>

<template>
  <Teleport to="body">
    <Transition name="dev-sheet-modal" appear>
      <div
        v-if="open"
        class="dev-sheet-backdrop fixed inset-0 z-[130] flex items-end md:items-center justify-center md:p-4"
        data-login-devices-sheet
        @click.self="emit('close')"
      >
        <div
          class="dev-sheet-panel login-devices-panel w-full md:max-w-[476px] min-h-[46vh] max-h-[82vh] rounded-t-[28px] md:rounded-[24px] bg-[var(--lg-sheet-bg)] border border-[var(--hairline)] shadow-2xl flex flex-col overflow-hidden pb-[var(--safe-bottom)] md:pb-0"
          data-login-devices-card
        >
          <!-- Mobile Grabber -->
          <div class="pt-2.5 pb-1 flex justify-center md:hidden">
            <span class="w-9 h-1 rounded-full bg-[var(--text-tertiary)]/35" />
          </div>

          <!-- Header -->
          <div class="px-5 pt-3 md:pt-4 pb-3.5 flex items-center justify-between gap-3 border-b border-[var(--hairline)]">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-9 h-9 rounded-2xl bg-[var(--accent)]/12 am-accent-text flex items-center justify-center shrink-0">
                <Icon :icon="iconDevices" class="w-5 h-5" />
              </span>
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <h3 class="text-[16.5px] font-bold text-[var(--text-primary)] leading-tight m-0">
                    登入裝置管理
                  </h3>
                  <span
                    v-if="headerBadgeText"
                    class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--bg-subtle)] text-[var(--text-secondary)] tabular-nums"
                  >
                    {{ headerBadgeText }}
                  </span>
                </div>
                <p class="text-[12px] text-[var(--text-secondary)] m-0 mt-0.5 truncate">
                  同類會話已摺疊 · 支援單踢或整組下線
                </p>
              </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                class="w-8 h-8 rounded-full bg-[var(--bg-subtle)] border-0 text-[var(--text-secondary)] flex items-center justify-center am-tap cursor-pointer"
                :disabled="loading"
                aria-label="重新整理裝置列表"
                @click="loadDevices"
              >
                <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': loading }" />
              </button>
              <button
                type="button"
                class="w-8 h-8 rounded-full bg-[var(--bg-subtle)] border-0 text-[var(--text-secondary)] flex items-center justify-center am-tap cursor-pointer"
                aria-label="關閉"
                @click="emit('close')"
              >
                <Icon :icon="iconX" class="w-4 h-4" />
              </button>
            </div>
          </div>

          <!-- Body -->
          <div class="flex-1 overflow-y-auto px-4 py-4 space-y-3 bg-[var(--bg-grouped)]">
            <div v-if="loading && !devices.length" class="rounded-2xl bg-[var(--bg-card)] border border-[var(--hairline)] divide-y divide-[var(--hairline)] overflow-hidden">
              <div v-for="i in 3" :key="i" class="px-3.5 py-3 flex items-center gap-3">
                <span class="w-10 h-10 rounded-xl bg-[var(--bg-subtle)] shrink-0 animate-pulse" />
                <div class="flex-1 min-w-0 space-y-2">
                  <div class="h-3.5 w-28 rounded-md bg-[var(--bg-subtle)] animate-pulse" />
                  <div class="h-2.5 w-44 rounded-md bg-[var(--bg-subtle)] animate-pulse" />
                </div>
                <span class="w-14 h-7 rounded-full bg-[var(--bg-subtle)] shrink-0 animate-pulse" />
              </div>
            </div>

            <div
              v-else-if="errorMsg"
              class="rounded-2xl bg-[var(--bg-card)] border border-[var(--hairline)] p-5 text-center space-y-3"
            >
              <div class="text-[13.5px] font-medium text-[var(--text-primary)]">{{ errorMsg }}</div>
              <button
                type="button"
                class="h-8.5 px-5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold border-0 am-tap cursor-pointer"
                @click="loadDevices"
              >
                重新獲取
              </button>
            </div>

            <div
              v-else-if="!deviceGroups.length"
              class="rounded-2xl bg-[var(--bg-card)] border border-[var(--hairline)] py-10 px-5 text-center space-y-2"
            >
              <div class="text-[14px] font-semibold text-[var(--text-primary)]">暫無可顯示的登入裝置</div>
              <div class="text-[12px] text-[var(--text-secondary)]">
                若帳號剛剛登入或切換裝置，可點擊右上角重新整理重試
              </div>
            </div>

            <TransitionGroup
              v-else
              name="dev-list"
              tag="div"
              class="rounded-2xl bg-[var(--bg-card)] border border-[var(--hairline)] divide-y divide-[var(--hairline)] overflow-hidden"
            >
              <div
                v-for="group in deviceGroups"
                :key="group.key"
                data-login-device-row
              >
                <div class="px-3.5 py-3 flex items-center gap-3">
                  <span
                    class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                    :class="group.isCurrent ? 'bg-[#34c759]/14 text-[#34c759]' : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'"
                  >
                    <Icon :icon="isDesktopDevice(group.primary) ? iconDeviceDesktop : iconDeviceMobile" class="w-5 h-5" />
                  </span>

                  <button
                    type="button"
                    class="flex-1 min-w-0 border-0 bg-transparent p-0 text-left"
                    :class="group.sessions.length > 1 ? 'cursor-pointer' : 'cursor-default'"
                    @click="group.sessions.length > 1 && toggleGroupExpand(group.key)"
                  >
                    <div class="flex items-center gap-1.5 min-w-0">
                      <span class="text-[14.5px] font-semibold text-[var(--text-primary)] truncate">
                        {{ group.primary.deviceName }}
                      </span>
                      <span
                        v-if="group.isCurrent"
                        class="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[#34c759]/14 text-[#34c759] shrink-0"
                      >
                        本機
                      </span>
                      <span
                        v-else-if="group.sessions.length > 1"
                        class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--accent)]/12 am-accent-text inline-flex items-center gap-0.5 shrink-0"
                        data-login-device-group-badge
                      >
                        <span>{{ group.sessions.length }} 個會話</span>
                        <Icon
                          :icon="iconChevronDown"
                          class="w-3 h-3 transition-transform duration-200"
                          :class="{ 'rotate-180': expandedGroups.has(group.key) }"
                        />
                      </span>
                      <span
                        v-else-if="group.primary.loginTypeLabel"
                        class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--bg-subtle)] text-[var(--text-secondary)] shrink-0"
                      >
                        {{ group.primary.loginTypeLabel }}
                      </span>
                    </div>
                    <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5 tabular-nums">
                      {{ formatDeviceSubtitle(group.primary) }}
                    </div>
                  </button>

                  <button
                    v-if="group.kickableSessions.length > 0"
                    type="button"
                    class="h-8 px-3 rounded-full bg-[#ff3b30]/12 text-[#ff3b30] text-[12px] font-semibold border-0 inline-flex items-center gap-1 shrink-0 am-tap cursor-pointer disabled:opacity-45"
                    :disabled="Boolean(kickingKey)"
                    @click="kickGroup(group)"
                  >
                    <Icon :icon="iconLogout" class="w-3.5 h-3.5" />
                    <span>
                      {{
                        kickingKey === group.key || kickingKey === group.primary.id
                          ? '下線中'
                          : group.sessions.length > 1
                            ? '全部下線'
                            : '踢下線'
                      }}
                    </span>
                  </button>
                </div>

                <!-- Collapsible Child Sessions for Folded Same-Name Devices -->
                <SmoothCollapse :open="group.sessions.length > 1 && expandedGroups.has(group.key)">
                  <div
                    class="bg-[var(--bg-subtle)]/55 border-t border-[var(--hairline)] divide-y divide-[var(--hairline)]"
                    data-login-device-sublist
                  >
                    <div
                      v-for="sub in group.sessions"
                      :key="sub.id"
                      class="pl-14 pr-3.5 py-2.5 flex items-center justify-between gap-2.5"
                    >
                      <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5">
                          <span
                            v-if="sub.loginTypeLabel"
                            class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--bg-card)] text-[var(--text-secondary)] shrink-0"
                          >
                            {{ sub.loginTypeLabel }}
                          </span>
                          <span class="text-[12px] font-medium text-[var(--text-primary)] truncate tabular-nums">
                            {{ formatDeviceSubtitle(sub, true) }}
                          </span>
                        </div>
                      </div>
                      <button
                        v-if="sub.canKick"
                        type="button"
                        class="h-7 px-2.5 rounded-full bg-[#ff3b30]/10 text-[#ff3b30] text-[11.5px] font-semibold border-0 shrink-0 am-tap cursor-pointer disabled:opacity-45"
                        :disabled="Boolean(kickingKey)"
                        @click="kickDevice(sub)"
                      >
                        {{ kickingKey === sub.id ? '下線中' : '踢下線' }}
                      </button>
                    </div>
                  </div>
                </SmoothCollapse>
              </div>
            </TransitionGroup>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.dev-sheet-backdrop {
  background: rgba(0, 0, 0, 0.46);
  will-change: opacity;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
}

.dev-sheet-panel {
  transform: translate3d(0, 0, 0);
  will-change: transform, opacity;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
}

.dev-sheet-modal-enter-active {
  transition: opacity 280ms ease;
}

.dev-sheet-modal-leave-active {
  transition: opacity 220ms ease;
}

.dev-sheet-modal-enter-from,
.dev-sheet-modal-leave-to {
  opacity: 0;
}

.dev-sheet-modal-enter-active .dev-sheet-panel {
  transition: transform 320ms cubic-bezier(0.32, 0.72, 0, 1);
}

.dev-sheet-modal-leave-active .dev-sheet-panel {
  transition: transform 240ms cubic-bezier(0.32, 0.72, 0, 1);
}

.dev-sheet-modal-enter-from .dev-sheet-panel,
.dev-sheet-modal-leave-to .dev-sheet-panel {
  transform: translate3d(0, 100%, 0);
}

/* Desktop centered modal spring pop override */
@media (min-width: 768px) {
  .dev-sheet-modal-enter-active .dev-sheet-panel {
    transition: transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease;
  }

  .dev-sheet-modal-leave-active .dev-sheet-panel {
    transition: transform 190ms ease, opacity 170ms ease;
  }

  .dev-sheet-modal-enter-from .dev-sheet-panel,
  .dev-sheet-modal-leave-to .dev-sheet-panel {
    transform: translate3d(0, 14px, 0) scale(0.95);
    opacity: 0;
  }
}

.dev-list-leave-active {
  transition: opacity 220ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}
.dev-list-leave-to {
  opacity: 0;
  transform: translate3d(18px, 0, 0);
}
</style>
