<script setup lang="ts">
/**
 * v2.7 階段一設定面板：USB 進階 / DSP / ReplayGain / 曲庫 / Last.fm /
 * TTS / 自訂電台 / WebDAV / UPnP / 設定匯出入 / MQA / 網路播放。
 * 網路功能只在使用者點選時連線；本地播放零聯網守衛不動。
 */
import { computed, onMounted, ref } from 'vue';
import { echoPlayer, type UpnpServerInfo } from '@/native/echoPlayer';
import { useSettingsStore } from '@/stores/settings';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import type { Song } from '@/types/music';
import {
  USB_BUFFER_MS_OPTIONS,
  USB_SAMPLE_RATE_LIMIT_OPTIONS,
  USB_VOLUME_CURVE_OPTIONS,
  USB_VOLUME_STEP_OPTIONS,
  USB_WARMUP_MS_OPTIONS,
  buildSettingsExport,
  detectMqaFromEncoder,
  isAudioFileName,
  lastFmReady,
  parseRadioStationsXml,
  parseSettingsExport,
  radioStationsToXml,
  type MetadataEncoding,
  type RadioStation,
  type UpnpEntry,
  type V27Settings,
  type WebDavEntry,
} from '@/services/v27/v27Core';
import {
  lastFmGetMobileSession,
  upnpBrowse,
  upnpSearch,
  webDavBrowse,
  webDavStreamHeaders,
} from '@/services/v27/v27Clients';
import { loadWebDavConfig } from '@/services/sync/webdavSyncService';
import SegmentedControl, { type SegmentedOption } from './SegmentedControl.vue';

const settings = useSettingsStore();
const player = usePlayerStore();
const ui = useUiStore();
const { t } = useI18n();
const v27 = computed(() => settings.v27);

function patch(partial: Partial<V27Settings>) {
  settings.patchV27(partial);
}

// ---- USB ----
const bitPerfectOptions = computed<SegmentedOption<string>[]>(() => [
  { id: 'off', label: t('v27.bitPerfectOff') },
  { id: 'on', label: t('v27.bitPerfectOn') },
  { id: 'whenPossible', label: t('v27.bitPerfectWhenPossible') },
]);
const bitPerfectModel = computed({
  get: () => v27.value.usb.bitPerfectMode,
  set: (mode: string) =>
    patch({ usb: { ...v27.value.usb, bitPerfectMode: mode as V27Settings['usb']['bitPerfectMode'] } }),
});
const eqActive = computed(
  () =>
    settings.eqPreset !== 'flat' ||
    settings.eqBands.some((g) => Math.abs(g) > 0.05) ||
    (settings.parametricEqPreset?.bands?.some((b) => b.enabled && Math.abs(b.gainDb) > 0.05) ?? false),
);
const showBitPerfectConflict = computed(
  () => v27.value.usb.bitPerfectMode !== 'off' && (eqActive.value || settings.usbVolumeMode === 'digital'),
);
const recordGranted = ref<boolean | null>(null);
async function refreshRecordPermission() {
  recordGranted.value = await echoPlayer.checkRecordAudioPermission();
}
async function requestRecordPermission() {
  recordGranted.value = await echoPlayer.requestRecordAudioPermission();
  ui.showToast(
    recordGranted.value ? t('v27.recordPermissionGranted') : t('v27.recordPermissionDenied'),
  );
}

// ---- Last.fm ----
const lastFmPassword = ref('');
const lastFmBusy = ref(false);
async function connectLastFm() {
  const lf = v27.value.lastFm;
  if (!lf.apiKey || !lf.apiSecret || !lf.username || !lastFmPassword.value) {
    ui.showToast(t('v27.lastFmNotReady'));
    return;
  }
  lastFmBusy.value = true;
  try {
    const sessionKey = await lastFmGetMobileSession({
      apiKey: lf.apiKey,
      apiSecret: lf.apiSecret,
      username: lf.username,
      password: lastFmPassword.value,
    });
    lastFmPassword.value = '';
    patch({ lastFm: { ...lf, sessionKey, enabled: true } });
    ui.showToast(t('v27.lastFmConnected'));
  } catch (e: any) {
    ui.showToast(t('v27.lastFmConnectFailed'), 3200);
  } finally {
    lastFmBusy.value = false;
  }
}

// ---- TTS ----
const ttsVoices = ref<string[]>([]);
const ttsVoicesLoaded = ref(false);
async function loadTtsVoices() {
  const res = await echoPlayer.listTtsVoices();
  ttsVoices.value = res.voices || [];
  ttsVoicesLoaded.value = true;
}

// ---- 電台 ----
const radioName = ref('');
const radioUrl = ref('');
const radioFileInput = ref<HTMLInputElement | null>(null);
function addRadio() {
  const url = radioUrl.value.trim();
  if (!/^https?:\/\//i.test(url)) {
    ui.showToast(t('v27.radioUrlInvalid'), 3200);
    return;
  }
  const station: RadioStation = {
    id: `radio-${Date.now()}`,
    name: radioName.value.trim() || url,
    url,
  };
  patch({ radioStations: [...v27.value.radioStations, station] });
  radioName.value = '';
  radioUrl.value = '';
  ui.showToast(t('v27.radioAdded'));
}
function removeRadio(id: string) {
  patch({ radioStations: v27.value.radioStations.filter((s) => s.id !== id) });
}
function playStream(title: string, artist: string, album: string, url: string, headers?: Record<string, string>, durationSec = 0) {
  const song: Song = {
    id: `stream-${url}`,
    hash: '',
    title,
    artist,
    album,
    duration: durationSec,
    coverUrl: '',
    resolvedUrl: url,
    resolvedHeaders: headers,
    sourceTag: album,
  };
  void player.playQueue([song], 0);
}
function playRadio(station: RadioStation) {
  playStream(station.name, t('v27.radioTitle'), t('v27.radioTitle'), station.url);
}
function downloadText(fileName: string, text: string, type: string) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportRadioXml() {
  if (v27.value.radioStations.length === 0) {
    ui.showToast(t('v27.radioExportEmpty'), 3200);
    return;
  }
  downloadText('miyin-radio.xml', radioStationsToXml(v27.value.radioStations), 'application/xml');
}
async function importRadioXml(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const stations = parseRadioStationsXml(await file.text().catch(() => ''));
  if (stations.length === 0) {
    ui.showToast(t('v27.radioImportEmpty'), 3200);
    return;
  }
  patch({ radioStations: stations });
  ui.showToast(t('v27.radioImported', { count: stations.length }));
}

// ---- WebDAV ----
const webDavBaseUrl = ref('');
const webDavUsername = ref('');
const webDavPassword = ref('');
const webDavPath = ref('');
const webDavEntries = ref<WebDavEntry[]>([]);
const webDavBusy = ref(false);
const webDavStack = ref<string[]>([]);
const webDavBrowsed = ref(false);
async function browseWebDav(url?: string) {
  const target = url || webDavPath.value || webDavBaseUrl.value;
  if (!target.trim()) {
    ui.showToast(t('v27.webdavNotConfigured'), 3200);
    return;
  }
  webDavBusy.value = true;
  try {
    webDavEntries.value = await webDavBrowse(
      { baseUrl: webDavBaseUrl.value, username: webDavUsername.value, password: webDavPassword.value },
      target,
    );
    webDavPath.value = target;
    webDavBrowsed.value = true;
  } catch (e: any) {
    const msg = String(e?.message || '');
    ui.showToast(
      /認證|401|403/.test(msg) ? t('v27.webdavAuthFailed') : t('v27.webdavConnectFailed'),
      3200,
    );
  } finally {
    webDavBusy.value = false;
  }
}
function openWebDavEntry(entry: WebDavEntry) {
  if (entry.isDirectory) {
    webDavStack.value.push(webDavPath.value);
    void browseWebDav(entry.href);
  } else if (!isAudioFileName(entry.name)) {
    ui.showToast(t('v27.webdavUnsupportedFile'), 3200);
  } else {
    playStream(
      entry.name.replace(/\.[^.]+$/, ''),
      'WebDAV',
      'WebDAV',
      entry.href,
      webDavStreamHeaders({
        baseUrl: webDavBaseUrl.value,
        username: webDavUsername.value,
        password: webDavPassword.value,
      }),
    );
  }
}
function webDavUp() {
  const prev = webDavStack.value.pop();
  if (prev) void browseWebDav(prev);
}

// ---- UPnP ----
const upnpServers = ref<UpnpServerInfo[]>([]);
const upnpActiveServer = ref<UpnpServerInfo | null>(null);
const upnpEntries = ref<UpnpEntry[]>([]);
const upnpStack = ref<string[]>([]);
const upnpKeyword = ref('');
const upnpBusy = ref(false);
const upnpBrowsed = ref(false);
const upnpSearched = ref(false);
async function discoverUpnp() {
  upnpBusy.value = true;
  try {
    const res = await echoPlayer.discoverUpnpServers(4000);
    upnpServers.value = res.servers || [];
    if (!res.ok || upnpServers.value.length === 0) {
      ui.showToast(t('v27.upnpNoServers'), 3200);
    }
  } finally {
    upnpBusy.value = false;
  }
}
async function browseUpnp(server: UpnpServerInfo, objectId = '0') {
  upnpActiveServer.value = server;
  upnpBusy.value = true;
  try {
    upnpEntries.value = await upnpBrowse(server.contentDirectoryControlUrl, objectId);
    upnpBrowsed.value = true;
    upnpSearched.value = false;
  } catch {
    ui.showToast(t('v27.upnpConnectFailed'), 3200);
  } finally {
    upnpBusy.value = false;
  }
}
function openUpnpEntry(entry: UpnpEntry) {
  const server = upnpActiveServer.value;
  if (!server) return;
  if (entry.isContainer) {
    upnpStack.value.push(entry.parentId || '0');
    void browseUpnp(server, entry.id);
  } else if (entry.resourceUrl) {
    playStream(entry.title, entry.artist || 'UPnP', entry.album || 'UPnP', entry.resourceUrl, undefined, entry.durationSec);
  }
}
function upnpUp() {
  const server = upnpActiveServer.value;
  const prev = upnpStack.value.pop();
  if (server && prev !== undefined) void browseUpnp(server, prev);
}
async function searchUpnp() {
  const server = upnpActiveServer.value;
  if (!server) return;
  if (!upnpKeyword.value.trim()) {
    ui.showToast(t('v27.upnpSearchKeywordEmpty'), 3200);
    return;
  }
  upnpBusy.value = true;
  try {
    upnpEntries.value = await upnpSearch(server.contentDirectoryControlUrl, '0', upnpKeyword.value.trim());
    upnpBrowsed.value = true;
    upnpSearched.value = true;
  } catch {
    ui.showToast(t('v27.upnpConnectFailed'), 3200);
  } finally {
    upnpBusy.value = false;
  }
}

// ---- 設定匯出入 / 重置 ----
const settingsFileInput = ref<HTMLInputElement | null>(null);
function exportSettings() {
  const envelope = buildSettingsExport(settings.exportSnapshot());
  downloadText('miyin-settings.json', JSON.stringify(envelope, null, 2), 'application/json');
  ui.showToast(t('v27.settingsExported'));
}
async function importSettings(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const parsed = parseSettingsExport(await file.text());
  if (!parsed.ok) {
    ui.showToast(t('v27.settingsImportFailed'), 3200);
    return;
  }
  await settings.importSnapshot(parsed.settings as never);
  ui.showToast(t('v27.settingsImported'));
}
function resetV27() {
  if (window.confirm(t('v27.settingsResetConfirm'))) settings.resetV27();
}

// ---- 串流速率 / MQA ----
const streamStats = ref<{ downloadRateMbps: number; wifiLinkSpeedMbps: number; icyTitle: string } | null>(null);
async function refreshStreamStats() {
  const res = await echoPlayer.getStreamStats();
  streamStats.value = {
    downloadRateMbps: res.downloadRateMbps,
    wifiLinkSpeedMbps: res.wifiLinkSpeedMbps,
    icyTitle: res.icyTitle,
  };
}
const currentMqa = computed(() => detectMqaFromEncoder(player.currentSong?.encoder));

onMounted(async () => {
  void refreshRecordPermission();
  const cfg = await loadWebDavConfig().catch(() => null);
  if (cfg) {
    webDavBaseUrl.value = cfg.endpointUrl || '';
    webDavUsername.value = cfg.username || '';
    webDavPassword.value = cfg.password || '';
    webDavPath.value = cfg.endpointUrl || '';
  }
});

const balanceLabel = computed(() => {
  const b = v27.value.dsp.balance;
  if (Math.abs(b) < 0.005) return t('v27.balanceCenter');
  return `${b < 0 ? t('v27.balanceLeft') : t('v27.balanceRight')} ${Math.abs(b).toFixed(2)}`;
});
const volumeCurveLabel = (c: number) => (c === 1 ? t('v27.volumeCurveLinear') : c.toFixed(2));

const selectClass =
  'w-full rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none';
const inputClass = selectClass;
const labelClass = 'block text-[14px] font-medium text-[var(--text-primary)]';
const hintClass = 'block text-[11px] text-[var(--text-secondary)] leading-relaxed mt-0.5';
const sectionClass = 'px-4 py-3 space-y-3';
const titleClass = 'text-[15px] font-bold text-[var(--text-primary)]';
</script>

<template>
  <div class="divide-y divide-[var(--hairline)]" data-v27-panels>
    <!-- USB -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v27.usbTitle') }}</div>
      <div>
        <span :class="labelClass">{{ t('v27.bitPerfect') }}</span>
        <SegmentedControl v-model="bitPerfectModel" :options="bitPerfectOptions" />
        <p :class="hintClass">{{ t('v27.bitPerfectDesc') }}</p>
        <p v-if="showBitPerfectConflict" class="text-[11px] text-amber-500 leading-relaxed mt-1">
          {{ t('v27.bitPerfectConflict') }}
        </p>
      </div>
      <label class="block">
        <span :class="labelClass">{{ t('v27.warmup') }}</span>
        <select
          :class="selectClass"
          :value="v27.usb.warmupSilenceMs"
          @change="patch({ usb: { ...v27.usb, warmupSilenceMs: Number(($event.target as HTMLSelectElement).value) } })"
        >
          <option v-for="ms in USB_WARMUP_MS_OPTIONS" :key="ms" :value="ms">{{ ms === 0 ? t('v27.bitPerfectOff') : `${ms} ${t('v27.ms')}` }}</option>
        </select>
        <span :class="hintClass">{{ t('v27.warmupDesc') }}</span>
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.usbBuffer') }}</span>
        <select
          :class="selectClass"
          :value="v27.usb.bufferMs"
          @change="patch({ usb: { ...v27.usb, bufferMs: Number(($event.target as HTMLSelectElement).value) } })"
        >
          <option v-for="ms in USB_BUFFER_MS_OPTIONS" :key="ms" :value="ms">{{ ms }} {{ t('v27.ms') }}</option>
        </select>
        <span :class="hintClass">{{ t('v27.usbBufferDesc') }}</span>
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.sampleRateLimit') }}</span>
        <select
          :class="selectClass"
          :value="v27.usb.sampleRateLimitHz"
          @change="patch({ usb: { ...v27.usb, sampleRateLimitHz: Number(($event.target as HTMLSelectElement).value) } })"
        >
          <option v-for="hz in USB_SAMPLE_RATE_LIMIT_OPTIONS" :key="hz" :value="hz">
            {{ hz === 0 ? t('v27.noLimit') : `${hz / 1000} kHz` }}
          </option>
        </select>
        <span :class="hintClass">{{ t('v27.sampleRateLimitDesc') }}</span>
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.volumeCurve') }}</span>
        <select
          :class="selectClass"
          :value="v27.usb.hardwareVolumeCurve"
          @change="patch({ usb: { ...v27.usb, hardwareVolumeCurve: Number(($event.target as HTMLSelectElement).value) } })"
        >
          <option v-for="c in USB_VOLUME_CURVE_OPTIONS" :key="c" :value="c">{{ volumeCurveLabel(c) }}</option>
        </select>
        <span :class="hintClass">{{ t('v27.volumeCurveDesc') }}</span>
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.volumeSteps') }}</span>
        <select
          :class="selectClass"
          :value="v27.usb.volumeSteps"
          @change="patch({ usb: { ...v27.usb, volumeSteps: Number(($event.target as HTMLSelectElement).value) } })"
        >
          <option v-for="s in USB_VOLUME_STEP_OPTIONS" :key="s" :value="s">{{ s }} {{ t('v27.stepsUnit') }}</option>
        </select>
        <span :class="hintClass">{{ t('v27.volumeStepsDesc') }}</span>
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span class="min-w-0">
          <span :class="labelClass">{{ t('v27.separateVolume') }}</span>
          <span :class="hintClass">{{ t('v27.separateVolumeDesc') }}</span>
        </span>
        <input
          type="checkbox"
          class="ios-switch shrink-0"
          :checked="v27.usb.separateChannelVolume"
          @change="patch({ usb: { ...v27.usb, separateChannelVolume: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <template v-if="v27.usb.separateChannelVolume">
        <label class="block">
          <span :class="labelClass">{{ t('v27.leftVolume') }} {{ v27.usb.leftVolumePercent }}%</span>
          <input
            type="range" min="0" max="100" class="w-full"
            :value="v27.usb.leftVolumePercent"
            @input="patch({ usb: { ...v27.usb, leftVolumePercent: Number(($event.target as HTMLInputElement).value) } })"
          />
        </label>
        <label class="block">
          <span :class="labelClass">{{ t('v27.rightVolume') }} {{ v27.usb.rightVolumePercent }}%</span>
          <input
            type="range" min="0" max="100" class="w-full"
            :value="v27.usb.rightVolumePercent"
            @input="patch({ usb: { ...v27.usb, rightVolumePercent: Number(($event.target as HTMLInputElement).value) } })"
          />
        </label>
      </template>
      <label
        v-for="item in [
          { key: 'releaseOnHome', label: t('v27.releaseOnHome'), desc: t('v27.releaseOnHomeDesc') },
          { key: 'releaseOnAudioFocusLoss', label: t('v27.releaseOnFocusLoss'), desc: t('v27.releaseOnFocusLossDesc') },
          { key: 'releaseOnTransientFocusLoss', label: t('v27.releaseOnTransientFocusLoss'), desc: t('v27.releaseOnTransientFocusLossDesc') },
          { key: 'autoStartOnInsert', label: t('v27.autoStartOnInsert'), desc: t('v27.autoStartOnInsertDesc') },
          { key: 'feedbackEnabled', label: t('v27.feedback'), desc: t('v27.feedbackDesc') },
          { key: 'force16Bit', label: t('v27.force16Bit'), desc: t('v27.force16BitDesc') },
        ] as const"
        :key="item.key"
        class="flex items-center justify-between gap-3 cursor-pointer"
      >
        <span class="min-w-0">
          <span :class="labelClass">{{ item.label }}</span>
          <span :class="hintClass">{{ item.desc }}</span>
        </span>
        <input
          type="checkbox"
          class="ios-switch shrink-0"
          :checked="v27.usb[item.key]"
          @change="patch({ usb: { ...v27.usb, [item.key]: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <p :class="hintClass">{{ t('v27.deviceInitialVolume') }}：{{ t('v27.deviceInitialVolumeDesc') }}</p>
      <div class="rounded-lg bg-[var(--bg-subtle)] px-3 py-2.5">
        <div :class="labelClass">{{ t('v27.recordPermissionTitle') }}</div>
        <p :class="hintClass">{{ t('v27.recordPermissionDesc') }}</p>
        <button
          v-if="recordGranted !== true"
          class="mt-2 rounded-full bg-[var(--accent)] px-4 py-1.5 text-[13px] font-semibold text-white"
          @click="requestRecordPermission"
        >
          {{ t('v27.recordPermissionGrant') }}
        </button>
        <p v-else :class="hintClass">{{ t('v27.recordPermissionGranted') }}</p>
      </div>
    </div>

    <!-- DSP -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v27.dspTitle') }}</div>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span>
          <span :class="labelClass">{{ t('v27.crossfeed') }}</span>
          <span :class="hintClass">{{ t('v27.crossfeedDesc') }}</span>
        </span>
        <input
          type="checkbox" class="ios-switch shrink-0"
          :checked="v27.dsp.crossfeedEnabled"
          @change="patch({ dsp: { ...v27.dsp, crossfeedEnabled: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.crossfeedStrength') }} {{ v27.dsp.crossfeedStrengthDb.toFixed(1) }} dB</span>
        <input
          type="range" min="1" max="15" step="0.1" class="w-full disabled:opacity-40"
          :disabled="!v27.dsp.crossfeedEnabled"
          :value="v27.dsp.crossfeedStrengthDb"
          @input="patch({ dsp: { ...v27.dsp, crossfeedStrengthDb: Number(($event.target as HTMLInputElement).value) } })"
        />
        <span :class="hintClass">{{ t('v27.crossfeedStrengthDesc') }}</span>
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.crossfeedCutoff') }} {{ v27.dsp.crossfeedCutoffHz }} Hz</span>
        <input
          type="range" min="300" max="2000" step="10" class="w-full disabled:opacity-40"
          :disabled="!v27.dsp.crossfeedEnabled"
          :value="v27.dsp.crossfeedCutoffHz"
          @input="patch({ dsp: { ...v27.dsp, crossfeedCutoffHz: Number(($event.target as HTMLInputElement).value) } })"
        />
        <span :class="hintClass">{{ t('v27.crossfeedCutoffDesc') }}</span>
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.balance') }}：{{ balanceLabel }}</span>
        <input
          type="range" min="-1" max="1" step="0.01" class="w-full"
          :value="v27.dsp.balance"
          @input="patch({ dsp: { ...v27.dsp, balance: Number(($event.target as HTMLInputElement).value) } })"
        />
        <span :class="hintClass">{{ t('v27.balanceDesc') }}</span>
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span class="min-w-0">
          <span :class="labelClass">{{ t('v27.mono') }}</span>
          <span :class="hintClass">{{ t('v27.monoDesc') }}</span>
        </span>
        <input
          type="checkbox" class="ios-switch shrink-0"
          :checked="v27.dsp.monoEnabled"
          @change="patch({ dsp: { ...v27.dsp, monoEnabled: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
    </div>

    <!-- ReplayGain -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v27.replayGainTitle') }}</div>
      <SegmentedControl
        :model-value="v27.replayGain.mode"
        :options="[
          { id: 'off', label: t('v27.replayGainOff') },
          { id: 'track', label: t('v27.replayGainTrack') },
          { id: 'album', label: t('v27.replayGainAlbum') },
        ]"
        @update:model-value="patch({ replayGain: { ...v27.replayGain, mode: $event as V27Settings['replayGain']['mode'] } })"
      />
      <label class="block">
        <span :class="labelClass">{{ t('v27.replayGainOffset') }} {{ v27.replayGain.offsetDb.toFixed(1) }} dB</span>
        <input
          type="range" min="-12" max="12" step="0.5" class="w-full disabled:opacity-40"
          :disabled="v27.replayGain.mode === 'off'"
          :value="v27.replayGain.offsetDb"
          @input="patch({ replayGain: { ...v27.replayGain, offsetDb: Number(($event.target as HTMLInputElement).value) } })"
        />
      </label>
      <p :class="hintClass">{{ t('v27.replayGainDesc') }}</p>
    </div>

    <!-- 曲庫 -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v27.libraryTitle') }}</div>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span class="min-w-0">
          <span :class="labelClass">{{ t('v27.ignoreThe') }}</span>
          <span :class="hintClass">{{ t('v27.ignoreTheDesc') }}</span>
        </span>
        <input
          type="checkbox" class="ios-switch shrink-0"
          :checked="v27.library.ignoreTheForArtist"
          @change="patch({ library: { ...v27.library, ignoreTheForArtist: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span class="min-w-0">
          <span :class="labelClass">{{ t('v27.ignoreA') }}</span>
          <span :class="hintClass">{{ t('v27.ignoreADesc') }}</span>
        </span>
        <input
          type="checkbox" class="ios-switch shrink-0"
          :checked="v27.library.ignoreAForAlbum"
          @change="patch({ library: { ...v27.library, ignoreAForAlbum: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.fileNumericSort') }}</span>
        <select
          :class="selectClass"
          :value="v27.library.fileNumericSort"
          @change="patch({ library: { ...v27.library, fileNumericSort: ($event.target as HTMLSelectElement).value as V27Settings['library']['fileNumericSort'] } })"
        >
          <option value="standard">{{ t('v27.fileNumericStandard') }}</option>
          <option value="firstNumber">{{ t('v27.fileNumericFirst') }}</option>
          <option value="firstThreeNumbers">{{ t('v27.fileNumericFirstThree') }}</option>
        </select>
        <span :class="hintClass">{{ t('v27.fileNumericSortDesc') }}</span>
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.metadataEncoding') }}</span>
        <select
          :class="selectClass"
          :value="v27.library.metadataEncoding"
          @change="patch({ library: { ...v27.library, metadataEncoding: ($event.target as HTMLSelectElement).value as MetadataEncoding } })"
        >
          <option value="auto">{{ t('v27.encodingAuto') }}</option>
          <option value="utf-8">UTF-8</option>
          <option value="big5">Big5</option>
          <option value="gb18030">GB18030</option>
          <option value="shift_jis">Shift_JIS</option>
          <option value="euc-kr">EUC-KR</option>
          <option value="iso-8859-1">ISO-8859-1</option>
        </select>
        <span :class="hintClass">{{ t('v27.metadataEncodingDesc') }}</span>
      </label>
    </div>

    <!-- Last.fm -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v27.lastFmTitle') }}</div>
      <p :class="hintClass">{{ t('v27.lastFmDesc') }}</p>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span class="min-w-0">
          <span :class="labelClass">{{ t('v27.lastFmEnabled') }}</span>
          <span :class="hintClass">{{ t('v27.lastFmEnabledDesc') }}</span>
        </span>
        <input
          type="checkbox" class="ios-switch shrink-0"
          :checked="v27.lastFm.enabled"
          @change="patch({ lastFm: { ...v27.lastFm, enabled: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <input
        :class="inputClass" :placeholder="t('v27.lastFmApiKey')" autocomplete="off"
        :value="v27.lastFm.apiKey"
        @change="patch({ lastFm: { ...v27.lastFm, apiKey: ($event.target as HTMLInputElement).value } })"
      />
      <input
        :class="inputClass" :placeholder="t('v27.lastFmApiSecret')" autocomplete="off" type="password"
        :value="v27.lastFm.apiSecret"
        @change="patch({ lastFm: { ...v27.lastFm, apiSecret: ($event.target as HTMLInputElement).value } })"
      />
      <input
        :class="inputClass" :placeholder="t('v27.lastFmUsername')" autocomplete="username"
        :value="v27.lastFm.username"
        @change="patch({ lastFm: { ...v27.lastFm, username: ($event.target as HTMLInputElement).value } })"
      />
      <input
        v-model="lastFmPassword"
        :class="inputClass" :placeholder="t('v27.lastFmPassword')" autocomplete="current-password" type="password"
      />
      <button
        class="rounded-full bg-[var(--accent)] px-4 py-1.5 text-[13px] font-semibold text-white disabled:opacity-50"
        :disabled="lastFmBusy"
        @click="connectLastFm"
      >
        {{ lastFmBusy ? t('v27.browsing') : t('v27.lastFmConnect') }}
      </button>
      <p v-if="lastFmReady(v27.lastFm)" :class="hintClass">{{ t('v27.lastFmConnected') }}：{{ v27.lastFm.username }}</p>
      <p v-else :class="hintClass">{{ t('v27.lastFmNotReady') }}</p>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span class="min-w-0">
          <span :class="labelClass">{{ t('v27.lastFmWifiOnly') }}</span>
          <span :class="hintClass">{{ t('v27.lastFmWifiOnlyDesc') }}</span>
        </span>
        <input
          type="checkbox" class="ios-switch shrink-0"
          :checked="v27.lastFm.wifiOnly"
          @change="patch({ lastFm: { ...v27.lastFm, wifiOnly: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
    </div>

    <!-- TTS -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v27.ttsTitle') }}</div>
      <p :class="hintClass">{{ t('v27.ttsDesc') }}</p>
      <label class="block">
        <span :class="labelClass">{{ t('v27.ttsMode') }}</span>
        <select
          :class="selectClass"
          :value="v27.tts.mode"
          @change="patch({ tts: { ...v27.tts, mode: ($event.target as HTMLSelectElement).value as V27Settings['tts']['mode'] } })"
        >
          <option value="off">{{ t('v27.ttsOff') }}</option>
          <option value="title">{{ t('v27.ttsTitleOnly') }}</option>
          <option value="artistTitle">{{ t('v27.ttsArtistTitle') }}</option>
          <option value="titleArtist">{{ t('v27.ttsTitleArtist') }}</option>
        </select>
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.ttsDelay') }} {{ v27.tts.delaySec }} {{ t('v27.secondsUnit') }}</span>
        <input
          type="range" min="0" max="15" step="0.5" class="w-full disabled:opacity-40"
          :disabled="v27.tts.mode === 'off'"
          :value="v27.tts.delaySec"
          @input="patch({ tts: { ...v27.tts, delaySec: Number(($event.target as HTMLInputElement).value) } })"
        />
        <span :class="hintClass">{{ t('v27.ttsDelayDesc') }}</span>
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.ttsVolume') }} {{ v27.tts.volumePercent }}%</span>
        <input
          type="range" min="0" max="100" step="1" class="w-full disabled:opacity-40"
          :disabled="v27.tts.mode === 'off'"
          :value="v27.tts.volumePercent"
          @input="patch({ tts: { ...v27.tts, volumePercent: Number(($event.target as HTMLInputElement).value) } })"
        />
        <span :class="hintClass">{{ t('v27.ttsVolumeDesc') }}</span>
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.ttsVoice') }}</span>
        <select
          :class="selectClass"
          :value="v27.tts.voiceName"
          @focus="loadTtsVoices"
          @change="patch({ tts: { ...v27.tts, voiceName: ($event.target as HTMLSelectElement).value } })"
        >
          <option value="">{{ t('v27.ttsVoiceDefault') }}</option>
          <option v-for="voice in ttsVoices" :key="voice" :value="voice">{{ voice }}</option>
        </select>
        <span :class="hintClass">{{ ttsVoicesLoaded && ttsVoices.length === 0 ? t('v27.ttsVoiceEmpty') : t('v27.ttsVoiceDesc') }}</span>
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span class="min-w-0">
          <span :class="labelClass">{{ t('v27.ttsDucking') }}</span>
          <span :class="hintClass">{{ t('v27.ttsDuckingDesc') }}</span>
        </span>
        <input
          type="checkbox" class="ios-switch shrink-0"
          :checked="v27.tts.ducking"
          @change="patch({ tts: { ...v27.tts, ducking: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
    </div>

    <!-- 電台 -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v27.radioTitle') }}</div>
      <p :class="hintClass">{{ t('v27.radioDesc') }}</p>
      <p v-if="streamStats?.icyTitle" :class="hintClass">
        {{ t('v27.radioNowPlaying') }}：{{ streamStats.icyTitle }}
      </p>
      <div v-for="station in v27.radioStations" :key="station.id" class="flex items-center gap-2">
        <button class="min-w-0 flex-1 text-left" @click="playRadio(station)">
          <span class="block truncate text-[14px] text-[var(--text-primary)]">{{ station.name }}</span>
          <span class="block truncate text-[11px] text-[var(--text-secondary)]">{{ station.url }}</span>
        </button>
        <button class="text-[13px] text-red-500" @click="removeRadio(station.id)">{{ t('v27.delete') }}</button>
      </div>
      <p v-if="v27.radioStations.length === 0" :class="hintClass">{{ t('v27.radioEmpty') }}</p>
      <input v-model="radioName" :class="inputClass" :placeholder="t('v27.radioName')" />
      <input v-model="radioUrl" :class="inputClass" :placeholder="t('v27.radioUrl')" />
      <div class="flex flex-wrap gap-2">
        <button class="rounded-full bg-[var(--accent)] px-4 py-1.5 text-[13px] font-semibold text-white" @click="addRadio">
          {{ t('v27.radioAdd') }}
        </button>
        <button class="rounded-full bg-[var(--bg-subtle)] px-4 py-1.5 text-[13px]" @click="exportRadioXml">
          {{ t('v27.radioExportXml') }}
        </button>
        <button class="rounded-full bg-[var(--bg-subtle)] px-4 py-1.5 text-[13px]" @click="radioFileInput?.click()">
          {{ t('v27.radioImportXml') }}
        </button>
        <input ref="radioFileInput" type="file" accept=".xml,text/xml" class="hidden" @change="importRadioXml" />
      </div>
    </div>

    <!-- WebDAV -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v27.webdavTitle') }}</div>
      <p :class="hintClass">{{ t('v27.webdavDesc') }}</p>
      <input v-model="webDavBaseUrl" :class="inputClass" :placeholder="t('v27.webdavAddress')" inputmode="url" autocomplete="url" />
      <input v-model="webDavUsername" :class="inputClass" :placeholder="t('v27.webdavUsername')" autocomplete="username" />
      <input v-model="webDavPassword" :class="inputClass" type="password" autocomplete="current-password" :placeholder="t('v27.webdavPassword')" />
      <p v-if="!webDavBaseUrl.trim()" :class="hintClass">{{ t('v27.webdavNotConfigured') }}</p>
      <div class="flex gap-2">
        <button
          class="rounded-full bg-[var(--accent)] px-4 py-1.5 text-[13px] font-semibold text-white disabled:opacity-50"
          :disabled="webDavBusy"
          @click="webDavStack = []; browseWebDav(webDavBaseUrl)"
        >
          {{ webDavBusy ? t('v27.browsing') : t('v27.webdavBrowse') }}
        </button>
        <button v-if="webDavStack.length" class="rounded-full bg-[var(--bg-subtle)] px-4 py-1.5 text-[13px]" @click="webDavUp">
          {{ t('v27.webdavUp') }}
        </button>
      </div>
      <button
        v-for="entry in webDavEntries"
        :key="entry.href"
        class="block w-full text-left text-[14px] text-[var(--text-primary)]"
        @click="openWebDavEntry(entry)"
      >
        {{ entry.isDirectory ? '📁' : '♪' }} {{ entry.name }}
      </button>
      <p v-if="webDavBrowsed && !webDavBusy && webDavEntries.length === 0" :class="hintClass">
        {{ t('v27.webdavEmpty') }}
      </p>
    </div>

    <!-- UPnP -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v27.upnpTitle') }}</div>
      <p :class="hintClass">{{ t('v27.upnpDesc') }}</p>
      <button
        class="rounded-full bg-[var(--accent)] px-4 py-1.5 text-[13px] font-semibold text-white disabled:opacity-50"
        :disabled="upnpBusy"
        @click="discoverUpnp"
      >
        {{ upnpBusy ? t('v27.browsing') : t('v27.upnpSearchServers') }}
      </button>
      <button
        v-for="server in upnpServers"
        :key="server.id"
        class="block w-full text-left"
        @click="upnpStack = []; browseUpnp(server)"
      >
        <span class="block text-[14px] text-[var(--text-primary)]">{{ server.name }}</span>
        <span class="block text-[11px] text-[var(--text-secondary)]">{{ server.manufacturer }} {{ server.modelName }}</span>
      </button>
      <div v-if="upnpActiveServer" class="flex gap-2">
        <input v-model="upnpKeyword" :class="inputClass" :placeholder="t('v27.upnpSearchKeyword')" />
        <button class="shrink-0 rounded-full bg-[var(--bg-subtle)] px-4 py-1.5 text-[13px]" @click="searchUpnp">
          {{ t('v27.browse') }}
        </button>
        <button v-if="upnpStack.length" class="shrink-0 rounded-full bg-[var(--bg-subtle)] px-4 py-1.5 text-[13px]" @click="upnpUp">
          {{ t('v27.webdavUp') }}
        </button>
      </div>
      <button
        v-for="entry in upnpEntries"
        :key="entry.id + entry.resourceUrl"
        class="block w-full text-left text-[14px] text-[var(--text-primary)]"
        @click="openUpnpEntry(entry)"
      >
        {{ entry.isContainer ? '📁' : '♪' }} {{ entry.title }}
        <span v-if="entry.artist" class="text-[11px] text-[var(--text-secondary)]"> — {{ entry.artist }}</span>
      </button>
      <p v-if="upnpBrowsed && !upnpBusy && upnpEntries.length === 0" :class="hintClass">
        {{ upnpSearched ? t('v27.upnpNoResults') : t('v27.upnpEmpty') }}
      </p>
    </div>

    <!-- 設定 / 串流 / MQA / 網路 -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v27.settingsTitle') }}</div>
      <p :class="hintClass">{{ t('v27.settingsDesc') }}</p>
      <div class="flex flex-wrap gap-2">
        <button class="rounded-full bg-[var(--bg-subtle)] px-4 py-1.5 text-[13px]" @click="exportSettings">
          {{ t('v27.settingsExport') }}
        </button>
        <button class="rounded-full bg-[var(--bg-subtle)] px-4 py-1.5 text-[13px]" @click="settingsFileInput?.click()">
          {{ t('v27.settingsImport') }}
        </button>
        <input ref="settingsFileInput" type="file" accept=".json,application/json" class="hidden" @change="importSettings" />
        <button class="rounded-full bg-[var(--bg-subtle)] px-4 py-1.5 text-[13px] text-red-500" @click="resetV27">
          {{ t('v27.settingsReset') }}
        </button>
      </div>
      <div>
        <span :class="labelClass">{{ t('v27.streamRate') }}</span>
        <p :class="hintClass">{{ t('v27.streamRateDesc') }}</p>
        <p class="text-[13px] text-[var(--text-primary)] tabular-nums mt-0.5">
          {{ streamStats ? `${streamStats.downloadRateMbps} Mbps · ${t('v27.wifiLinkSpeed')} ${streamStats.wifiLinkSpeedMbps} Mbps` : t('v27.streamRateEmpty') }}
        </p>
        <button class="mt-1 rounded-full bg-[var(--bg-subtle)] px-4 py-1.5 text-[13px]" @click="refreshStreamStats">
          {{ t('v27.streamRateRefresh') }}
        </button>
      </div>
      <div>
        <span :class="labelClass">{{ t('v27.mqaTitle') }}</span>
        <p :class="hintClass">{{ currentMqa.isMqa ? t('v27.mqaDetected') : t('v27.mqaNotDetected') }}</p>
      </div>
    </div>

    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v27.networkTitle') }}</div>
      <label class="block">
        <span :class="labelClass">{{ t('v27.networkBuffer') }} {{ v27.network.bufferSec }} {{ t('v27.secondsUnit') }}</span>
        <input
          type="range" min="5" max="120" step="1" class="w-full"
          :value="v27.network.bufferSec"
          @input="patch({ network: { ...v27.network, bufferSec: Number(($event.target as HTMLInputElement).value) } })"
        />
        <span :class="hintClass">{{ t('v27.networkBufferDesc') }}</span>
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v27.networkChunk') }}</span>
        <select
          :class="selectClass"
          :value="v27.network.chunkKb"
          @change="patch({ network: { ...v27.network, chunkKb: Number(($event.target as HTMLSelectElement).value) } })"
        >
          <option :value="32">32 KB</option>
          <option :value="64">64 KB</option>
          <option :value="256">256 KB</option>
        </select>
        <span :class="hintClass">{{ t('v27.networkChunkDesc') }}</span>
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span>
          <span :class="labelClass">{{ t('v27.quickStart') }}</span>
          <span :class="hintClass">{{ t('v27.quickStartDesc') }}</span>
        </span>
        <input
          type="checkbox" class="ios-switch shrink-0"
          :checked="v27.network.quickStart"
          @change="patch({ network: { ...v27.network, quickStart: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
    </div>
  </div>
</template>
