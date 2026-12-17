<script setup lang="ts">
/**
 * v2.8 階段二設定面板：OpenSubsonic / SMB / FTP / Dropbox 來源、
 * UPnP renderer+server、處理後音訊投放、Chromecast、DoP、SACD ISO、
 * 耳機模擬、HiRes Direct、Shoutcast 目錄。
 * 網路功能只在使用者點選時連線；本地播放零聯網守衛不動。
 */
import { computed, onMounted, ref } from 'vue';
import {
  echoPlayer,
  type ChromecastDeviceInfo,
  type HiResDirectProbe,
  type UpnpRendererState,
} from '@/native/echoPlayer';
import { echoSystem } from '@/native/echoSystem';
import { useSettingsStore } from '@/stores/settings';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import type { Song } from '@/types/music';
import { isAudioFileName } from '@/services/v27/v27Core';
import {
  CAST_SAMPLE_RATE_CAPS,
  HIRES_BUFFER_OPTIONS,
  autoEqEntryKey,
  chromecastCapForDevice,
  computeHeadphoneSimulation,
  dropboxAuthorizeUrl,
  dropboxReadyCheck,
  ftpReady,
  ftpStreamUri,
  parentRemotePath,
  smbReady,
  smbStreamUri,
  subsonicCoverUrl,
  subsonicReady,
  subsonicStreamUrl,
  type HeadphoneTargetId,
  type RemoteFileEntry,
  type SacdDiscInfo,
  type ShoutcastStation,
  type SubsonicAlbum,
  type SubsonicArtist,
  type SubsonicPlaylist,
  type SubsonicSong,
  type V28Settings,
} from '@/services/v28/v28Core';
import {
  dropboxAccountName,
  dropboxExchangeCode,
  dropboxListFolder,
  dropboxTemporaryLink,
  shoutcastSearchStations,
  shoutcastTopStations,
  shoutcastTune,
  subsonicAlbumSongs,
  subsonicArtistAlbums,
  subsonicArtists,
  subsonicPing,
  subsonicPlaylistSongs,
  subsonicPlaylists,
  subsonicRecentAlbums,
  subsonicSearch,
} from '@/services/v28/v28Clients';
import {
  loadAutoEqCatalog,
  searchAutoEqCatalog,
  type AutoEqEntry,
} from '@/utils/autoEqCatalog';
import SegmentedControl, { type SegmentedOption } from './SegmentedControl.vue';

const settings = useSettingsStore();
const player = usePlayerStore();
const ui = useUiStore();
const { t } = useI18n();
const v28 = computed(() => settings.v28);

function patch(partial: Partial<V28Settings>) {
  settings.patchV28(partial);
}

const selectClass =
  'w-full rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none';
const inputClass = selectClass;
const labelClass = 'block text-[14px] font-medium text-[var(--text-primary)]';
const hintClass = 'text-[11px] text-[var(--text-secondary)] leading-relaxed mt-0.5';
const sectionClass = 'px-4 py-3 space-y-3';
const titleClass = 'text-[15px] font-bold text-[var(--text-primary)]';
const buttonClass =
  'rounded-full bg-[var(--accent)] px-4 py-1.5 text-[13px] font-semibold text-white disabled:opacity-50';
const ghostButtonClass =
  'rounded-full bg-[var(--bg-subtle)] px-4 py-1.5 text-[13px] font-semibold text-[var(--text-primary)] disabled:opacity-50';
const rowClass =
  'flex w-full items-center justify-between gap-3 rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-left text-[13px] text-[var(--text-primary)]';

function toastError(e: unknown, fallback: string) {
  ui.showToast(e instanceof Error ? e.message : fallback, 3200);
}

function playStream(
  title: string,
  artist: string,
  album: string,
  url: string,
  durationSec = 0,
  coverUrl = '',
) {
  const song: Song = {
    id: `v28-${url}`,
    hash: '',
    title,
    artist,
    album,
    duration: durationSec,
    coverUrl,
    resolvedUrl: url,
    sourceTag: album,
  };
  void player.playQueue([song], 0);
}

function playSongList(songs: Song[], index: number) {
  void player.playQueue(songs, index);
}

// ---------------------------------------------------------------------------
// 1. OpenSubsonic / Navidrome
// ---------------------------------------------------------------------------
const subsonicBusy = ref(false);
const subsonicTab = ref<'artists' | 'albums' | 'playlists' | 'search'>('artists');
const subsonicArtistsList = ref<SubsonicArtist[]>([]);
const subsonicAlbumsList = ref<SubsonicAlbum[]>([]);
const subsonicPlaylistsList = ref<SubsonicPlaylist[]>([]);
const subsonicSongsList = ref<SubsonicSong[]>([]);
const subsonicHeading = ref('');
const subsonicQuery = ref('');

function subsonicToSong(song: SubsonicSong): Song {
  return {
    id: `subsonic-${song.id}`,
    hash: '',
    title: song.title,
    artist: song.artist,
    album: song.album,
    duration: song.durationSec,
    coverUrl: subsonicCoverUrl(v28.value.subsonic, song.coverArtId),
    resolvedUrl: subsonicStreamUrl(v28.value.subsonic, song.id),
    sourceTag: 'OpenSubsonic',
    trackNumber: song.track || undefined,
    discNumber: song.discNumber,
  };
}

async function subsonicTest() {
  if (!subsonicReady(v28.value.subsonic)) {
    ui.showToast(t('v28.subsonicNotReady'));
    return;
  }
  subsonicBusy.value = true;
  try {
    await subsonicPing(v28.value.subsonic);
    ui.showToast(t('v28.connected'));
  } catch (e) {
    toastError(e, t('v28.subsonicNotReady'));
  } finally {
    subsonicBusy.value = false;
  }
}

async function subsonicLoad(tab: typeof subsonicTab.value) {
  if (!subsonicReady(v28.value.subsonic)) {
    ui.showToast(t('v28.subsonicNotReady'));
    return;
  }
  subsonicTab.value = tab;
  subsonicSongsList.value = [];
  subsonicHeading.value = '';
  subsonicBusy.value = true;
  try {
    if (tab === 'artists') subsonicArtistsList.value = await subsonicArtists(v28.value.subsonic);
    if (tab === 'albums') subsonicAlbumsList.value = await subsonicRecentAlbums(v28.value.subsonic);
    if (tab === 'playlists') {
      subsonicPlaylistsList.value = await subsonicPlaylists(v28.value.subsonic);
    }
  } catch (e) {
    toastError(e, t('v28.empty'));
  } finally {
    subsonicBusy.value = false;
  }
}

async function subsonicOpenArtist(artist: SubsonicArtist) {
  subsonicBusy.value = true;
  try {
    subsonicAlbumsList.value = await subsonicArtistAlbums(v28.value.subsonic, artist.id);
    subsonicTab.value = 'albums';
    subsonicHeading.value = artist.name;
  } catch (e) {
    toastError(e, t('v28.empty'));
  } finally {
    subsonicBusy.value = false;
  }
}

async function subsonicOpenAlbum(album: SubsonicAlbum) {
  subsonicBusy.value = true;
  try {
    subsonicSongsList.value = await subsonicAlbumSongs(v28.value.subsonic, album.id);
    subsonicHeading.value = album.name;
  } catch (e) {
    toastError(e, t('v28.empty'));
  } finally {
    subsonicBusy.value = false;
  }
}

async function subsonicOpenPlaylist(playlist: SubsonicPlaylist) {
  subsonicBusy.value = true;
  try {
    subsonicSongsList.value = await subsonicPlaylistSongs(v28.value.subsonic, playlist.id);
    subsonicHeading.value = playlist.name;
  } catch (e) {
    toastError(e, t('v28.empty'));
  } finally {
    subsonicBusy.value = false;
  }
}

async function subsonicDoSearch() {
  if (!subsonicReady(v28.value.subsonic)) {
    ui.showToast(t('v28.subsonicNotReady'));
    return;
  }
  subsonicBusy.value = true;
  try {
    const result = await subsonicSearch(v28.value.subsonic, subsonicQuery.value.trim());
    subsonicArtistsList.value = result.artists;
    subsonicAlbumsList.value = result.albums;
    subsonicSongsList.value = result.songs;
    subsonicHeading.value = subsonicQuery.value.trim();
  } catch (e) {
    toastError(e, t('v28.empty'));
  } finally {
    subsonicBusy.value = false;
  }
}

// ---------------------------------------------------------------------------
// 2/3/4. SMB / FTP / Dropbox 檔案瀏覽
// ---------------------------------------------------------------------------
interface RemoteBrowserState {
  path: string;
  entries: RemoteFileEntry[];
  busy: boolean;
}
const smbBrowser = ref<RemoteBrowserState>({ path: '', entries: [], busy: false });
const ftpBrowser = ref<RemoteBrowserState>({ path: '', entries: [], busy: false });
const dropboxBrowser = ref<RemoteBrowserState>({ path: '', entries: [], busy: false });
const dropboxCode = ref('');

async function browseSmb(path: string) {
  if (!smbReady(v28.value.smb)) {
    ui.showToast(t('v28.smbNotReady'));
    return;
  }
  smbBrowser.value.busy = true;
  const res = await echoPlayer.browseSmb(v28.value.smb, path);
  smbBrowser.value.busy = false;
  if (!res.ok) {
    ui.showToast(res.error || t('v28.empty'), 3200);
    return;
  }
  smbBrowser.value = { path, entries: res.entries, busy: false };
}

async function browseFtp(path: string) {
  if (!ftpReady(v28.value.ftp)) {
    ui.showToast(t('v28.ftpNotReady'));
    return;
  }
  ftpBrowser.value.busy = true;
  const res = await echoPlayer.browseFtp(v28.value.ftp, path);
  ftpBrowser.value.busy = false;
  if (!res.ok) {
    ui.showToast(res.error || t('v28.empty'), 3200);
    return;
  }
  ftpBrowser.value = { path, entries: res.entries, busy: false };
}

async function browseDropbox(path: string) {
  if (!dropboxReadyCheck(v28.value.dropbox)) {
    ui.showToast(t('v28.dropboxNotReady'));
    return;
  }
  dropboxBrowser.value.busy = true;
  try {
    const entries = await dropboxListFolder(v28.value.dropbox, path);
    dropboxBrowser.value = { path, entries, busy: false };
  } catch (e) {
    dropboxBrowser.value.busy = false;
    toastError(e, t('v28.empty'));
  }
}

function openDropboxAuthorize() {
  if (!v28.value.dropbox.appKey) {
    ui.showToast(t('v28.dropboxNotReady'));
    return;
  }
  window.open(dropboxAuthorizeUrl(v28.value.dropbox.appKey), '_blank');
}

async function exchangeDropboxCode() {
  if (!v28.value.dropbox.appKey || !dropboxCode.value.trim()) {
    ui.showToast(t('v28.dropboxNotReady'));
    return;
  }
  try {
    const token = await dropboxExchangeCode(v28.value.dropbox.appKey, dropboxCode.value);
    const next = {
      ...v28.value.dropbox,
      accessToken: token.accessToken,
      refreshToken: token.refreshToken,
    };
    patch({ dropbox: next });
    dropboxCode.value = '';
    const name = await dropboxAccountName(next).catch(() => '');
    if (name) patch({ dropbox: { ...next, accountName: name } });
    ui.showToast(t('v28.connected'));
  } catch (e) {
    toastError(e, t('v28.dropboxNotReady'));
  }
}

async function playRemoteEntry(kind: 'smb' | 'ftp' | 'dropbox', entry: RemoteFileEntry) {
  const title = entry.name.replace(/\.[^.]+$/, '');
  if (kind === 'smb') {
    playStream(title, 'SMB', 'SMB', smbStreamUri(v28.value.smb, entry.path));
  } else if (kind === 'ftp') {
    playStream(title, 'FTP', 'FTP', ftpStreamUri(v28.value.ftp, entry.path));
  } else {
    try {
      const link = await dropboxTemporaryLink(v28.value.dropbox, entry.path);
      playStream(title, 'Dropbox', 'Dropbox', link);
    } catch (e) {
      toastError(e, t('v28.empty'));
    }
  }
}

function remoteEntryClick(kind: 'smb' | 'ftp' | 'dropbox', entry: RemoteFileEntry) {
  if (entry.isDirectory) {
    if (kind === 'smb') void browseSmb(entry.path);
    else if (kind === 'ftp') void browseFtp(entry.path);
    else void browseDropbox(entry.path);
    return;
  }
  if (isAudioFileName(entry.name)) void playRemoteEntry(kind, entry);
}

// ---------------------------------------------------------------------------
// 5. UPnP renderer / server
// ---------------------------------------------------------------------------
const rendererState = ref<UpnpRendererState | null>(null);
const rendererBusy = ref(false);

async function refreshRendererState() {
  rendererState.value = await echoPlayer.getUpnpRendererState();
}

async function startRenderer() {
  rendererBusy.value = true;
  try {
    let library: Array<{
      title: string;
      artist: string;
      album: string;
      path: string;
      durationSec: number;
    }> = [];
    if (v28.value.upnpRenderer.shareLibrary) {
      const scan = await echoSystem.scanLocalAudio({}).catch(() => null);
      const tracks = (scan as { tracks?: unknown[] } | null)?.tracks ?? [];
      library = (tracks as Array<Record<string, unknown>>)
        .map((track) => ({
          title: String(track.title || track.fileName || ''),
          artist: String(track.artist || ''),
          album: String(track.album || ''),
          path: String(track.contentUri || track.path || ''),
          durationSec: Number(track.duration || 0),
        }))
        .filter((track) => track.path);
    }
    const res = await echoPlayer.startUpnpRenderer({
      serviceName: v28.value.upnpRenderer.serviceName,
      shareLibrary: v28.value.upnpRenderer.shareLibrary,
      library,
    });
    rendererState.value = res;
    if (res.ok && res.running) {
      ui.showToast(t('v28.serviceRunning', { name: res.serviceName }));
    } else {
      ui.showToast(res.error || t('v28.serviceStopped'), 3200);
    }
  } finally {
    rendererBusy.value = false;
  }
}

async function stopRenderer() {
  rendererState.value = await echoPlayer.stopUpnpRenderer();
  ui.showToast(t('v28.serviceStopped'));
}

// ---------------------------------------------------------------------------
// 6. 處理後音訊投放（UPnP）
// ---------------------------------------------------------------------------
interface RendererInfo {
  id: string;
  name: string;
  avTransportControlUrl: string;
}
const castRenderers = ref<RendererInfo[]>([]);
const castSearched = ref(false);
const castBusy = ref(false);
const castingName = ref('');

async function searchCastRenderers() {
  castBusy.value = true;
  castSearched.value = true;
  try {
    const discover = (echoSystem as unknown as Record<string, unknown>).discoverDlnaRenderers as
      | ((timeoutMs?: number) => Promise<{ ok?: boolean; renderers?: unknown[]; error?: string }>)
      | undefined;
    if (typeof discover !== 'function') {
      ui.showToast(t('v28.empty'), 3200);
      return;
    }
    const res = await discover(4000);
    castRenderers.value = ((res.renderers ?? []) as Array<Record<string, unknown>>).map((r) => ({
      id: String(r.id || ''),
      name: String(r.name || r.friendlyName || r.id || ''),
      avTransportControlUrl: String(r.avTransportControlUrl || ''),
    }));
    if (res.error) ui.showToast(res.error, 3200);
  } catch (e) {
    toastError(e, t('v28.empty'));
  } finally {
    castBusy.value = false;
  }
}

function currentTrackCastInfo() {
  const song = player.currentSong;
  return {
    title: song?.title || '',
    artist: song?.artist || '',
    album: song?.album || '',
    durationMs: Math.round((song?.duration || 0) * 1000),
    originalFilePath: song?.localFilePath || '',
    originalMimeType: '',
  };
}

async function castToRenderer(renderer: RendererInfo) {
  const info = currentTrackCastInfo();
  if (!info.title && !info.originalFilePath) {
    ui.showToast(t('v28.needLocalTrack'), 3200);
    return;
  }
  castBusy.value = true;
  try {
    const res = await echoPlayer.castProcessedToUpnp({
      rendererId: renderer.id,
      rendererName: renderer.name,
      avTransportControlUrl: renderer.avTransportControlUrl,
      sourceMode: v28.value.processedCast.sourceMode,
      format: v28.value.processedCast.format,
      forceDsdAsPcm: v28.value.processedCast.forceDsdAsPcm,
      sampleRateCapHz: v28.value.processedCast.sampleRateCapHz,
      ...info,
    });
    if (res.ok) {
      castingName.value = renderer.name;
      ui.showToast(t('v28.castStarted', { name: renderer.name }));
    } else {
      ui.showToast(res.error || t('v28.empty'), 3600);
    }
  } finally {
    castBusy.value = false;
  }
}

async function stopProcessedCast() {
  await echoPlayer.stopProcessedCast();
  castingName.value = '';
  ui.showToast(t('v28.serviceStopped'));
}

// ---------------------------------------------------------------------------
// 7. Chromecast
// ---------------------------------------------------------------------------
const chromecastDevices = ref<ChromecastDeviceInfo[]>([]);
const chromecastSearched = ref(false);
const chromecastBusy = ref(false);
const chromecastConnectedName = ref('');
const chromecastVolume = ref(50);

async function searchChromecast() {
  chromecastBusy.value = true;
  chromecastSearched.value = true;
  try {
    const res = await echoPlayer.discoverChromecast();
    chromecastDevices.value = res.devices;
    if (res.error) ui.showToast(res.error, 3200);
  } finally {
    chromecastBusy.value = false;
  }
}

async function startChromecast(device: ChromecastDeviceInfo) {
  const info = currentTrackCastInfo();
  chromecastBusy.value = true;
  try {
    const res = await echoPlayer.startChromecast({
      deviceId: device.id,
      sampleRateCapHz: chromecastCapForDevice(v28.value.chromecast, device.id),
      useProcessedAudio: v28.value.chromecast.useProcessedAudio,
      format: v28.value.chromecast.format,
      ...info,
    });
    if (res.ok) {
      chromecastConnectedName.value = res.deviceName || device.name;
      chromecastVolume.value = res.volumePercent || chromecastVolume.value;
      ui.showToast(t('v28.chromecastConnected', { name: chromecastConnectedName.value }));
    } else {
      ui.showToast(res.error || t('v28.empty'), 3600);
    }
  } finally {
    chromecastBusy.value = false;
  }
}

async function stopChromecast() {
  await echoPlayer.stopChromecast();
  chromecastConnectedName.value = '';
}

async function setChromecastVolume(percent: number) {
  chromecastVolume.value = percent;
  await echoPlayer.setChromecastVolume(percent);
}

function setDeviceCap(deviceId: string, capHz: number) {
  patch({
    chromecast: {
      ...v28.value.chromecast,
      deviceSampleRateCapHz: {
        ...v28.value.chromecast.deviceSampleRateCapHz,
        [deviceId]: capHz,
      },
    },
  });
}

// ---------------------------------------------------------------------------
// 9. SACD ISO
// ---------------------------------------------------------------------------
const sacdPath = ref('');
const sacdDisc = ref<SacdDiscInfo | null>(null);
const sacdBusy = ref(false);

async function pickSacd() {
  const res = await echoPlayer.pickSacdIso();
  if (res.ok && res.path) {
    sacdPath.value = res.path;
    await listSacd();
  } else if (res.error) {
    ui.showToast(res.error, 3200);
  }
}

async function listSacd() {
  if (!sacdPath.value.trim()) return;
  sacdBusy.value = true;
  try {
    const res = await echoPlayer.listSacdTracks(sacdPath.value.trim());
    if (res.ok && res.disc) {
      sacdDisc.value = res.disc;
    } else {
      ui.showToast(res.error || t('v28.empty'), 3600);
    }
  } finally {
    sacdBusy.value = false;
  }
}

async function playSacdTrack(areaIndex: number, trackNumber: number, dst: boolean) {
  if (dst) {
    ui.showToast(t('v28.sacdDstUnsupported'), 3600);
    return;
  }
  sacdBusy.value = true;
  ui.showToast(t('v28.sacdExtracting'));
  try {
    const res = await echoPlayer.extractSacdTrack(sacdPath.value.trim(), areaIndex, trackNumber);
    if (res.ok && res.fileUri) {
      playStream(res.title || `Track ${trackNumber}`, 'SACD', sacdDisc.value?.albumTitle || 'SACD', res.fileUri, res.durationSec);
    } else {
      ui.showToast(res.error || t('v28.empty'), 3600);
    }
  } finally {
    sacdBusy.value = false;
  }
}

// ---------------------------------------------------------------------------
// 10. 耳機模擬
// ---------------------------------------------------------------------------
const autoEqCatalog = ref<AutoEqEntry[] | null>(null);
const ownQuery = ref('');
const simQuery = ref('');
const ownEntry = ref<AutoEqEntry | null>(null);
const simEntry = ref<AutoEqEntry | null>(null);
const simTarget = ref<HeadphoneTargetId>('harmanAeOe');
const simUseTarget = ref(true);

async function ensureCatalog() {
  if (!autoEqCatalog.value) {
    autoEqCatalog.value = await loadAutoEqCatalog().catch(() => []);
  }
  return autoEqCatalog.value;
}

const ownResults = computed(() =>
  autoEqCatalog.value && ownQuery.value.trim()
    ? searchAutoEqCatalog(autoEqCatalog.value, ownQuery.value, null, 12)
    : [],
);
const simResults = computed(() =>
  autoEqCatalog.value && simQuery.value.trim()
    ? searchAutoEqCatalog(autoEqCatalog.value, simQuery.value, null, 12)
    : [],
);

const targetOptions = computed<SegmentedOption<string>[]>(() => [
  { id: 'harmanAeOe', label: t('v28.targetHarmanAeOe') },
  { id: 'harmanIe', label: t('v28.targetHarmanIe') },
  { id: 'studio', label: t('v28.targetStudio') },
  { id: 'flat', label: t('v28.targetFlat') },
]);

async function applySimulation() {
  if (!ownEntry.value || (!simUseTarget.value && !simEntry.value)) {
    ui.showToast(t('v28.selectHeadphoneFirst'));
    return;
  }
  const result = computeHeadphoneSimulation({
    own: ownEntry.value,
    simulateEntry: simUseTarget.value ? null : simEntry.value,
    targetId: simUseTarget.value ? simTarget.value : null,
    limiterEnabled: v28.value.headphoneSim.limiterEnabled,
  });
  settings.applyParametricEqPreset({
    name: result.description,
    inputGainDb: result.preampDb,
    outputGainDb: 0,
    bands: result.bands.map((b) => ({ ...b })),
  });
  patch({
    headphoneSim: {
      ...v28.value.headphoneSim,
      enabled: true,
      ownHeadphoneKey: autoEqEntryKey(ownEntry.value),
      simulateKey: simUseTarget.value
        ? `target:${simTarget.value}`
        : simEntry.value
          ? autoEqEntryKey(simEntry.value)
          : '',
    },
  });
  ui.showToast(t('v28.simulationApplied'));
}

// ---------------------------------------------------------------------------
// 11. HiRes Direct
// ---------------------------------------------------------------------------
const hiresProbe = ref<HiResDirectProbe | null>(null);
const hiresBusy = ref(false);

async function probeHiRes() {
  hiresBusy.value = true;
  try {
    hiresProbe.value = await echoPlayer.probeHiResDirect();
    if (hiresProbe.value.error) ui.showToast(hiresProbe.value.error, 3200);
  } finally {
    hiresBusy.value = false;
  }
}

const hiresFormatOptions = computed<SegmentedOption<string>[]>(() => [
  { id: 'auto', label: t('v28.hiresFormatAuto') },
  { id: 'packed24', label: t('v28.hiresFormatPacked24') },
  { id: 'format824', label: t('v28.hiresFormat824') },
  { id: 'int16', label: t('v28.hiresFormat16') },
  { id: 'int32', label: t('v28.hiresFormat32') },
  { id: 'float', label: t('v28.hiresFormatFloat') },
]);

const bitPerfectOptions = computed<SegmentedOption<string>[]>(() => [
  { id: 'off', label: t('v27.bitPerfectOff') },
  { id: 'on', label: t('v27.bitPerfectOn') },
  { id: 'whenPossible', label: t('v27.bitPerfectWhenPossible') },
]);

const dsdModeOptions = computed<SegmentedOption<string>[]>(() => [
  { id: 'pcm', label: t('v28.dsdModePcm') },
  { id: 'dop', label: t('v28.dsdModeDop') },
  { id: 'native', label: t('v28.dsdModeNative') },
]);

// ---------------------------------------------------------------------------
// 12. Shoutcast
// ---------------------------------------------------------------------------
const shoutcastStations = ref<ShoutcastStation[]>([]);
const shoutcastSearched = ref(false);
const shoutcastBusy = ref(false);
const shoutcastQuery = ref('');

async function loadShoutcastTop() {
  if (!v28.value.shoutcast.apiKey) {
    ui.showToast(t('v28.shoutcastNotReady'));
    return;
  }
  shoutcastBusy.value = true;
  shoutcastSearched.value = true;
  try {
    shoutcastStations.value = await shoutcastTopStations(v28.value.shoutcast.apiKey);
  } catch (e) {
    toastError(e, t('v28.empty'));
  } finally {
    shoutcastBusy.value = false;
  }
}

async function searchShoutcast() {
  if (!v28.value.shoutcast.apiKey) {
    ui.showToast(t('v28.shoutcastNotReady'));
    return;
  }
  shoutcastBusy.value = true;
  shoutcastSearched.value = true;
  try {
    shoutcastStations.value = await shoutcastSearchStations(
      v28.value.shoutcast.apiKey,
      shoutcastQuery.value.trim(),
    );
  } catch (e) {
    toastError(e, t('v28.empty'));
  } finally {
    shoutcastBusy.value = false;
  }
}

async function playShoutcast(station: ShoutcastStation) {
  try {
    const url = await shoutcastTune(v28.value.shoutcast.apiKey, station.id);
    playStream(station.name, station.genre || 'Shoutcast', 'Shoutcast', url);
  } catch (e) {
    toastError(e, t('v28.empty'));
  }
}

onMounted(() => {
  void refreshRendererState();
});
</script>

<template>
  <div class="divide-y divide-[var(--hairline)]" data-v28-panels>
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.title') }}</div>
      <p :class="hintClass">{{ t('v28.desc') }}</p>
    </div>

    <!-- 1. OpenSubsonic -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.subsonicTitle') }}</div>
      <p :class="hintClass">{{ t('v28.subsonicDesc') }}</p>
      <label class="block">
        <span :class="labelClass">{{ t('v28.serverUrl') }}</span>
        <input
          :class="inputClass" type="url" placeholder="https://music.example.com"
          :value="v28.subsonic.serverUrl"
          @change="patch({ subsonic: { ...v28.subsonic, serverUrl: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v28.username') }}</span>
        <input
          :class="inputClass" type="text" autocomplete="username"
          :value="v28.subsonic.username"
          @change="patch({ subsonic: { ...v28.subsonic, username: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v28.password') }}</span>
        <input
          :class="inputClass" type="password" autocomplete="current-password"
          :value="v28.subsonic.password"
          @change="patch({ subsonic: { ...v28.subsonic, password: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <div class="flex flex-wrap gap-2">
        <button :class="buttonClass" :disabled="subsonicBusy" @click="subsonicTest">
          {{ t('v28.connectTest') }}
        </button>
        <button :class="ghostButtonClass" :disabled="subsonicBusy" @click="subsonicLoad('artists')">
          {{ t('v28.artists') }}
        </button>
        <button :class="ghostButtonClass" :disabled="subsonicBusy" @click="subsonicLoad('albums')">
          {{ t('v28.recentAlbums') }}
        </button>
        <button :class="ghostButtonClass" :disabled="subsonicBusy" @click="subsonicLoad('playlists')">
          {{ t('v28.playlists') }}
        </button>
      </div>
      <div class="flex gap-2">
        <input
          v-model="subsonicQuery" :class="inputClass" type="search"
          :placeholder="t('v28.searchPlaceholder')" @keyup.enter="subsonicDoSearch"
        />
        <button :class="ghostButtonClass" :disabled="subsonicBusy" @click="subsonicDoSearch">
          {{ t('v28.search') }}
        </button>
      </div>
      <p v-if="subsonicHeading" :class="labelClass">{{ subsonicHeading }}</p>
      <div v-if="subsonicSongsList.length" class="space-y-1.5">
        <button
          v-for="(song, i) in subsonicSongsList" :key="song.id" :class="rowClass"
          @click="playSongList(subsonicSongsList.map(subsonicToSong), i)"
        >
          <span class="truncate">{{ song.track ? `${song.track}. ` : '' }}{{ song.title }}</span>
          <span class="shrink-0 text-[11px] text-[var(--text-secondary)]">{{ song.artist }}</span>
        </button>
      </div>
      <div v-else-if="subsonicTab === 'artists' && subsonicArtistsList.length" class="space-y-1.5">
        <button
          v-for="artist in subsonicArtistsList" :key="artist.id" :class="rowClass"
          @click="subsonicOpenArtist(artist)"
        >
          <span class="truncate">{{ artist.name }}</span>
          <span class="shrink-0 text-[11px] text-[var(--text-secondary)]">
            {{ artist.albumCount }} {{ t('v28.albums') }}
          </span>
        </button>
      </div>
      <div v-else-if="subsonicAlbumsList.length" class="space-y-1.5">
        <button
          v-for="album in subsonicAlbumsList" :key="album.id" :class="rowClass"
          @click="subsonicOpenAlbum(album)"
        >
          <span class="truncate">{{ album.name }}</span>
          <span class="shrink-0 text-[11px] text-[var(--text-secondary)]">{{ album.artist }}</span>
        </button>
      </div>
      <div v-else-if="subsonicPlaylistsList.length" class="space-y-1.5">
        <button
          v-for="playlist in subsonicPlaylistsList" :key="playlist.id" :class="rowClass"
          @click="subsonicOpenPlaylist(playlist)"
        >
          <span class="truncate">{{ playlist.name }}</span>
          <span class="shrink-0 text-[11px] text-[var(--text-secondary)]">
            {{ playlist.songCount }} {{ t('v28.tracksUnit') }}
          </span>
        </button>
      </div>
    </div>

    <!-- 2. SMB -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.smbTitle') }}</div>
      <p :class="hintClass">{{ t('v28.smbDesc') }}</p>
      <label class="block">
        <span :class="labelClass">{{ t('v28.host') }}</span>
        <input
          :class="inputClass" type="text" placeholder="192.168.1.10"
          :value="v28.smb.host"
          @change="patch({ smb: { ...v28.smb, host: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v28.smbShare') }}</span>
        <input
          :class="inputClass" type="text"
          :value="v28.smb.share"
          @change="patch({ smb: { ...v28.smb, share: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v28.username') }}</span>
        <input
          :class="inputClass" type="text" autocomplete="username"
          :value="v28.smb.username"
          @change="patch({ smb: { ...v28.smb, username: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v28.password') }}</span>
        <input
          :class="inputClass" type="password" autocomplete="current-password"
          :value="v28.smb.password"
          @change="patch({ smb: { ...v28.smb, password: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v28.smbDomain') }}</span>
        <input
          :class="inputClass" type="text"
          :value="v28.smb.domain"
          @change="patch({ smb: { ...v28.smb, domain: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <div class="flex flex-wrap gap-2">
        <button :class="buttonClass" :disabled="smbBrowser.busy" @click="browseSmb(v28.smb.startPath)">
          {{ t('v28.browse') }}
        </button>
        <button
          v-if="smbBrowser.path" :class="ghostButtonClass"
          @click="browseSmb(parentRemotePath(smbBrowser.path))"
        >
          {{ t('v28.back') }}
        </button>
      </div>
      <p v-if="smbBrowser.path" :class="hintClass">/{{ smbBrowser.path }}</p>
      <div v-if="smbBrowser.entries.length" class="space-y-1.5">
        <button
          v-for="entry in smbBrowser.entries" :key="entry.path" :class="rowClass"
          @click="remoteEntryClick('smb', entry)"
        >
          <span class="truncate">{{ entry.isDirectory ? '📁 ' : '' }}{{ entry.name }}</span>
        </button>
      </div>
    </div>

    <!-- 3. FTP -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.ftpTitle') }}</div>
      <p :class="hintClass">{{ t('v28.ftpDesc') }}</p>
      <label class="block">
        <span :class="labelClass">{{ t('v28.host') }}</span>
        <input
          :class="inputClass" type="text" placeholder="ftp.example.com"
          :value="v28.ftp.host"
          @change="patch({ ftp: { ...v28.ftp, host: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v28.port') }}</span>
        <input
          :class="inputClass" type="number" min="1" max="65535"
          :value="v28.ftp.port"
          @change="patch({ ftp: { ...v28.ftp, port: Number(($event.target as HTMLInputElement).value) } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v28.username') }}</span>
        <input
          :class="inputClass" type="text" autocomplete="username"
          :value="v28.ftp.username"
          @change="patch({ ftp: { ...v28.ftp, username: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v28.password') }}</span>
        <input
          :class="inputClass" type="password" autocomplete="current-password"
          :value="v28.ftp.password"
          @change="patch({ ftp: { ...v28.ftp, password: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span :class="labelClass">{{ t('v28.ftpPassive') }}</span>
        <input
          type="checkbox" class="ios-switch shrink-0" :checked="v28.ftp.passive"
          @change="patch({ ftp: { ...v28.ftp, passive: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span :class="labelClass">{{ t('v28.ftpSecure') }}</span>
        <input
          type="checkbox" class="ios-switch shrink-0" :checked="v28.ftp.secure"
          @change="patch({ ftp: { ...v28.ftp, secure: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <div class="flex flex-wrap gap-2">
        <button :class="buttonClass" :disabled="ftpBrowser.busy" @click="browseFtp(v28.ftp.startPath)">
          {{ t('v28.browse') }}
        </button>
        <button
          v-if="ftpBrowser.path" :class="ghostButtonClass"
          @click="browseFtp(parentRemotePath(ftpBrowser.path))"
        >
          {{ t('v28.back') }}
        </button>
      </div>
      <p v-if="ftpBrowser.path" :class="hintClass">/{{ ftpBrowser.path }}</p>
      <div v-if="ftpBrowser.entries.length" class="space-y-1.5">
        <button
          v-for="entry in ftpBrowser.entries" :key="entry.path" :class="rowClass"
          @click="remoteEntryClick('ftp', entry)"
        >
          <span class="truncate">{{ entry.isDirectory ? '📁 ' : '' }}{{ entry.name }}</span>
        </button>
      </div>
    </div>

    <!-- 4. Dropbox -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.dropboxTitle') }}</div>
      <p :class="hintClass">{{ t('v28.dropboxDesc') }}</p>
      <label class="block">
        <span :class="labelClass">{{ t('v28.dropboxAppKey') }}</span>
        <input
          :class="inputClass" type="text"
          :value="v28.dropbox.appKey"
          @change="patch({ dropbox: { ...v28.dropbox, appKey: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <p v-if="v28.dropbox.accountName" :class="hintClass">
        {{ t('v28.dropboxConnectedAs', { name: v28.dropbox.accountName }) }}
      </p>
      <div class="flex flex-wrap gap-2">
        <button :class="ghostButtonClass" @click="openDropboxAuthorize">
          {{ t('v28.dropboxAuthorize') }}
        </button>
      </div>
      <label class="block">
        <span :class="labelClass">{{ t('v28.dropboxCode') }}</span>
        <input v-model="dropboxCode" :class="inputClass" type="text" />
      </label>
      <div class="flex flex-wrap gap-2">
        <button :class="buttonClass" @click="exchangeDropboxCode">
          {{ t('v28.dropboxExchange') }}
        </button>
        <button :class="ghostButtonClass" :disabled="dropboxBrowser.busy" @click="browseDropbox('')">
          {{ t('v28.browse') }}
        </button>
        <button
          v-if="dropboxBrowser.path" :class="ghostButtonClass"
          @click="browseDropbox(parentRemotePath(dropboxBrowser.path))"
        >
          {{ t('v28.back') }}
        </button>
      </div>
      <div v-if="dropboxBrowser.entries.length" class="space-y-1.5">
        <button
          v-for="entry in dropboxBrowser.entries" :key="entry.path" :class="rowClass"
          @click="remoteEntryClick('dropbox', entry)"
        >
          <span class="truncate">{{ entry.isDirectory ? '📁 ' : '' }}{{ entry.name }}</span>
        </button>
      </div>
    </div>

    <!-- 5. UPnP renderer / server -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.upnpRendererTitle') }}</div>
      <p :class="hintClass">{{ t('v28.upnpRendererDesc') }}</p>
      <label class="block">
        <span :class="labelClass">{{ t('v28.serviceName') }}</span>
        <input
          :class="inputClass" type="text"
          :value="v28.upnpRenderer.serviceName"
          @change="patch({ upnpRenderer: { ...v28.upnpRenderer, serviceName: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span :class="labelClass">{{ t('v28.autoStart') }}</span>
        <input
          type="checkbox" class="ios-switch shrink-0" :checked="v28.upnpRenderer.autoStart"
          @change="patch({ upnpRenderer: { ...v28.upnpRenderer, autoStart: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span :class="labelClass">{{ t('v28.shareLibrary') }}</span>
        <input
          type="checkbox" class="ios-switch shrink-0" :checked="v28.upnpRenderer.shareLibrary"
          @change="patch({ upnpRenderer: { ...v28.upnpRenderer, shareLibrary: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <div class="flex flex-wrap gap-2">
        <button
          v-if="!rendererState?.running" :class="buttonClass" :disabled="rendererBusy"
          @click="startRenderer"
        >
          {{ t('v28.startService') }}
        </button>
        <button v-else :class="ghostButtonClass" :disabled="rendererBusy" @click="stopRenderer">
          {{ t('v28.stopService') }}
        </button>
      </div>
      <p v-if="rendererState?.running" :class="hintClass">
        {{ t('v28.serviceRunning', { name: rendererState.serviceName }) }}
        <template v-if="rendererState.libraryTrackCount">
          · {{ rendererState.libraryTrackCount }} {{ t('v28.tracksUnit') }}
        </template>
      </p>
    </div>

    <!-- 6. 處理後音訊投放 -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.processedCastTitle') }}</div>
      <p :class="hintClass">{{ t('v28.processedCastDesc') }}</p>
      <div>
        <span :class="labelClass">{{ t('v28.castSourceMode') }}</span>
        <SegmentedControl
          :model-value="v28.processedCast.sourceMode"
          :options="[
            { id: 'processed', label: t('v28.castProcessed') },
            { id: 'original', label: t('v28.castOriginal') },
          ]"
          @update:model-value="patch({ processedCast: { ...v28.processedCast, sourceMode: $event as 'processed' | 'original' } })"
        />
      </div>
      <div
        :class="v28.processedCast.sourceMode === 'original' ? 'opacity-50 pointer-events-none' : ''"
        :aria-disabled="v28.processedCast.sourceMode === 'original'"
      >
        <span :class="labelClass">{{ t('v28.castFormat') }}</span>
        <SegmentedControl
          :model-value="v28.processedCast.format"
          :options="[
            { id: 'wav', label: 'WAV' },
            { id: 'flac', label: 'FLAC' },
          ]"
          @update:model-value="patch({ processedCast: { ...v28.processedCast, format: $event as 'wav' | 'flac' } })"
        />
      </div>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span :class="labelClass">{{ t('v28.forceDsdAsPcm') }}</span>
        <input
          type="checkbox" class="ios-switch shrink-0" :checked="v28.processedCast.forceDsdAsPcm"
          @change="patch({ processedCast: { ...v28.processedCast, forceDsdAsPcm: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <label class="block">
        <span :class="labelClass">{{ t('v28.sampleRateCap') }}</span>
        <select
          :class="selectClass" :value="v28.processedCast.sampleRateCapHz"
          @change="patch({ processedCast: { ...v28.processedCast, sampleRateCapHz: Number(($event.target as HTMLSelectElement).value) } })"
        >
          <option v-for="hz in CAST_SAMPLE_RATE_CAPS" :key="hz" :value="hz">
            {{ hz === 0 ? t('v28.noCap') : `${hz / 1000} kHz` }}
          </option>
        </select>
      </label>
      <div class="flex flex-wrap gap-2">
        <button :class="buttonClass" :disabled="castBusy" @click="searchCastRenderers">
          {{ t('v28.searchRenderers') }}
        </button>
        <button v-if="castingName" :class="ghostButtonClass" @click="stopProcessedCast">
          {{ t('v28.stopCast') }}
        </button>
      </div>
      <p v-if="castSearched && !castBusy && !castRenderers.length" :class="hintClass">
        {{ t('v28.noDevicesHint') }}
      </p>
      <div v-if="castRenderers.length" class="space-y-1.5">
        <button
          v-for="renderer in castRenderers" :key="renderer.id" :class="rowClass"
          :disabled="castBusy" @click="castToRenderer(renderer)"
        >
          <span class="truncate">{{ t('v28.castTo', { name: renderer.name }) }}</span>
        </button>
      </div>
    </div>

    <!-- 7. Chromecast -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.chromecastTitle') }}</div>
      <p :class="hintClass">{{ t('v28.chromecastDesc') }}</p>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span :class="labelClass">{{ t('v28.useProcessedAudio') }}</span>
        <input
          type="checkbox" class="ios-switch shrink-0" :checked="v28.chromecast.useProcessedAudio"
          @change="patch({ chromecast: { ...v28.chromecast, useProcessedAudio: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <div>
        <span :class="labelClass">{{ t('v28.castFormat') }}</span>
        <SegmentedControl
          :model-value="v28.chromecast.format"
          :options="[
            { id: 'wav', label: 'WAV' },
            { id: 'flac', label: 'FLAC' },
          ]"
          @update:model-value="patch({ chromecast: { ...v28.chromecast, format: $event as 'wav' | 'flac' } })"
        />
      </div>
      <div class="flex flex-wrap gap-2">
        <button :class="buttonClass" :disabled="chromecastBusy" @click="searchChromecast">
          {{ t('v28.searchChromecast') }}
        </button>
        <button v-if="chromecastConnectedName" :class="ghostButtonClass" @click="stopChromecast">
          {{ t('v28.stopCast') }}
        </button>
      </div>
      <p v-if="chromecastSearched && !chromecastBusy && !chromecastDevices.length" :class="hintClass">
        {{ t('v28.noDevicesHint') }}
      </p>
      <div v-if="chromecastDevices.length" class="space-y-1.5">
        <div v-for="device in chromecastDevices" :key="device.id" :class="rowClass">
          <button class="min-w-0 flex-1 truncate text-left" @click="startChromecast(device)">
            {{ device.name }}
            <span v-if="device.modelName" class="text-[11px] text-[var(--text-secondary)]">
              {{ device.modelName }}
            </span>
          </button>
          <select
            class="shrink-0 rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-[12px] outline-none"
            :value="chromecastCapForDevice(v28.chromecast, device.id)"
            @change="setDeviceCap(device.id, Number(($event.target as HTMLSelectElement).value))"
          >
            <option :value="48000">{{ t('v28.cap48') }}</option>
            <option :value="96000">{{ t('v28.cap96') }}</option>
          </select>
        </div>
      </div>
      <label v-if="chromecastConnectedName" class="block">
        <span :class="labelClass">{{ t('v28.chromecastVolume') }} {{ chromecastVolume }}%</span>
        <input
          type="range" min="0" max="100" class="w-full" :value="chromecastVolume"
          @input="setChromecastVolume(Number(($event.target as HTMLInputElement).value))"
        />
      </label>
    </div>

    <!-- 8. DSD / DoP -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.dsdTitle') }}</div>
      <p :class="hintClass">{{ t('v28.dsdDesc') }}</p>
      <SegmentedControl
        :model-value="v28.dsd.mode" :options="dsdModeOptions"
        @update:model-value="patch({ dsd: { mode: $event as 'pcm' | 'dop' | 'native' } })"
      />
    </div>

    <!-- 9. SACD ISO -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.sacdTitle') }}</div>
      <p :class="hintClass">{{ t('v28.sacdDesc') }}</p>
      <label class="block">
        <span :class="labelClass">{{ t('v28.sacdPath') }}</span>
        <input v-model="sacdPath" :class="inputClass" type="text" placeholder="/storage/emulated/0/Music/disc.iso" />
      </label>
      <div class="flex flex-wrap gap-2">
        <button :class="buttonClass" :disabled="sacdBusy" @click="pickSacd">
          {{ t('v28.sacdPick') }}
        </button>
        <button :class="ghostButtonClass" :disabled="sacdBusy || !sacdPath" @click="listSacd">
          {{ t('v28.sacdList') }}
        </button>
      </div>
      <template v-if="sacdDisc">
        <p :class="labelClass">{{ sacdDisc.albumTitle || 'SACD' }}</p>
        <div class="space-y-1.5">
          <button
            v-for="track in sacdDisc.tracks"
            :key="`${track.areaIndex}-${track.trackNumber}`"
            :class="rowClass" :disabled="sacdBusy"
            @click="playSacdTrack(track.areaIndex, track.trackNumber, track.dst)"
          >
            <span class="truncate">
              {{ track.trackNumber }}. {{ track.title || `Track ${track.trackNumber}` }}
              <span v-if="track.dst" class="text-[11px] text-amber-500">DST</span>
            </span>
            <span class="shrink-0 text-[11px] text-[var(--text-secondary)]">
              {{ track.channels }}ch
            </span>
          </button>
        </div>
      </template>
    </div>

    <!-- 10. 耳機模擬 -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.headphoneSimTitle') }}</div>
      <p :class="hintClass">{{ t('v28.headphoneSimDesc') }}</p>
      <label class="block">
        <span :class="labelClass">{{ t('v28.ownHeadphone') }}</span>
        <input
          v-model="ownQuery" :class="inputClass" type="search"
          :placeholder="t('v28.search')" @focus="ensureCatalog"
        />
      </label>
      <p v-if="ownEntry" :class="hintClass">{{ ownEntry.brand }} {{ ownEntry.model }}</p>
      <div v-if="ownResults.length" class="space-y-1.5">
        <button
          v-for="entry in ownResults" :key="autoEqEntryKey(entry)" :class="rowClass"
          @click="ownEntry = entry; ownQuery = ''"
        >
          <span class="truncate">{{ entry.brand }} {{ entry.model }}</span>
          <span class="shrink-0 text-[11px] text-[var(--text-secondary)]">{{ entry.type }}</span>
        </button>
      </div>
      <div>
        <span :class="labelClass">{{ t('v28.simulateTarget') }}</span>
        <SegmentedControl
          :model-value="simUseTarget ? 'target' : 'headphone'"
          :options="[
            { id: 'target', label: t('v28.simulateTarget') },
            { id: 'headphone', label: t('v28.simulateHeadphone') },
          ]"
          @update:model-value="simUseTarget = $event === 'target'"
        />
      </div>
      <SegmentedControl
        v-if="simUseTarget" :model-value="simTarget" :options="targetOptions"
        @update:model-value="simTarget = $event as HeadphoneTargetId"
      />
      <template v-else>
        <input
          v-model="simQuery" :class="inputClass" type="search"
          :placeholder="t('v28.search')" @focus="ensureCatalog"
        />
        <p v-if="simEntry" :class="hintClass">{{ simEntry.brand }} {{ simEntry.model }}</p>
        <div v-if="simResults.length" class="space-y-1.5">
          <button
            v-for="entry in simResults" :key="autoEqEntryKey(entry)" :class="rowClass"
            @click="simEntry = entry; simQuery = ''"
          >
            <span class="truncate">{{ entry.brand }} {{ entry.model }}</span>
            <span class="shrink-0 text-[11px] text-[var(--text-secondary)]">{{ entry.type }}</span>
          </button>
        </div>
      </template>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span :class="labelClass">{{ t('v28.limiter') }}</span>
        <input
          type="checkbox" class="ios-switch shrink-0" :checked="v28.headphoneSim.limiterEnabled"
          @change="patch({ headphoneSim: { ...v28.headphoneSim, limiterEnabled: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <button :class="buttonClass" @click="applySimulation">
        {{ t('v28.applySimulation') }}
      </button>
    </div>

    <!-- 11. HiRes Direct -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.hiresDirectTitle') }}</div>
      <p :class="hintClass">{{ t('v28.hiresDirectDesc') }}</p>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span :class="labelClass">{{ t('v28.hiresEnable') }}</span>
        <input
          type="checkbox" class="ios-switch shrink-0" :checked="v28.hiresDirect.enabled"
          @change="patch({ hiresDirect: { ...v28.hiresDirect, enabled: ($event.target as HTMLInputElement).checked } })"
        />
      </label>
      <div
        :class="!v28.hiresDirect.enabled ? 'opacity-50 pointer-events-none' : ''"
        :aria-disabled="!v28.hiresDirect.enabled"
      >
        <span :class="labelClass">{{ t('v28.hiresFormat') }}</span>
        <SegmentedControl
          :model-value="v28.hiresDirect.format" :options="hiresFormatOptions"
          @update:model-value="patch({ hiresDirect: { ...v28.hiresDirect, format: $event as V28Settings['hiresDirect']['format'] } })"
        />
      </div>
      <div
        :class="!v28.hiresDirect.enabled ? 'opacity-50 pointer-events-none' : ''"
        :aria-disabled="!v28.hiresDirect.enabled"
      >
        <span :class="labelClass">{{ t('v28.hiresBitPerfect') }}</span>
        <SegmentedControl
          :model-value="v28.hiresDirect.bitPerfectMode" :options="bitPerfectOptions"
          @update:model-value="patch({ hiresDirect: { ...v28.hiresDirect, bitPerfectMode: $event as V28Settings['hiresDirect']['bitPerfectMode'] } })"
        />
      </div>
      <label
        class="block"
        :class="!v28.hiresDirect.enabled ? 'opacity-50' : ''"
      >
        <span :class="labelClass">{{ t('v28.hiresBuffer') }}</span>
        <select
          :class="selectClass" :value="v28.hiresDirect.bufferBytes"
          :disabled="!v28.hiresDirect.enabled"
          @change="patch({ hiresDirect: { ...v28.hiresDirect, bufferBytes: Number(($event.target as HTMLSelectElement).value) } })"
        >
          <option v-for="bytes in HIRES_BUFFER_OPTIONS" :key="bytes" :value="bytes">
            {{ bytes === 0 ? t('v28.hiresFormatAuto') : `${bytes / 1024} KB` }}
          </option>
        </select>
      </label>
      <button :class="ghostButtonClass" :disabled="hiresBusy" @click="probeHiRes">
        {{ t('v28.hiresProbe') }}
      </button>
      <template v-if="hiresProbe">
        <p :class="hintClass">{{ hiresProbe.brand }} {{ hiresProbe.model }}</p>
        <p v-if="hiresProbe.supportedRates.length" :class="hintClass">
          {{
            t('v28.hiresSupported', {
              rates: hiresProbe.supportedRates.map((r) => `${r / 1000}kHz`).join(' / '),
            })
          }}
        </p>
        <p v-else class="text-[11px] text-amber-500 leading-relaxed">
          {{ t('v28.hiresUnsupported') }}
        </p>
      </template>
    </div>

    <!-- 12. Shoutcast -->
    <div :class="sectionClass">
      <div :class="titleClass">{{ t('v28.shoutcastTitle') }}</div>
      <p :class="hintClass">{{ t('v28.shoutcastDesc') }}</p>
      <label class="block">
        <span :class="labelClass">{{ t('v28.shoutcastApiKey') }}</span>
        <input
          :class="inputClass" type="text"
          :value="v28.shoutcast.apiKey"
          @change="patch({ shoutcast: { apiKey: ($event.target as HTMLInputElement).value } })"
        />
      </label>
      <div class="flex flex-wrap gap-2">
        <button :class="buttonClass" :disabled="shoutcastBusy" @click="loadShoutcastTop">
          {{ t('v28.shoutcastTop') }}
        </button>
      </div>
      <div class="flex gap-2">
        <input
          v-model="shoutcastQuery" :class="inputClass" type="search"
          :placeholder="t('v28.search')" @keyup.enter="searchShoutcast"
        />
        <button :class="ghostButtonClass" :disabled="shoutcastBusy" @click="searchShoutcast">
          {{ t('v28.search') }}
        </button>
      </div>
      <p v-if="shoutcastSearched && !shoutcastBusy && !shoutcastStations.length" :class="hintClass">
        {{ t('v28.emptyHint') }}
      </p>
      <div v-if="shoutcastStations.length" class="space-y-1.5">
        <button
          v-for="station in shoutcastStations" :key="station.id" :class="rowClass"
          @click="playShoutcast(station)"
        >
          <span class="truncate">{{ station.name }}</span>
          <span class="shrink-0 text-[11px] text-[var(--text-secondary)]">
            {{ station.genre }}<template v-if="station.bitRateKbps"> · {{ station.bitRateKbps }}k</template>
          </span>
        </button>
      </div>
    </div>
  </div>
</template>
