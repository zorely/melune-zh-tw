<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconLayoutSidebarLeftCollapse from '@iconify/icons-tabler/layout-sidebar-left-collapse';
import iconLayoutSidebarLeftExpand from '@iconify/icons-tabler/layout-sidebar-left-expand';
import iconPictureInPictureOn from '@iconify/icons-tabler/picture-in-picture-on';
import iconSun from '@iconify/icons-tabler/sun';
import iconMoon from '@iconify/icons-tabler/moon';
import iconMaximize from '@iconify/icons-tabler/maximize';
import iconMinimize from '@iconify/icons-tabler/minimize';
import iconMinus from '@iconify/icons-tabler/minus';
import iconSquare from '@iconify/icons-tabler/square';
import iconCopy from '@iconify/icons-tabler/copy';
import iconX from '@iconify/icons-tabler/x';
import iconCrown from '@iconify/icons-tabler/crown';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconCheck from '@iconify/icons-tabler/check';
import iconUserPlus from '@iconify/icons-tabler/user-plus';
import iconChevronDown from '@iconify/icons-tabler/chevron-down';
import iconChartBar from '@iconify/icons-tabler/chart-bar';
import DesktopSearchPopover from './DesktopSearchPopover.vue';
import { useSettingsStore } from '@/stores/settings';
import { useAccountsStore } from '@/stores/accounts';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import PureToneMark from '@/components/PureToneMark.vue';
import { useDesktopStore } from './desktopState';

const router = useRouter();
const settings = useSettingsStore();
const accounts = useAccountsStore();
const ui = useUiStore();
const desktop = useDesktopStore();
const { t } = useI18n();

const isDark = computed(() => settings.isDark);
const isMac = computed(() => desktop.windowState.platform === 'macos');
const accountPopoverOpen = ref(false);
const accountMenuRef = ref<HTMLElement | null>(null);

const activeAcc = computed(() => accounts.activeAccount);
const activeVipSummary = computed(() => {
  const acc = activeAcc.value;
  if (!acc) return '';
  if (acc.vipTiers?.svip?.active) return `SVIP · ${acc.vipTiers.svip.endTime?.slice(0, 10) || ''}`.trim();
  if (acc.vipTiers?.luxuryVip?.active) return `VIP · ${acc.vipTiers.luxuryVip.endTime?.slice(0, 10) || ''}`.trim();
  if (acc.vipTiers?.conceptVip?.active) return `概念 VIP · ${acc.vipTiers.conceptVip.endTime?.slice(0, 10) || ''}`.trim();
  if (acc.vipTiers?.listenVip?.active) return `暢聽 VIP · ${acc.vipTiers.listenVip.endTime?.slice(0, 10) || ''}`.trim();
  if (acc.vipEndTime) return `VIP · ${acc.vipEndTime.slice(0, 10)}`;
  return `UID ${acc.userid}`;
});

function toggleTheme() {
  settings.appearance = isDark.value ? 'light' : 'dark';
}

function onAvatarClick() {
  if (!accounts.isLoggedIn) {
    ui.loginModalOpen = true;
    return;
  }
  accountPopoverOpen.value = !accountPopoverOpen.value;
}

function openFullAccountCenter() {
  accountPopoverOpen.value = false;
  void router.push('/desktop/replay');
}

function openAddAccountModal() {
  accountPopoverOpen.value = false;
  ui.loginModalOpen = true;
}

async function handleSwitchAccount(userid: string) {
  await accounts.switchAccount(userid);
  accountPopoverOpen.value = false;
}

function onDocumentMouseDown(e: MouseEvent) {
  if (!accountPopoverOpen.value) return;
  const target = e.target as Node | null;
  if (accountMenuRef.value && target && !accountMenuRef.value.contains(target)) {
    accountPopoverOpen.value = false;
  }
}

function onTitlebarDoubleClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (target?.closest('button, input, [data-desktop-search], [data-account-popover]')) return;
  void desktop.runWindowAction('toggleMaximize');
}

onMounted(() => {
  document.addEventListener('mousedown', onDocumentMouseDown);
});

onUnmounted(() => {
  document.removeEventListener('mousedown', onDocumentMouseDown);
});
</script>

<template>
  <header
    class="h-[46px] px-3.5 flex items-center justify-between gap-3 select-none shrink-0 relative z-30 bg-[var(--dt-titlebar-bg)]"
    data-desktop-titlebar
    data-tauri-drag-region
    @dblclick="onTitlebarDoubleClick"
  >
    <!-- Left: Brand + Sidebar Toggle + Quiet History Nav -->
    <div class="flex items-center gap-1.5 shrink-0" :class="isMac ? 'pl-[70px]' : ''">
      <div class="flex items-center gap-2 pr-1">
        <div class="flex items-center gap-2 cursor-pointer group" @click="router.push('/home')">
          <PureToneMark :size="22" class="transition-transform duration-200 group-hover:scale-105" />
          <span class="text-[13.5px] font-bold tracking-tight text-[var(--text-primary)]">{{ t('app.name') }}</span>
        </div>
        <button
          type="button"
          class="px-2 py-0.5 rounded-full border-0 bg-[var(--dt-glass-pill-bg)] hover:bg-[var(--dt-hover-row)] hover:am-accent-text text-[10px] font-semibold text-[var(--text-tertiary)] cursor-pointer transition-colors"
          :title="t('desktop.settings.catAbout')"
          data-titlebar-about-pill
          @click="router.push({ path: '/desktop/settings', query: { cat: 'about' } })"
        >
          v2.8
        </button>
      </div>

      <button
        type="button"
        class="w-7.5 h-7.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
        :title="desktop.sidebarCollapsed ? t('desktop.sidebar.expand') : t('desktop.sidebar.collapse')"
        @click="desktop.toggleSidebar()"
      >
        <Icon
          :icon="desktop.sidebarCollapsed ? iconLayoutSidebarLeftExpand : iconLayoutSidebarLeftCollapse"
          class="w-4 h-4"
        />
      </button>

      <div class="flex items-center gap-0.5">
        <button
          type="button"
          class="w-7.5 h-7.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
          :title="t('desktop.titlebar.back')"
          @click="router.back()"
        >
          <Icon :icon="iconChevronLeft" class="w-4 h-4" />
        </button>
        <button
          type="button"
          class="w-7.5 h-7.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
          :title="t('desktop.titlebar.forward')"
          @click="router.forward()"
        >
          <Icon :icon="iconChevronRight" class="w-4 h-4" />
        </button>
      </div>
    </div>

    <!-- Center: Inline Liquid Glass Search Pill + Lightweight Popover -->
    <div class="flex-1 min-w-0 flex items-center justify-center h-full" data-tauri-drag-region>
      <DesktopSearchPopover />
    </div>

    <!-- Right: Optional Fullscreen + MiniPlayer + Theme + Liquid Glass Account Popover + Window Controls -->
    <div class="flex items-center gap-1.5 shrink-0">
      <button
        v-if="settings.desktopShowTitlebarFullscreen"
        type="button"
        class="w-7.5 h-7.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
        :title="t('desktop.settings.scFullscreen')"
        @click="desktop.runWindowAction('toggleFullscreen')"
      >
        <Icon :icon="desktop.windowState.fullscreen ? iconMinimize : iconMaximize" class="w-4 h-4" />
      </button>

      <button
        type="button"
        class="w-7.5 h-7.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
        :title="t('desktop.titlebar.miniMode')"
        @click="desktop.toggleMiniMode()"
      >
        <Icon :icon="iconPictureInPictureOn" class="w-4 h-4" />
      </button>

      <button
        type="button"
        class="w-7.5 h-7.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
        :title="isDark ? t('desktop.titlebar.switchToLight') : t('desktop.titlebar.switchToDark')"
        @click="toggleTheme"
      >
        <Icon :icon="isDark ? iconSun : iconMoon" class="w-4 h-4" />
      </button>

      <!-- Liquid Glass Account Pill & Quick-Glance Popover -->
      <div ref="accountMenuRef" class="relative" data-account-popover>
        <button
          type="button"
          class="dt-liquid-pill h-7.5 pl-1 pr-2.5 rounded-full flex items-center gap-1.5 cursor-pointer transition-all max-w-[164px]"
          @click="onAvatarClick"
        >
          <img
            v-if="activeAcc?.avatar"
            :src="activeAcc.avatar"
            alt=""
            class="w-5.5 h-5.5 rounded-full object-cover shrink-0 ring-1 ring-white/30"
          />
          <span
            v-else
            class="w-5.5 h-5.5 rounded-full bg-[var(--accent)]/16 am-accent-text text-[10px] font-bold flex items-center justify-center shrink-0"
          >
            {{ activeAcc?.nickname?.slice(0, 1) || t('desktop.titlebar.login').slice(0, 1) }}
          </span>
          <span class="text-[11.5px] font-semibold text-[var(--text-primary)] truncate">
            {{ activeAcc?.nickname || t('desktop.titlebar.login') }}
          </span>
          <Icon
            v-if="accounts.isLoggedIn"
            :icon="iconChevronDown"
            class="w-3 h-3 text-[var(--text-tertiary)] shrink-0 transition-transform"
            :class="accountPopoverOpen ? 'rotate-180' : ''"
          />
        </button>

        <Transition name="dt-popover">
          <div
            v-if="accountPopoverOpen && activeAcc"
            class="dt-popover dt-popover-origin-tr absolute right-0 top-[38px] w-[300px] rounded-[20px] p-3.5 z-[95] space-y-3"
          >
            <div class="flex items-center gap-3">
              <img
                v-if="activeAcc.avatar"
                :src="activeAcc.avatar"
                alt=""
                class="w-12 h-12 rounded-full object-cover shrink-0 ring-2 ring-white/40 shadow-sm"
              />
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5">
                  <span class="text-[14.5px] font-bold text-[var(--text-primary)] truncate">
                    {{ activeAcc.nickname || activeAcc.userid }}
                  </span>
                  <span
                    v-if="activeAcc.pGrade"
                    class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-[var(--accent)]/14 am-accent-text shrink-0"
                  >
                    Lv.{{ activeAcc.pGrade }}
                  </span>
                </div>
                <div class="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] truncate">
                  <Icon v-if="activeAcc.isVip" :icon="iconCrown" class="w-3.5 h-3.5 text-[#f59e0b] shrink-0" />
                  <span class="truncate">{{ activeVipSummary }}</span>
                </div>
              </div>
              <button
                type="button"
                class="w-7.5 h-7.5 rounded-full border-0 bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer shrink-0"
                :title="t('desktop.account.refreshProfile')"
                @click="accounts.refreshAccountProfile()"
              >
                <Icon :icon="iconRefresh" class="w-3.5 h-3.5" :class="{ 'animate-spin': accounts.refreshing }" />
              </button>
            </div>

            <!-- Compact Stats Strip -->
            <div class="grid grid-cols-3 gap-1.5 text-center">
              <div class="px-2 py-1.5 rounded-[12px] bg-[var(--bg-subtle)]/70">
                <div class="text-[12.5px] font-bold text-[var(--text-primary)] tabular-nums">
                  {{ activeAcc.follows ?? '--' }}
                </div>
                <div class="text-[10px] text-[var(--text-tertiary)]">{{ t('profile.follows') }}</div>
              </div>
              <div class="px-2 py-1.5 rounded-[12px] bg-[var(--bg-subtle)]/70">
                <div class="text-[12.5px] font-bold text-[var(--text-primary)] tabular-nums">
                  {{ activeAcc.fans ?? '--' }}
                </div>
                <div class="text-[10px] text-[var(--text-tertiary)]">{{ t('profile.fans') }}</div>
              </div>
              <div class="px-2 py-1.5 rounded-[12px] bg-[var(--bg-subtle)]/70">
                <div class="text-[12.5px] font-bold text-[var(--text-primary)] tabular-nums">
                  {{ activeAcc.friends ?? '--' }}
                </div>
                <div class="text-[10px] text-[var(--text-tertiary)]">{{ t('profile.friends') }}</div>
              </div>
            </div>

            <!-- Multi-Account Quick Switch -->
            <div v-if="accounts.accounts.length > 1" class="pt-2 border-t border-[var(--hairline)] space-y-1">
              <div class="px-1 text-[10.5px] font-semibold text-[var(--text-tertiary)]">
                {{ t('desktop.account.quickSwitch') }}
              </div>
              <button
                v-for="acc in accounts.accounts"
                :key="acc.userid"
                type="button"
                class="w-full px-2 py-1.5 rounded-[11px] border-0 flex items-center gap-2 text-left cursor-pointer transition-colors"
                :class="
                  acc.userid === accounts.activeUserId
                    ? 'bg-[var(--dt-selected-row)] am-accent-text font-semibold'
                    : 'bg-transparent text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]'
                "
                @click="handleSwitchAccount(acc.userid)"
              >
                <img
                  v-if="acc.avatar"
                  :src="acc.avatar"
                  alt=""
                  class="w-6 h-6 rounded-full object-cover shrink-0"
                />
                <span class="text-[12px] truncate flex-1">{{ acc.nickname || acc.userid }}</span>
                <Icon v-if="acc.userid === accounts.activeUserId" :icon="iconCheck" class="w-3.5 h-3.5 shrink-0" />
              </button>
            </div>

            <div class="pt-2 border-t border-[var(--hairline)] flex flex-col gap-1.5">
              <button
                type="button"
                class="w-full h-8.5 px-3 rounded-[12px] border-0 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-92 text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                @click="openFullAccountCenter"
              >
                <Icon :icon="iconChartBar" class="w-4 h-4" />
                <span>{{ t('desktop.account.viewFullProfile') }}</span>
              </button>
              <button
                type="button"
                class="w-full h-8 px-3 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-subtle)]/65 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                @click="openAddAccountModal"
              >
                <Icon :icon="iconUserPlus" class="w-3.5 h-3.5" />
                <span>{{ t('desktop.account.addAccount') }}</span>
              </button>
            </div>
          </div>
        </Transition>
      </div>

      <!-- Windows / Linux frameless window controls -->
      <div v-if="!isMac" class="flex items-center gap-0.5 pl-1.5 ml-0.5 border-l border-[var(--hairline)]">
        <button
          type="button"
          class="w-7.5 h-7.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
          :aria-label="t('desktop.titlebar.minimize')"
          @click="desktop.runWindowAction('minimize')"
        >
          <Icon :icon="iconMinus" class="w-4 h-4" />
        </button>
        <button
          type="button"
          class="w-7.5 h-7.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
          :aria-label="t('desktop.titlebar.maximize')"
          @click="desktop.runWindowAction('toggleMaximize')"
        >
          <Icon :icon="desktop.windowState.maximized ? iconCopy : iconSquare" class="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          class="w-7.5 h-7.5 rounded-lg border-0 bg-transparent hover:bg-[#e5484d] text-[var(--text-secondary)] hover:text-white flex items-center justify-center cursor-pointer transition-colors"
          :aria-label="t('desktop.titlebar.close')"
          @click="desktop.runWindowAction('close')"
        >
          <Icon :icon="iconX" class="w-4 h-4" />
        </button>
      </div>
    </div>
  </header>
</template>
