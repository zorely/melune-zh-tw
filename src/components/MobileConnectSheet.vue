<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconX from '@iconify/icons-tabler/x';
import { useDraggableSheet } from '@/composables/useDraggableSheet';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import { pluginVisualSurfaceStyle, resolvePluginVisual } from '@/services/plugins/pluginUiMeta';
import { useUiStore } from '@/stores/ui';
import MobileConnectPanel from './MobileConnectPanel.vue';

const connect = useConnectStore();
const ui = useUiStore();
const connectVisual = computed(() =>
  resolvePluginVisual({
    id: 'melune.connect',
    name: '迷音接力',
    icon: 'devices',
    category: 'utility',
  } as any),
);

const bodyScrollRef = ref<HTMLElement | null>(null);

const dragSheet = useDraggableSheet({
  scrollElRef: bodyScrollRef,
  onDismiss: () => {
    ui.connectSheetOpen = false;
  },
});

watch(
  () => ui.connectSheetOpen,
  (open) => {
    if (open) {
      dragSheet.reset();
    }
  },
);
</script>

<template>
  <Transition name="lg-modal" appear>
    <div
      v-if="ui.connectSheetOpen"
      class="lg-scrim fixed inset-0 z-[108] flex flex-col justify-end"
      data-mobile-connect-sheet
      @click="ui.connectSheetOpen = false"
    >
      <div class="lg-sheet-slide items-center" @click.stop>
        <div
          :ref="dragSheet.setSheetEl"
          class="lg-sheet-panel lg-sheet-wide w-full h-[80vh] max-h-[80vh] rounded-t-[28px] shadow-2xl overflow-hidden flex flex-col"
          :style="dragSheet.sheetStyle.value"
        >
          <!-- Drag Handle + Unified Plugin-Parity Header -->
          <div
            class="shrink-0 am-hairline-b"
            @touchstart.passive="dragSheet.onHandleTouchStart"
            @touchmove="dragSheet.onHandleTouchMove"
            @touchend.passive="dragSheet.onHandleTouchEnd"
            @touchcancel.passive="dragSheet.onHandleTouchEnd"
          >
            <div class="pt-3 pb-1.5 flex justify-center">
              <div class="w-10 h-1 rounded-full bg-[var(--text-tertiary)] opacity-40" />
            </div>

            <div class="px-4 pt-1 pb-3 flex items-center gap-2.5">
              <div
                class="w-10 h-10 rounded-[14px] flex items-center justify-center shrink-0 shadow-xs"
                :style="pluginVisualSurfaceStyle(connectVisual)"
              >
                <Icon :icon="connectVisual.icon" class="w-5 h-5" />
              </div>
              <div class="min-w-0 flex-1">
                <h2 class="text-[17px] font-bold text-[var(--text-primary)] leading-tight truncate m-0">
                  迷音接力
                </h2>
                <div class="text-[12px] text-[var(--text-secondary)] mt-0.5 truncate flex items-center gap-1.5">
                  <template v-if="connect.activeRemoteHost && connect.connectionState === 'connected'">
                    <span class="w-1.5 h-1.5 rounded-full bg-[#34c759] shrink-0" />
                    <span class="truncate">已连 {{ connect.activeRemoteHost.deviceName }}</span>
                  </template>
                  <template v-else-if="connect.activeRemoteHost && (connect.connectionState === 'connecting' || connect.connectionState === 'reconnecting')">
                    <span class="w-1.5 h-1.5 rounded-full bg-[#38bdf8] animate-pulse shrink-0" />
                    <span class="truncate">正在连接 {{ connect.activeRemoteHost.deviceName }}…</span>
                  </template>
                  <template v-else-if="connect.activeRemoteHost">
                    <span class="w-1.5 h-1.5 rounded-full bg-[#ff9500] shrink-0" />
                    <span class="truncate">
                      {{
                        connect.connectionState === 'auth_expired'
                          ? '配对令牌已失效 · 需重新扫码'
                          : connect.connectionState === 'pc_disabled'
                            ? '电脑端未开启迷音接力'
                            : `${connect.activeRemoteHost.deviceName} · 已断开`
                      }}
                    </span>
                  </template>
                  <template v-else>
                    <span class="truncate">同 Wi-Fi 零后端直连 · 家庭无损 NAS</span>
                  </template>
                </div>
              </div>
              <button
                type="button"
                class="w-9 h-9 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)] flex items-center justify-center shrink-0 am-tap"
                aria-label="关闭"
                @click="ui.connectSheetOpen = false"
              >
                <Icon :icon="iconX" class="w-4.5 h-4.5" />
              </button>
            </div>
          </div>

          <!-- Persistent Parallax Pane Host with Interactive Swipe-Down Dismiss -->
          <div
            class="flex-1 min-h-0 flex flex-col overflow-hidden"
            @touchstart.passive="dragSheet.onBodyTouchStart"
            @touchmove="dragSheet.onBodyTouchMove"
            @touchend.passive="dragSheet.onBodyTouchEnd"
            @touchcancel.passive="dragSheet.onBodyTouchEnd"
          >
            <MobileConnectPanel
              :active="ui.connectSheetOpen"
              @active-scroll-el="(el) => { bodyScrollRef = el; }"
              @close="ui.connectSheetOpen = false"
            />
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
