<script setup lang="ts">
import { useI18n } from '@/i18n';
import { usePlayerStore } from '@/stores/player';
import type { QueueEndBehavior, QueueInsertPosition } from '@/services/playback/queueRules';

/**
 * 插播佇列規則面板（v1.0.1）：插入位置／播完行為／清空舊插播／忽略隨機。
 * 佇列介面（手機待播清單、桌面佇列）共用；加入佇列不改原播放清單。
 */
const { t } = useI18n();
const player = usePlayerStore();

const insertOptions: Array<{ value: QueueInsertPosition; labelKey: 'np.rule.insertNext' | 'np.rule.insertAfterQueue' }> = [
  { value: 'next', labelKey: 'np.rule.insertNext' },
  { value: 'after-queue', labelKey: 'np.rule.insertAfterQueue' },
];
const endOptions: Array<{
  value: QueueEndBehavior;
  labelKey: 'np.rule.endResume' | 'np.rule.endStop' | 'np.rule.endRepeat';
}> = [
  { value: 'resume', labelKey: 'np.rule.endResume' },
  { value: 'stop', labelKey: 'np.rule.endStop' },
  { value: 'repeat-queue', labelKey: 'np.rule.endRepeat' },
];
</script>

<template>
  <div class="queue-rules-panel" data-queue-rules-panel>
    <p class="queue-rules-hint">{{ t('np.queueRulesHint') }}</p>

    <div class="queue-rules-row">
      <span class="queue-rules-label">{{ t('np.rule.insertPosition') }}</span>
      <div class="queue-rules-seg" role="group" :aria-label="t('np.rule.insertPosition')">
        <button
          v-for="opt in insertOptions"
          :key="opt.value"
          type="button"
          class="queue-rules-seg-btn am-tap"
          :class="{ 'is-active': player.queueRules.insertPosition === opt.value }"
          :aria-pressed="player.queueRules.insertPosition === opt.value"
          @click="player.setQueueRules({ insertPosition: opt.value })"
        >
          {{ t(opt.labelKey) }}
        </button>
      </div>
    </div>

    <div class="queue-rules-row">
      <span class="queue-rules-label">{{ t('np.rule.endBehavior') }}</span>
      <div class="queue-rules-seg" role="group" :aria-label="t('np.rule.endBehavior')">
        <button
          v-for="opt in endOptions"
          :key="opt.value"
          type="button"
          class="queue-rules-seg-btn am-tap"
          :class="{ 'is-active': player.queueRules.endBehavior === opt.value }"
          :aria-pressed="player.queueRules.endBehavior === opt.value"
          @click="player.setQueueRules({ endBehavior: opt.value })"
        >
          {{ t(opt.labelKey) }}
        </button>
      </div>
    </div>

    <div class="queue-rules-row">
      <button
        type="button"
        class="queue-rules-toggle am-tap"
        :aria-pressed="player.queueRules.clearPendingOnAdd"
        @click="player.setQueueRules({ clearPendingOnAdd: !player.queueRules.clearPendingOnAdd })"
      >
        <span>{{ t('np.rule.clearOnAdd') }}</span>
        <span class="queue-rules-state">{{ player.queueRules.clearPendingOnAdd ? '●' : '○' }}</span>
      </button>
      <button
        type="button"
        class="queue-rules-toggle am-tap"
        :aria-pressed="player.queueRules.ignoreShuffle"
        @click="player.setQueueRules({ ignoreShuffle: !player.queueRules.ignoreShuffle })"
      >
        <span>{{ t('np.rule.ignoreShuffle') }}</span>
        <span class="queue-rules-state">{{ player.queueRules.ignoreShuffle ? '●' : '○' }}</span>
      </button>
    </div>

    <div v-if="player.pendingInsertCount > 0" class="queue-rules-row">
      <span class="queue-rules-label">
        {{ t('np.pendingInserts', { count: player.pendingInsertCount }) }}
      </span>
      <button type="button" class="queue-rules-clear am-tap" @click="player.clearPendingInserts()">
        {{ t('np.clearPendingInserts') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.queue-rules-panel {
  border-radius: 14px;
  background: rgba(127, 127, 127, 0.14);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: inherit;
}
.queue-rules-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  opacity: 0.62;
}
.queue-rules-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.queue-rules-label {
  font-size: 12px;
  font-weight: 600;
  opacity: 0.85;
}
.queue-rules-seg {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.queue-rules-seg-btn,
.queue-rules-toggle,
.queue-rules-clear {
  border: 0;
  border-radius: 999px;
  background: rgba(127, 127, 127, 0.18);
  color: inherit;
  font-size: 11.5px;
  font-weight: 600;
  padding: 5px 10px;
  cursor: pointer;
}
.queue-rules-seg-btn.is-active {
  background: rgba(127, 127, 127, 0.45);
}
.queue-rules-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.queue-rules-state {
  font-size: 10px;
  opacity: 0.8;
}
.queue-rules-clear {
  color: #ff6b61;
}
</style>
