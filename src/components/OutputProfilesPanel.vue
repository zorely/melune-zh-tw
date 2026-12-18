<script setup lang="ts">
/**
 * v1.0.1 per-output 設定檔面板：檢視／編輯（改名、以目前設定覆寫）／
 * 套用／刪除每個輸出裝置的音效設定檔，含繁體說明與空狀態。
 */
import { computed, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconHeadphones from '@iconify/icons-tabler/headphones';
import { useSettingsStore, type OutputProfile } from '@/stores/settings';
import { useI18n } from '@/i18n';
import type { OutputDeviceKind } from '@/services/output/outputProfiles';

const settings = useSettingsStore();
const { t } = useI18n();

const renameDrafts = ref<Record<string, string>>({});

const kindLabel = (kind: OutputDeviceKind): string => {
  switch (kind) {
    case 'speaker':
      return t('settings.outputProfileKindSpeaker');
    case 'wired':
      return t('settings.outputProfileKindWired');
    case 'bluetooth':
      return t('settings.outputProfileKindBluetooth');
    case 'usb':
      return t('settings.outputProfileKindUsb');
    case 'hdmi':
      return t('settings.outputProfileKindHdmi');
    default:
      return t('settings.outputProfileKindUnknown');
  }
};

const currentDeviceLabel = computed(() => {
  const device = settings.currentOutputDevice;
  if (!settings.currentOutputDeviceKnown || device.kind === 'unknown') {
    return device.name || t('settings.outputProfileUnknownDevice');
  }
  return device.name ? `${kindLabel(device.kind)} · ${device.name}` : kindLabel(device.kind);
});

const profileTitle = (profile: OutputProfile): string =>
  profile.displayName ||
  profile.deviceName ||
  kindLabel(profile.kind);

const profileSummary = (profile: OutputProfile): string =>
  t('settings.outputProfileSummary', {
    eq: profile.settings.eqMode === 'parametric' ? 'PEQ' : profile.settings.eqPreset,
    gain: profile.settings.outputGainDb,
    mode: profile.settings.outputMode,
  });

const isCurrent = (profile: OutputProfile): boolean =>
  settings.currentOutputDeviceKnown && profile.key === settings.currentOutputDevice.key;

function onEnabledToggle(event: Event) {
  settings.setOutputProfilesEnabled((event.target as HTMLInputElement).checked);
}

function commitRename(profile: OutputProfile) {
  const draft = renameDrafts.value[profile.key];
  if (draft === undefined) return;
  settings.renameOutputProfileByKey(profile.key, draft);
  const next = { ...renameDrafts.value };
  delete next[profile.key];
  renameDrafts.value = next;
}
</script>

<template>
  <div class="px-4 py-3 space-y-3" data-output-profiles-panel>
    <div class="flex items-center gap-1.5 text-[14px] font-medium text-[var(--text-primary)]">
      <Icon :icon="iconHeadphones" class="w-4 h-4 am-accent-text shrink-0" />
      <span class="truncate">{{ t('settings.outputProfileTitle') }}</span>
    </div>
    <p class="text-[11px] text-[var(--text-secondary)] leading-snug">
      {{ t('settings.outputProfileSub') }}
    </p>

    <label class="flex items-center justify-between gap-3 cursor-pointer">
      <span class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
        {{ t('settings.outputProfileEnabled') }}
      </span>
      <input
        :checked="settings.outputProfilesEnabled"
        type="checkbox"
        class="ios-switch shrink-0"
        data-output-profiles-enabled
        @change="onEnabledToggle"
      />
    </label>

    <div class="flex items-center justify-between gap-3">
      <div class="min-w-0 text-[12px] text-[var(--text-secondary)] leading-snug">
        {{ t('settings.outputProfileCurrent') }}：
        <span class="font-medium text-[var(--text-primary)]">{{ currentDeviceLabel }}</span>
      </div>
      <button
        type="button"
        class="shrink-0 text-[12px] font-medium am-accent-text"
        data-output-profiles-refresh
        @click="settings.refreshCurrentOutputDevice()"
      >
        {{ t('settings.outputProfileRefresh') }}
      </button>
    </div>

    <div
      v-if="settings.outputProfiles.length === 0"
      class="rounded-[16px] bg-[var(--bg-subtle)] px-4 py-4 text-center space-y-1"
      data-output-profiles-empty
    >
      <div class="text-[13px] font-medium text-[var(--text-primary)]">
        {{ t('settings.outputProfileEmptyTitle') }}
      </div>
      <p class="text-[11px] text-[var(--text-secondary)] leading-relaxed">
        {{ t('settings.outputProfileEmptySub') }}
      </p>
    </div>

    <ul v-else class="space-y-2">
      <li
        v-for="profile in settings.outputProfiles"
        :key="profile.key"
        class="rounded-[16px] bg-[var(--bg-subtle)] px-3.5 py-3 space-y-2"
        data-output-profile-item
      >
        <div class="flex items-center gap-2 min-w-0">
          <span class="text-[13px] font-semibold text-[var(--text-primary)] truncate">
            {{ profileTitle(profile) }}
          </span>
          <span class="shrink-0 text-[10px] text-[var(--text-secondary)]">
            {{ kindLabel(profile.kind) }}
          </span>
          <span
            v-if="isCurrent(profile)"
            class="shrink-0 rounded-full bg-[var(--accent)]/15 px-2 py-0.5 text-[10px] font-semibold am-accent-text"
          >
            {{ t('settings.outputProfileCurrentBadge') }}
          </span>
        </div>
        <p class="text-[11px] text-[var(--text-secondary)] leading-snug">
          {{ profileSummary(profile) }}
        </p>
        <input
          :value="renameDrafts[profile.key] ?? profile.displayName"
          type="text"
          maxlength="60"
          class="w-full rounded-[10px] bg-[var(--bg-card)] px-3 py-2 text-[12px] text-[var(--text-primary)] outline-none"
          :placeholder="t('settings.outputProfileRenamePlaceholder')"
          data-output-profile-rename
          @input="renameDrafts[profile.key] = ($event.target as HTMLInputElement).value"
          @change="commitRename(profile)"
          @blur="commitRename(profile)"
        />
        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="rounded-full bg-[var(--bg-card)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)]"
            data-output-profile-apply
            @click="settings.applyOutputProfileToCurrentDevice(profile.key)"
          >
            {{ t('settings.outputProfileApply') }}
          </button>
          <button
            type="button"
            class="rounded-full bg-[var(--bg-card)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)]"
            data-output-profile-overwrite
            @click="settings.overwriteOutputProfileWithCurrent(profile.key)"
          >
            {{ t('settings.outputProfileOverwrite') }}
          </button>
          <button
            type="button"
            class="rounded-full bg-[var(--bg-card)] px-3 py-1.5 text-[12px] font-medium text-red-500"
            data-output-profile-delete
            @click="settings.deleteOutputProfile(profile.key)"
          >
            {{ t('settings.outputProfileDelete') }}
          </button>
        </div>
      </li>
    </ul>
  </div>
</template>
