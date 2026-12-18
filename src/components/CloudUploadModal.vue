<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconCloudUpload from '@iconify/icons-tabler/cloud-upload';
import iconUpload from '@iconify/icons-tabler/upload';
import iconFolder from '@iconify/icons-tabler/folder';
import iconSearch from '@iconify/icons-tabler/search';
import iconDeviceMobile from '@iconify/icons-tabler/device-mobile';
import iconCheck from '@iconify/icons-tabler/check';
import iconX from '@iconify/icons-tabler/x';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconBolt from '@iconify/icons-tabler/bolt';
import iconMusic from '@iconify/icons-tabler/music';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconTrash from '@iconify/icons-tabler/trash';
import { echoSystem, type LocalAudioTrackInfo } from '@/native/echoSystem';
import { isNativeAppRuntime } from '@/platform/runtime';
import { kugouApi } from '@/services/kugou/kugouEngine';
import {
  formatCloudFileSize,
  songToManualMatch,
  useCloudUploadStore,
  validateCloudUploadCandidate,
  type CloudManualMatchInfo,
} from '@/services/cloud/cloudUploadStore';
import { useUiStore } from '@/stores/ui';
import type { Song } from '@/types/music';

const props = withDefaults(
  defineProps<{
    open: boolean;
    variant?: 'desktop' | 'mobile';
    initialTab?: 'choose' | 'queue';
  }>(),
  {
    variant: 'desktop',
    initialTab: 'choose',
  },
);

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const uploadStore = useCloudUploadStore();
const ui = useUiStore();

const panelMode = ref<'choose' | 'match' | 'local-library' | 'queue'>('choose');
const fileInputRef = ref<HTMLInputElement | null>(null);
const folderInputRef = ref<HTMLInputElement | null>(null);
const matchFileInputRef = ref<HTMLInputElement | null>(null);
const dropActive = ref(false);

// Manual Match Upload state
const matchNativePath = ref('');
const matchWebFile = ref<File | null>(null);
const matchFileName = ref('');
const matchQuery = ref('');
const matchSearching = ref(false);
const matchCandidates = ref<Song[]>([]);
const selectedMatch = ref<CloudManualMatchInfo | null>(null);

// Mobile / Local Library picker state
const localLoading = ref(false);
const localTracks = ref<LocalAudioTrackInfo[]>([]);
const localFilter = ref('');
const selectedLocalUris = ref<Set<string>>(new Set());

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      panelMode.value = props.initialTab === 'queue' && uploadStore.tasks.length > 0 ? 'queue' : 'choose';
    }
  },
);

const filteredLocalTracks = computed(() => {
  const kw = localFilter.value.trim().toLowerCase();
  if (!kw) return localTracks.value;
  return localTracks.value.filter(
    (t) =>
      t.title.toLowerCase().includes(kw) ||
      t.artist.toLowerCase().includes(kw) ||
      t.fileName.toLowerCase().includes(kw),
  );
});

async function handleUploadSongsClick() {
  echoSystem.haptic('light');
  if (isNativeAppRuntime()) {
    const picked = await echoSystem.pickLocalAudioFiles();
    if (picked.cancelled || !picked.paths.length) return;
    const count = uploadStore.enqueueNativePaths(picked.paths);
    if (count > 0) {
      ui.showToast(`已將 ${count} 首歌曲加入雲端硬碟上傳佇列`);
      panelMode.value = 'queue';
    }
    return;
  }
  fileInputRef.value?.click();
}

async function handleUploadFolderClick() {
  echoSystem.haptic('light');
  if (isNativeAppRuntime()) {
    const picked = await echoSystem.pickLocalAudioFolder();
    const target = picked.path || picked.treeUri || '';
    if (picked.cancelled || !target) return;
    ui.showToast('正在掃描資料夾內音訊檔案…');
    try {
      const scanned = await echoSystem.scanUploadFolderPaths(target);
      if (!scanned.paths.length) {
        ui.showToast(
          scanned.skippedTooLarge > 0
            ? `資料夾內音訊均超過 100MB 限制（跳過 ${scanned.skippedTooLarge} 個）`
            : '該資料夾內未找到可上傳音訊（MP3/FLAC/WAV/M4A 等）',
        );
        return;
      }
      const count = uploadStore.enqueueNativePaths(scanned.paths);
      const skipHint = scanned.skippedTooLarge > 0 ? `，已跳過 ${scanned.skippedTooLarge} 個超 100MB 檔案` : '';
      ui.showToast(`已加入 ${count} 首資料夾音訊至上傳佇列${skipHint}`);
      panelMode.value = 'queue';
    } catch (err: any) {
      ui.showToast(err?.message || '掃描資料夾失敗');
    }
    return;
  }
  folderInputRef.value?.click();
}

function handleWebFilesSelected(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const list = Array.from(input.files || []);
  input.value = '';
  if (!list.length) return;
  enqueueDroppedOrPickedFiles(list);
}

function enqueueDroppedOrPickedFiles(list: File[]) {
  if (!list.length) return;
  const { added, rejected } = uploadStore.enqueueWebFiles(list);
  if (added > 0) {
    const skipText = rejected.length ? `（跳過 ${rejected.length} 個不相容/超限檔案）` : '';
    ui.showToast(`已新增 ${added} 首到上傳佇列${skipText}`);
    panelMode.value = 'queue';
  } else if (rejected.length) {
    ui.showToast(rejected[0].reason);
  }
}

function handleDropZoneOver(ev: DragEvent) {
  ev.preventDefault();
  dropActive.value = true;
}

function handleDropZoneLeave() {
  dropActive.value = false;
}

function handleDropZoneDrop(ev: DragEvent) {
  ev.preventDefault();
  dropActive.value = false;
  const files = Array.from(ev.dataTransfer?.files || []);
  if (!files.length) return;
  enqueueDroppedOrPickedFiles(files);
}

async function openMatchUploadMode() {
  echoSystem.haptic('light');
  matchNativePath.value = '';
  matchWebFile.value = null;
  matchFileName.value = '';
  matchQuery.value = '';
  matchCandidates.value = [];
  selectedMatch.value = null;
  panelMode.value = 'match';
}

async function pickMatchAudioFile() {
  if (isNativeAppRuntime()) {
    const picked = await echoSystem.pickLocalAudioFiles();
    if (picked.cancelled || !picked.paths.length) return;
    const first = picked.paths[0];
    matchNativePath.value = first;
    matchWebFile.value = null;
    try {
      const probe = await echoSystem.probeUploadAudioFile(first);
      if (!probe.supported) {
        ui.showToast(`不支援的格式 .${probe.ext}`);
        matchNativePath.value = '';
        return;
      }
      if (probe.tooLarge) {
        ui.showToast('單檔案超過 100MB 雲端硬碟上限');
        matchNativePath.value = '';
        return;
      }
      matchFileName.value = probe.fileName;
      matchQuery.value = [probe.artist, probe.title].filter(Boolean).join(' ') || probe.fileName.replace(/\.[^.]+$/, '');
      void runMatchCatalogSearch();
    } catch {
      const base = first.split(/[\\/]/).pop() || 'audio.mp3';
      matchFileName.value = base;
      matchQuery.value = base.replace(/\.[^.]+$/, '');
      void runMatchCatalogSearch();
    }
    return;
  }
  matchFileInputRef.value?.click();
}

function handleMatchWebFileSelected(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const check = validateCloudUploadCandidate(file.name, file.size);
  if (!check.valid) {
    ui.showToast(check.reason || '不支援的檔案');
    return;
  }
  matchWebFile.value = file;
  matchNativePath.value = '';
  matchFileName.value = file.name;
  matchQuery.value = file.name.replace(/\.[^.]+$/, '');
  void runMatchCatalogSearch();
}

async function runMatchCatalogSearch() {
  const kw = matchQuery.value.trim();
  if (!kw) return;
  matchSearching.value = true;
  try {
    const res = await kugouApi.searchSongs(kw, 1, 15);
    matchCandidates.value = res.songs || [];
  } catch {
    matchCandidates.value = [];
  } finally {
    matchSearching.value = false;
  }
}

function selectMatchSong(song: Song) {
  selectedMatch.value = songToManualMatch(song);
}

function submitManualMatchUpload() {
  if (!matchNativePath.value && !matchWebFile.value) {
    ui.showToast('請先選擇需要上傳的本地音訊檔案');
    return;
  }
  const match = selectedMatch.value || undefined;
  if (matchNativePath.value) {
    uploadStore.enqueueNativePaths([matchNativePath.value], {
      manualMatch: match,
      hints: {
        [matchNativePath.value]: { fileName: matchFileName.value },
      },
    });
  } else if (matchWebFile.value) {
    uploadStore.enqueueWebFiles([matchWebFile.value], { manualMatch: match });
  }
  ui.showToast(match ? `已繫結「${match.trackName}」並開始上傳` : '已加入上傳佇列');
  panelMode.value = 'queue';
}

async function openLocalLibraryPicker() {
  echoSystem.haptic('light');
  panelMode.value = 'local-library';
  selectedLocalUris.value = new Set();
  if (localTracks.value.length > 0) return;
  localLoading.value = true;
  try {
    const granted = await echoSystem.checkLocalAudioPermission();
    if (!granted) {
      await echoSystem.requestLocalAudioPermission();
    }
    const res = await echoSystem.scanLocalAudio({ minDurationSec: 5, limit: 300, excludeRecordings: true });
    localTracks.value = (res.tracks || []).filter((t) => {
      const check = validateCloudUploadCandidate(t.fileName || `${t.title}.${t.format}`, t.sizeBytes || 1);
      return check.valid;
    });
  } catch {
    localTracks.value = [];
  } finally {
    localLoading.value = false;
  }
}

function toggleLocalTrack(uri: string) {
  const next = new Set(selectedLocalUris.value);
  if (next.has(uri)) next.delete(uri);
  else next.add(uri);
  selectedLocalUris.value = next;
}

function submitSelectedLocalTracks() {
  const uris = Array.from(selectedLocalUris.value);
  if (!uris.length) return;
  const hints: Record<string, { fileName?: string; title?: string; artist?: string; sizeBytes?: number }> = {};
  for (const t of localTracks.value) {
    const key = t.relativePath && props.variant === 'desktop' ? t.relativePath : t.contentUri;
    if (selectedLocalUris.value.has(key)) {
      hints[key] = {
        fileName: t.fileName,
        title: t.title,
        artist: t.artist,
        sizeBytes: t.sizeBytes,
      };
    }
  }
  uploadStore.enqueueNativePaths(uris, { hints });
  ui.showToast(`已將 ${uris.length} 首本地音樂加入雲端硬碟上傳佇列`);
  panelMode.value = 'queue';
}
</script>

<template>
  <Teleport to="body">
    <Transition name="cloud-modal-fade" appear>
      <div
        v-if="open"
        class="cloud-upload-backdrop"
        :class="variant === 'mobile' ? 'is-mobile' : 'is-desktop'"
        data-cloud-upload-modal
        @click.self="emit('close')"
      >
        <div
          class="cloud-upload-dialog"
          :class="variant === 'mobile' ? 'is-mobile' : 'is-desktop'"
          role="dialog"
          aria-modal="true"
          aria-label="上傳到雲端硬碟"
        >
          <!-- Hidden file inputs for Web / Browser preview fallback -->
          <input
            ref="fileInputRef"
            type="file"
            multiple
            accept="audio/*,.mp3,.flac,.wav,.m4a,.aac,.ogg,.ape,.wma,.opus"
            class="hidden"
            @change="handleWebFilesSelected"
          />
          <input
            ref="folderInputRef"
            type="file"
            multiple
            webkitdirectory
            class="hidden"
            @change="handleWebFilesSelected"
          />
          <input
            ref="matchFileInputRef"
            type="file"
            accept="audio/*,.mp3,.flac,.wav,.m4a,.aac,.ogg,.ape,.wma,.opus"
            class="hidden"
            @change="handleMatchWebFileSelected"
          />

          <!-- Top Grabber for Mobile Sheet -->
          <div v-if="variant === 'mobile'" class="flex justify-center pt-2 pb-1">
            <span class="w-9 h-1 rounded-full bg-[var(--text-tertiary)]/35" />
          </div>

          <!-- Header -->
          <header class="cloud-upload-header">
            <div class="flex items-center gap-2.5 min-w-0">
              <button
                v-if="panelMode === 'match' || panelMode === 'local-library'"
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-primary)] flex items-center justify-center cursor-pointer shrink-0"
                aria-label="返回"
                @click="panelMode = 'choose'"
              >
                <Icon :icon="iconChevronLeft" class="w-4.5 h-4.5" />
              </button>
              <span class="cloud-header-badge">
                <Icon :icon="iconCloudUpload" class="w-4.5 h-4.5" />
              </span>
              <div class="min-w-0">
                <h2 class="text-[16.5px] font-bold text-[var(--text-primary)] m-0 leading-tight truncate tracking-tight">
                  {{
                    panelMode === 'match'
                      ? '匹配上傳'
                      : panelMode === 'local-library'
                        ? '從本機曲庫挑選'
                        : '上傳到雲端硬碟'
                  }}
                </h2>
                <p class="text-[11.5px] text-[var(--text-secondary)] m-0 mt-0.5 truncate">
                  雲端秒傳 · 流式分片 · 單檔案 ≤ 100MB
                </p>
              </div>
            </div>

            <button
              type="button"
              class="w-8 h-8 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer shrink-0 am-tap"
              aria-label="關閉"
              @click="emit('close')"
            >
              <Icon :icon="iconX" class="w-4 h-4" />
            </button>
          </header>

          <!-- Mode Switcher Pills when queue has tasks -->
          <div v-if="uploadStore.tasks.length > 0 && (panelMode === 'choose' || panelMode === 'queue')" class="px-5 pb-3">
            <div class="inline-flex p-0.5 rounded-[11px] bg-[var(--bg-subtle)] border border-[var(--hairline)]">
              <button
                type="button"
                class="h-7 px-3.5 rounded-[9px] text-[12px] font-semibold border-0 cursor-pointer transition-all"
                :class="
                  panelMode === 'choose'
                    ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-xs'
                    : 'bg-transparent text-[var(--text-secondary)]'
                "
                @click="panelMode = 'choose'"
              >
                上傳方式
              </button>
              <button
                type="button"
                class="h-7 px-3.5 rounded-[9px] text-[12px] font-semibold border-0 cursor-pointer transition-all flex items-center gap-1.5"
                :class="
                  panelMode === 'queue'
                    ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-xs'
                    : 'bg-transparent text-[var(--text-secondary)]'
                "
                @click="panelMode = 'queue'"
              >
                <span>傳輸佇列</span>
                <span
                  class="px-1.5 py-0.2 rounded-full text-[10.5px] tabular-nums font-bold"
                  :class="
                    uploadStore.activeCount > 0
                      ? 'am-accent-bg text-[var(--accent-fg)]'
                      : 'bg-[var(--hairline)] text-[var(--text-secondary)]'
                  "
                >
                  {{ uploadStore.tasks.length }}
                </span>
              </button>
            </div>
          </div>

          <!-- BODY: Native Miyin Apple Grouped Inset List -->
          <Transition name="cloud-panel-swap" mode="out-in">
          <div v-if="panelMode === 'choose'" key="choose" class="cloud-upload-body space-y-3">
            <!-- PC-Only Sleek Drag-and-Drop Dropzone -->
            <div
              v-if="variant === 'desktop'"
              class="cloud-dropzone"
              :class="{ 'is-active': dropActive }"
              data-cloud-desktop-dropzone
              @click="handleUploadSongsClick"
              @dragover="handleDropZoneOver"
              @dragleave="handleDropZoneLeave"
              @drop="handleDropZoneDrop"
            >
              <span class="cloud-dropzone-icon">
                <Icon :icon="iconCloudUpload" class="w-5 h-5" />
              </span>
              <div class="min-w-0 flex-1 text-left">
                <div class="text-[13.5px] font-semibold text-[var(--text-primary)] leading-snug">
                  拖入音訊檔案至此，或點擊快速選擇
                </div>
                <div class="text-[11.5px] text-[var(--text-secondary)] mt-0.5 truncate">
                  支援 FLAC / MP3 / WAV / M4A / AAC / APE · 自動雲端秒傳
                </div>
              </div>
            </div>

            <!-- Apple Grouped Inset List -->
            <div class="cloud-apple-group" data-cloud-apple-list>
              <!-- Mobile-only top item: Pick from Scanned Local Library (NEVER shown on PC!) -->
              <button
                v-if="variant === 'mobile' && isNativeAppRuntime()"
                type="button"
                class="cloud-apple-row"
                data-cloud-mode-local
                @click="openLocalLibraryPicker"
              >
                <span class="cloud-apple-icon is-sky">
                  <Icon :icon="iconDeviceMobile" class="w-4.5 h-4.5" />
                </span>
                <span class="flex-1 min-w-0 text-left">
                  <span class="block text-[14.5px] font-semibold text-[var(--text-primary)] leading-snug">
                    從本機已掃描曲庫挑選
                  </span>
                  <span class="block text-[12px] text-[var(--text-secondary)] mt-0.5 leading-snug">
                    直接勾選本地無損 / MP3 曲目一鍵同步雲端硬碟
                  </span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>

              <button
                type="button"
                class="cloud-apple-row"
                data-cloud-mode-songs
                @click="handleUploadSongsClick"
              >
                <span class="cloud-apple-icon is-moon">
                  <Icon :icon="iconUpload" class="w-4.5 h-4.5" />
                </span>
                <span class="flex-1 min-w-0 text-left">
                  <span class="block text-[14.5px] font-semibold text-[var(--text-primary)] leading-snug">
                    選擇音訊檔案
                  </span>
                  <span class="block text-[12px] text-[var(--text-secondary)] mt-0.5 leading-snug">
                    支援多選並自動匹配正版曲庫資訊與秒傳
                  </span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>

              <button
                type="button"
                class="cloud-apple-row"
                data-cloud-mode-folder
                @click="handleUploadFolderClick"
              >
                <span class="cloud-apple-icon is-indigo">
                  <Icon :icon="iconFolder" class="w-4.5 h-4.5" />
                </span>
                <span class="flex-1 min-w-0 text-left">
                  <span class="block text-[14.5px] font-semibold text-[var(--text-primary)] leading-snug">
                    上傳整個資料夾
                  </span>
                  <span class="block text-[12px] text-[var(--text-secondary)] mt-0.5 leading-snug">
                    批次掃描目錄內 MP3 / FLAC / WAV / M4A 音訊
                  </span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>

              <button
                type="button"
                class="cloud-apple-row"
                data-cloud-mode-match
                @click="openMatchUploadMode"
              >
                <span class="cloud-apple-icon is-violet">
                  <Icon :icon="iconSearch" class="w-4.5 h-4.5" />
                </span>
                <span class="flex-1 min-w-0 text-left">
                  <span class="block text-[14.5px] font-semibold text-[var(--text-primary)] leading-snug">
                    手動匹配曲庫資訊上傳
                  </span>
                  <span class="block text-[12px] text-[var(--text-secondary)] mt-0.5 leading-snug">
                    指定曲庫歌曲以繫結正版封面與逐字歌詞
                  </span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
            </div>
          </div>

          <!-- BODY: Manual Match Upload Workflow -->
          <div v-else-if="panelMode === 'match'" key="match" class="cloud-upload-body space-y-3">
            <div class="rounded-[14px] bg-[var(--bg-subtle)] border border-[var(--hairline)] p-3.5 flex items-center justify-between gap-3">
              <div class="min-w-0 flex-1">
                <div class="text-[12px] text-[var(--text-secondary)]">第 1 步 · 選擇本地音訊檔案</div>
                <div class="text-[14px] font-semibold text-[var(--text-primary)] truncate mt-0.5">
                  {{ matchFileName || '尚未選擇音訊檔案' }}
                </div>
              </div>
              <button
                type="button"
                class="h-8.5 px-3.5 rounded-[10px] border-0 am-accent-bg text-[12.5px] font-semibold cursor-pointer shrink-0"
                @click="pickMatchAudioFile"
              >
                {{ matchFileName ? '重新選擇' : '選擇檔案' }}
              </button>
            </div>

            <div class="space-y-2">
              <div class="text-[12px] text-[var(--text-secondary)]">第 2 步 · 搜尋酷狗曲庫並繫結歌曲後設資料</div>
              <form class="flex items-center gap-2" @submit.prevent="runMatchCatalogSearch">
                <div class="flex-1 h-9.5 px-3 rounded-[10px] bg-[var(--bg-subtle)] border border-[var(--hairline)] flex items-center gap-2">
                  <Icon :icon="iconSearch" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
                  <input
                    v-model="matchQuery"
                    type="text"
                    placeholder="輸入歌名或歌手搜尋匹配項…"
                    class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
                  />
                </div>
                <button
                  type="submit"
                  class="h-9.5 px-4 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-card)] text-[13px] font-semibold text-[var(--text-primary)] cursor-pointer shrink-0"
                  :disabled="matchSearching"
                >
                  {{ matchSearching ? '搜尋中…' : '搜尋' }}
                </button>
              </form>

              <div class="max-h-[210px] overflow-y-auto space-y-1.5 pr-0.5">
                <button
                  v-for="cand in matchCandidates"
                  :key="cand.hash || cand.id"
                  type="button"
                  class="w-full p-2.5 rounded-[12px] border text-left flex items-center gap-2.5 cursor-pointer transition-colors"
                  :class="
                    selectedMatch?.hashStd === cand.hash
                      ? 'border-[var(--accent)] bg-[var(--bg-card)]'
                      : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/60 hover:bg-[var(--bg-subtle)]'
                  "
                  @click="selectMatchSong(cand)"
                >
                  <img
                    v-if="cand.coverUrl"
                    :src="cand.coverUrl"
                    alt=""
                    class="w-9 h-9 rounded-[7px] object-cover shrink-0 bg-[var(--bg-subtle)]"
                  />
                  <span v-else class="w-9 h-9 rounded-[7px] bg-[var(--bg-subtle)] flex items-center justify-center shrink-0">
                    <Icon :icon="iconMusic" class="w-4 h-4 text-[var(--text-tertiary)]" />
                  </span>
                  <span class="flex-1 min-w-0">
                    <span class="block text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ cand.title }}</span>
                    <span class="block text-[11.5px] text-[var(--text-secondary)] truncate">
                      {{ cand.artist }}<span v-if="cand.album"> · {{ cand.album }}</span>
                    </span>
                  </span>
                  <span
                    v-if="selectedMatch?.hashStd === cand.hash"
                    class="w-5.5 h-5.5 rounded-full am-accent-bg text-[var(--accent-fg)] flex items-center justify-center shrink-0"
                  >
                    <Icon :icon="iconCheck" class="w-3.5 h-3.5" />
                  </span>
                </button>
                <div
                  v-if="!matchSearching && !matchCandidates.length"
                  class="py-6 text-center text-[12.5px] text-[var(--text-tertiary)]"
                >
                  選擇本地檔案或輸入歌名，點擊目標曲庫歌曲即可精準繫結封面與歌詞
                </div>
              </div>
            </div>

            <div class="pt-1 flex items-center justify-end gap-2">
              <button
                type="button"
                class="h-9.5 px-4 rounded-full border-0 bg-[var(--bg-subtle)] text-[13px] font-semibold text-[var(--text-secondary)] cursor-pointer am-tap"
                @click="panelMode = 'choose'"
              >
                返回
              </button>
              <button
                type="button"
                class="h-9.5 px-5 rounded-full border-0 am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold cursor-pointer disabled:opacity-45 am-tap"
                :disabled="!matchNativePath && !matchWebFile"
                @click="submitManualMatchUpload"
              >
                {{ selectedMatch ? '繫結匹配並上傳' : '直接上傳' }}
              </button>
            </div>
          </div>

          <!-- BODY: Local Library Multi-Select -->
          <div v-else-if="panelMode === 'local-library'" key="local-library" class="cloud-upload-body space-y-3">
            <div class="h-9.5 px-3 rounded-[10px] bg-[var(--bg-subtle)] border border-[var(--hairline)] flex items-center gap-2">
              <Icon :icon="iconSearch" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              <input
                v-model="localFilter"
                type="text"
                placeholder="篩選本機音訊（僅展示 ≤ 100MB 相容格式）…"
                class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
              />
            </div>

            <div v-if="localLoading" class="py-10 text-center text-[13px] text-[var(--text-secondary)]">
              正在掃描本機音訊曲庫…
            </div>
            <div v-else-if="!filteredLocalTracks.length" class="py-10 text-center text-[13px] text-[var(--text-tertiary)]">
              未找到可上傳的本機音訊檔案
            </div>
            <div v-else class="max-h-[260px] overflow-y-auto space-y-1.5 pr-0.5">
              <button
                v-for="t in filteredLocalTracks"
                :key="t.id"
                type="button"
                class="w-full p-2.5 rounded-[12px] border text-left flex items-center gap-2.5 cursor-pointer"
                :class="
                  selectedLocalUris.has(variant === 'desktop' && t.relativePath ? t.relativePath : t.contentUri)
                    ? 'border-[var(--accent)] bg-[var(--bg-card)]'
                    : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/50'
                "
                @click="toggleLocalTrack(variant === 'desktop' && t.relativePath ? t.relativePath : t.contentUri)"
              >
                <span
                  class="w-5 h-5 rounded-full border flex items-center justify-center shrink-0"
                  :class="
                    selectedLocalUris.has(variant === 'desktop' && t.relativePath ? t.relativePath : t.contentUri)
                      ? 'am-accent-bg border-transparent text-[var(--accent-fg)]'
                      : 'border-[var(--text-tertiary)]/50 bg-transparent'
                  "
                >
                  <Icon
                    v-if="selectedLocalUris.has(variant === 'desktop' && t.relativePath ? t.relativePath : t.contentUri)"
                    :icon="iconCheck"
                    class="w-3.5 h-3.5"
                  />
                </span>
                <span class="flex-1 min-w-0">
                  <span class="block text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ t.title }}</span>
                  <span class="block text-[11.5px] text-[var(--text-secondary)] truncate">
                    {{ t.artist || '本地音訊' }} · {{ t.format }} · {{ formatCloudFileSize(t.sizeBytes) }}
                  </span>
                </span>
              </button>
            </div>

            <div class="pt-1 flex items-center justify-between gap-2">
              <span class="text-[12.5px] text-[var(--text-secondary)] tabular-nums">
                已勾選 {{ selectedLocalUris.size }} 首
              </span>
              <button
                type="button"
                class="h-9.5 px-5 rounded-full border-0 am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold cursor-pointer disabled:opacity-45 am-tap"
                :disabled="selectedLocalUris.size === 0"
                @click="submitSelectedLocalTracks"
              >
                上傳所選歌曲
              </button>
            </div>
          </div>

          <!-- BODY: Live Upload Queue -->
          <div v-else key="queue" class="cloud-upload-body space-y-2.5">
            <div class="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
              <span>
                進行中 {{ uploadStore.activeCount }} · 已完成 {{ uploadStore.doneCount }}
                <template v-if="uploadStore.failedCount > 0"> · 失敗 {{ uploadStore.failedCount }}</template>
              </span>
              <button
                v-if="uploadStore.doneCount > 0 || uploadStore.failedCount > 0"
                type="button"
                class="text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-transparent border-0 cursor-pointer flex items-center gap-1 p-0"
                @click="uploadStore.clearFinished()"
              >
                <Icon :icon="iconTrash" class="w-3.5 h-3.5" />
                <span>清理已結束</span>
              </button>
            </div>

            <div v-if="!uploadStore.tasks.length" class="py-10 text-center text-[13px] text-[var(--text-tertiary)]">
              當前暫無上傳任務
            </div>
            <div v-else class="max-h-[300px] overflow-y-auto space-y-2 pr-0.5">
              <div
                v-for="task in uploadStore.tasks"
                :key="task.id"
                class="rounded-[14px] bg-[var(--bg-subtle)] border border-[var(--hairline)] p-3 space-y-2"
              >
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                      <span class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ task.title }}</span>
                      <span
                        v-if="task.instantUpload"
                        class="px-1.5 py-0.5 rounded-full bg-emerald-500/18 text-emerald-500 text-[10.5px] font-semibold inline-flex items-center gap-0.5 shrink-0"
                      >
                        <Icon :icon="iconBolt" class="w-3 h-3" />
                        <span>秒傳</span>
                      </span>
                    </div>
                    <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
                      <span v-if="task.artist">{{ task.artist }} · </span>
                      <span>{{ task.ext.toUpperCase() }}</span>
                      <span v-if="task.sizeBytes > 0"> · {{ formatCloudFileSize(task.sizeBytes) }}</span>
                      <span v-if="task.partLabel"> · {{ task.partLabel }}</span>
                    </div>
                  </div>

                  <div class="flex items-center gap-1 shrink-0">
                    <button
                      v-if="task.status === 'error' || task.status === 'cancelled'"
                      type="button"
                      class="w-7 h-7 rounded-lg border-0 bg-[var(--bg-card)] text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
                      aria-label="重試"
                      @click="uploadStore.retryTask(task.id)"
                    >
                      <Icon :icon="iconRefresh" class="w-3.5 h-3.5" />
                    </button>
                    <button
                      v-if="task.status === 'queued' || task.status === 'probing' || task.status === 'matching' || task.status === 'uploading' || task.status === 'committing'"
                      type="button"
                      class="w-7 h-7 rounded-lg border-0 bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-rose-500 flex items-center justify-center cursor-pointer"
                      aria-label="取消上傳"
                      @click="uploadStore.cancelTask(task.id)"
                    >
                      <Icon :icon="iconX" class="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <!-- Progress Track -->
                <div class="h-1.5 rounded-full bg-[var(--hairline)] overflow-hidden">
                  <div
                    class="h-full rounded-full transition-all duration-200"
                    :class="
                      task.status === 'error'
                        ? 'bg-rose-500'
                        : task.status === 'done'
                          ? 'bg-emerald-500'
                          : 'am-accent-bg'
                    "
                    :style="{ width: `${Math.max(4, Math.min(100, task.percent))}%` }"
                  />
                </div>

                <div
                  class="text-[11.5px] flex items-center justify-between"
                  :class="
                    task.status === 'error'
                      ? 'text-rose-500'
                      : task.status === 'done'
                        ? 'text-emerald-500'
                        : 'text-[var(--text-secondary)]'
                  "
                >
                  <span class="truncate">{{ task.message }}</span>
                  <span class="tabular-nums font-mono shrink-0 ml-2">{{ task.percent }}%</span>
                </div>
              </div>
            </div>
          </div>
          </Transition>

          <!-- Optional subtle background-continue action ONLY while uploading in queue tab (NO clunky Cancel box!) -->
          <footer v-if="panelMode === 'queue' && uploadStore.isUploading" class="cloud-upload-footer">
            <button
              type="button"
              class="w-full h-10 rounded-full border-0 bg-[var(--bg-subtle)] text-[13px] font-semibold text-[var(--text-primary)] cursor-pointer am-tap"
              @click="emit('close')"
            >
              後臺繼續上傳
            </button>
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.cloud-upload-backdrop {
  position: fixed;
  inset: 0;
  z-index: 120;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  padding: 20px;
}

.cloud-upload-backdrop.is-desktop {
  align-items: center;
  justify-content: center;
}

.cloud-upload-backdrop.is-mobile {
  align-items: flex-end;
  justify-content: center;
  padding: 0;
}

.cloud-upload-dialog {
  width: 100%;
  background: var(--lg-sheet-bg, #1c1d24);
  border: 1px solid var(--hairline);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.38);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.cloud-upload-dialog.is-desktop {
  max-width: 520px;
  border-radius: 22px;
}

.cloud-upload-dialog.is-mobile {
  max-width: 560px;
  border-radius: 24px 24px 0 0;
  padding-bottom: max(12px, var(--safe-bottom, 0px));
}

.cloud-upload-header {
  padding: 16px 20px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.cloud-header-badge {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(52, 86, 190, 0.16);
  color: var(--accent, #5c7cfa);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.cloud-upload-body {
  padding: 0 20px 20px;
}

.cloud-upload-footer {
  padding: 0 20px 16px;
}

.cloud-dropzone {
  width: 100%;
  padding: 14px 16px;
  border-radius: 16px;
  border: 1.5px dashed var(--hairline);
  background: var(--bg-subtle);
  display: flex;
  align-items: center;
  gap: 12px;
  cursor: pointer;
  transition: border-color 160ms ease, background-color 160ms ease, transform 140ms ease;
}

.cloud-dropzone:hover,
.cloud-dropzone.is-active {
  border-color: var(--accent, #5c7cfa);
  background: rgba(52, 86, 190, 0.08);
}

.cloud-dropzone-icon {
  width: 38px;
  height: 38px;
  border-radius: 11px;
  background: rgba(52, 86, 190, 0.16);
  color: var(--accent, #5c7cfa);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.cloud-apple-group {
  border-radius: 18px;
  background: var(--bg-card);
  border: 0.5px solid var(--hairline);
  overflow: hidden;
}

.cloud-apple-row {
  width: 100%;
  padding: 13px 14px;
  border: 0;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 12px;
  cursor: pointer;
  transition: background-color 140ms ease;
}

.cloud-apple-row + .cloud-apple-row {
  border-top: 0.5px solid var(--hairline);
}

.cloud-apple-row:hover {
  background: var(--bg-subtle);
}

.cloud-apple-row:active {
  opacity: 0.72;
}

.cloud-apple-icon {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.cloud-apple-icon.is-moon {
  background: rgba(52, 86, 190, 0.16);
  color: #5c7cfa;
}

.cloud-apple-icon.is-indigo {
  background: rgba(88, 86, 214, 0.16);
  color: #7c7aff;
}

.cloud-apple-icon.is-sky {
  background: rgba(10, 132, 255, 0.16);
  color: #38a0ff;
}

.cloud-apple-icon.is-violet {
  background: rgba(175, 82, 222, 0.16);
  color: #c278f2;
}

.cloud-modal-fade-enter-active {
  transition: opacity 280ms ease;
}
.cloud-modal-fade-leave-active {
  transition: opacity 220ms ease;
}
.cloud-modal-fade-enter-from,
.cloud-modal-fade-leave-to {
  opacity: 0;
}

.cloud-modal-fade-enter-active .cloud-upload-dialog {
  transition: transform 320ms cubic-bezier(0.32, 0.72, 0, 1), opacity 260ms ease;
}
.cloud-modal-fade-leave-active .cloud-upload-dialog {
  transition: transform 240ms cubic-bezier(0.32, 0.72, 0, 1), opacity 200ms ease;
}
.cloud-modal-fade-enter-from .cloud-upload-dialog.is-mobile,
.cloud-modal-fade-leave-to .cloud-upload-dialog.is-mobile {
  transform: translate3d(0, 100%, 0);
}
.cloud-modal-fade-enter-from .cloud-upload-dialog.is-desktop,
.cloud-modal-fade-leave-to .cloud-upload-dialog.is-desktop {
  transform: translate3d(0, 14px, 0) scale(0.95);
  opacity: 0;
}

.cloud-panel-swap-enter-active,
.cloud-panel-swap-leave-active {
  transition: opacity 160ms cubic-bezier(0.22, 1, 0.36, 1), transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
}
.cloud-panel-swap-enter-from {
  opacity: 0;
  transform: translate3d(0, 8px, 0);
}
.cloud-panel-swap-leave-to {
  opacity: 0;
  transform: translate3d(0, -6px, 0);
}
</style>
