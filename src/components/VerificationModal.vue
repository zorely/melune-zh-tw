<script setup lang="ts">
import { useAccountsStore } from '@/stores/accounts';
import { Icon } from '@iconify/vue';
import iconShieldCheck from '@iconify/icons-tabler/shield-check';

const accounts = useAccountsStore();
</script>

<template>
  <Transition name="lg-dialog" appear>
    <div
      v-if="accounts.pendingChallenge"
      class="fixed inset-0 z-[95] flex items-center justify-center px-6 lg-scrim"
    >
      <div class="w-full max-w-sm rounded-[24px] lg-sheet-panel lg-dialog-card p-5 shadow-2xl">
        <div class="w-12 h-12 rounded-full bg-[var(--bg-subtle)] flex items-center justify-center am-accent-text mx-auto mb-3">
          <Icon :icon="iconShieldCheck" class="w-6 h-6" />
        </div>
        <h3 class="text-[18px] font-bold text-center text-[var(--text-primary)]">酷狗安全驗證</h3>
        <p class="text-[13px] text-[var(--text-secondary)] text-center mt-1.5 leading-relaxed break-all">
          酷狗風控返回驗證事件（{{ accounts.pendingChallenge.eventId }}）。請在酷狗概念版完成一次安全校驗後點擊「已驗證並重試」。
        </p>

        <div class="grid grid-cols-2 gap-2.5 mt-5">
          <button
            type="button"
            class="h-11 rounded-[12px] bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[15px] font-semibold border-0 am-tap"
            @click="accounts.resolveVerification(false)"
          >
            取消
          </button>
          <button
            type="button"
            class="h-11 rounded-[12px] am-accent-bg text-[var(--accent-fg)] text-[15px] font-semibold border-0 am-tap"
            @click="accounts.resolveVerification(true)"
          >
            重試請求
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>
