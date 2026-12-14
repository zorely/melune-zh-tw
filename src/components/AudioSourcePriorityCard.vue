<script setup lang="ts">
import { computed, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconArrowUp from '@iconify/icons-tabler/arrow-up';
import iconArrowDown from '@iconify/icons-tabler/arrow-down';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconStack2 from '@iconify/icons-tabler/stack-2';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconChevronDown from '@iconify/icons-tabler/chevron-down';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore } from '@/stores/settings';
import { echoSystem } from '@/native/echoSystem';
import SmoothCollapse from './SmoothCollapse.vue';

const props = withDefaults(
  defineProps<{
    variant?: 'mobile' | 'desktop';
  }>(),
  { variant: 'mobile' },
);

const emit = defineEmits<{
  (e: 'open-plugins'): void;
}>();

const plugins = usePluginsStore();
const settings = useSettingsStore();

const expanded = ref(false);

const activePluginIds = computed(() => plugins.audioSourcePlugins.map((p) => p.pluginId));

const orderedSources = computed(() => {
  const labelMap = new Map<string, string>();
  labelMap.set('kugou', '酷狗曲庫');
  for (const p of plugins.audioSourcePlugins) {
    labelMap.set(p.pluginId, p.label);
  }
  return settings.getEffectiveAudioSourceOrder(activePluginIds.value).map((id) => ({
    id,
    label: labelMap.get(id) || id,
    isPrimaryBuiltin: id === 'kugou',
  }));
});

const hasExternalSources = computed(() => plugins.audioSourcePlugins.length > 0);
const isCustomOrder = computed(() => {
  const list = orderedSources.value;
  return list.length > 1 && (list[0]?.id !== 'kugou' || settings.audioSourcePriority.length > 1);
});

const summaryBadgeText = computed(() => {
  const first = orderedSources.value[0]?.label || '酷狗曲庫';
  const shortFirst = first
    .replace(/曲庫|擴充套件源|音樂源|音樂/g, '')
    .trim() || first.slice(0, 2);
  return `${shortFirst}優先 · ${orderedSources.value.length} 源`;
});

function toggleExpanded() {
  echoSystem.haptic('selection');
  expanded.value = !expanded.value;
}

function move(id: string, delta: -1 | 1) {
  echoSystem.haptic('selection');
  settings.moveAudioSourcePriority(id, delta, activePluginIds.value);
}

function reset() {
  echoSystem.haptic('light');
  settings.resetAudioSourcePriority();
}
</script>

<template>
  <!-- Compact empty prompt when no external audio-source plugin is active -->
  <button
    v-if="!hasExternalSources"
    type="button"
    class="w-full text-left flex items-center justify-between gap-3 bg-transparent border-0 cursor-pointer am-tap"
    :class="props.variant === 'desktop' ? 'dt-settings-row' : 'px-4 py-3'"
    data-audio-source-priority-empty
    @click="emit('open-plugins')"
  >
    <div class="flex items-center gap-2.5 min-w-0">
      <span
        v-if="props.variant === 'mobile'"
        class="as-badge-indigo shrink-0"
      >
        <Icon :icon="iconStack2" class="w-4 h-4" />
      </span>
      <div class="min-w-0">
        <div
          class="font-medium text-[var(--text-primary)] leading-snug"
          :class="props.variant === 'desktop' ? 'text-[13.5px]' : 'text-[14px]'"
        >
          多音源優先順序
        </div>
        <div
          class="text-[var(--text-secondary)] leading-snug truncate mt-0.5"
          :class="props.variant === 'desktop' ? 'text-[11.5px]' : 'text-[11px]'"
        >
          當前僅酷狗曲庫 · 安裝網易雲 / QQ / 汽水或解灰後可自由排序
        </div>
      </div>
    </div>
    <span class="text-[12px] font-semibold am-accent-text shrink-0 inline-flex items-center gap-0.5">
      <span>擴充套件中心</span>
      <Icon :icon="iconChevronRight" class="w-3.5 h-3.5" />
    </span>
  </button>

  <!-- Collapsible Apple Disclosure Row for Active Multi-Source Priority -->
  <div v-else data-audio-source-priority-card>
    <button
      type="button"
      class="w-full text-left flex items-center justify-between gap-2.5 bg-transparent border-0 cursor-pointer"
      :class="props.variant === 'desktop' ? 'dt-settings-row am-tap' : 'px-4 py-3 am-row-press'"
      :aria-expanded="expanded"
      data-audio-source-priority-toggle
      @click="toggleExpanded"
    >
      <div class="flex items-center gap-2.5 min-w-0">
        <span v-if="props.variant === 'mobile'" class="as-badge-indigo shrink-0">
          <Icon :icon="iconStack2" class="w-4 h-4" />
        </span>
        <div class="min-w-0">
          <div
            class="font-medium text-[var(--text-primary)] leading-snug truncate"
            :class="props.variant === 'desktop' ? 'text-[13.5px]' : 'text-[14px]'"
          >
            多音源優先順序
          </div>
          <div
            class="text-[var(--text-secondary)] leading-snug truncate mt-0.5"
            :class="props.variant === 'desktop' ? 'text-[11.5px]' : 'text-[11px]'"
          >
            點擊展開調整預設播放與自動補位順位
          </div>
        </div>
      </div>

      <div class="flex items-center gap-1.5 shrink-0">
        <span
          class="px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-secondary)] tabular-nums"
          data-audio-source-priority-summary
        >
          {{ summaryBadgeText }}
        </span>
        <Icon
          :icon="iconChevronDown"
          class="w-3.5 h-3.5 opacity-70 transition-transform duration-200"
          :class="{ 'rotate-180': expanded }"
        />
      </div>
    </button>

    <SmoothCollapse :open="expanded">
      <div
        :class="props.variant === 'desktop' ? 'px-4 pb-3.5 pt-0.5 space-y-2' : 'px-4 pb-3.5 pt-0.5 space-y-2'"
        data-audio-source-priority-body
      >
        <div class="flex items-center justify-between gap-2 px-0.5">
          <span class="text-[11px] text-[var(--text-secondary)] leading-snug">
            在指定平台搜尋或播放清單點播時優先走來源平台，其餘按下方順位自動匹配
          </span>
          <button
            v-if="isCustomOrder"
            type="button"
            class="h-6.5 px-2.5 rounded-full bg-[var(--bg-subtle)] text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-0 inline-flex items-center gap-1 shrink-0 cursor-pointer am-tap"
            data-audio-source-priority-reset
            @click="reset"
          >
            <Icon :icon="iconRefresh" class="w-3 h-3" />
            <span>恢復預設</span>
          </button>
        </div>

        <div class="rounded-[14px] bg-[var(--bg-subtle)]/65 divide-y divide-[var(--hairline)] overflow-hidden">
          <div
            v-for="(src, idx) in orderedSources"
            :key="src.id"
            class="px-3 py-2 flex items-center justify-between gap-2.5"
            :data-audio-source-row="src.id"
          >
            <div class="flex items-center gap-2.5 min-w-0">
              <span
                class="w-5.5 h-5.5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 tabular-nums"
                :class="
                  idx === 0
                    ? 'am-accent-bg text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-card)] text-[var(--text-secondary)]'
                "
              >
                {{ idx + 1 }}
              </span>
              <span class="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                {{ src.label }}
              </span>
              <span
                v-if="idx === 0"
                class="px-1.5 py-0.5 rounded-md bg-[var(--accent)]/14 am-accent-text text-[10px] font-bold shrink-0"
              >
                首選
              </span>
            </div>

            <div class="flex items-center gap-1 shrink-0">
              <button
                type="button"
                class="w-7 h-7 rounded-lg bg-[var(--bg-card)] text-[var(--text-primary)] border-0 flex items-center justify-center cursor-pointer am-tap disabled:opacity-30 disabled:cursor-default"
                :disabled="idx === 0"
                :aria-label="`上移 ${src.label}`"
                :data-audio-source-up="src.id"
                @click="move(src.id, -1)"
              >
                <Icon :icon="iconArrowUp" class="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                class="w-7 h-7 rounded-lg bg-[var(--bg-card)] text-[var(--text-primary)] border-0 flex items-center justify-center cursor-pointer am-tap disabled:opacity-30 disabled:cursor-default"
                :disabled="idx === orderedSources.length - 1"
                :aria-label="`下移 ${src.label}`"
                :data-audio-source-down="src.id"
                @click="move(src.id, 1)"
              >
                <Icon :icon="iconArrowDown" class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </SmoothCollapse>
  </div>
</template>

<style scoped>
.as-badge-indigo {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(88, 86, 214, 0.14);
  color: #5856d6;
}

.dark .as-badge-indigo {
  background: rgba(125, 122, 255, 0.2);
  color: #9e9bff;
}
</style>
