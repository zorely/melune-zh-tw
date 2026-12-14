<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconCloud from '@iconify/icons-tabler/cloud';
import iconCloudUpload from '@iconify/icons-tabler/cloud-upload';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconSearch from '@iconify/icons-tabler/search';
import iconTrash from '@iconify/icons-tabler/trash';
import iconX from '@iconify/icons-tabler/x';
import iconChecklist from '@iconify/icons-tabler/checklist';
import iconCheck from '@iconify/icons-tabler/check';
import iconPlaylistAdd from '@iconify/icons-tabler/playlist-add';
import type { CloudSongItem } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { formatBytes } from '@/services/update/updateService';
import { hydrateCloudSongCovers } from '@/desktop/desktopCoverHydrator';
import { useCloudUploadStore } from '@/services/cloud/cloudUploadStore';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { useCollapsingTitle } from '@/composables/useCollapsingTitle';
import { echoSystem } from '@/native/echoSystem';
import SongRow from '@/components/SongRow.vue';
import CloudUploadModal from '@/components/CloudUploadModal.vue';

const router = useRouter();
const accounts = useAccountsStore();
const player = usePlayerStore();
const ui = useUiStore();
const cloudUpload = useCloudUploadStore();
const { t } = useI18n();
const { largeTitleOpacity, compactTitleOpacity, headerGlassActive, onScroll } = useCollapsingTitle();

const songs = ref<CloudSongItem[]>([]);
const totalCount = ref(0);
const usedBytes = ref(0);
const maxBytes = ref(0);
const loading = ref(false);
const loadingMore = ref(false);
const currentPage = ref(1);
const hasMore = ref(false);
const searchQuery = ref('');
const deletingId = ref('');

// Upload modal & batch selection state
const uploadModalOpen = ref(false);
const uploadModalTab = ref<'choose' | 'queue'>('choose');
const batchMode = ref(false);
const selectedKeys = ref<Set<string>>(new Set());
const batchDeleting = ref(false);

let coverAbort = { aborted: false };
let stopUploadSub: (() => void) | null = null;
const PAGE_SIZE = 50;

function trackKey(item: CloudSongItem): string {
  return String(item.kvId || item.cloudKvId || item.fileId || item.hash || item.id);
}

const filteredSongs = computed(() => {
  const kw = searchQuery.value.trim().toLowerCase();
  if (!kw) return songs.value;
  return songs.value.filter(
    (s) =>
      s.title.toLowerCase().includes(kw) ||
      s.artist.toLowerCase().includes(kw) ||
      s.album.toLowerCase().includes(kw),
  );
});

const selectedSongs = computed(() => filteredSongs.value.filter((s) => selectedKeys.value.has(trackKey(s))));

const storagePercent = computed(() => {
  if (!maxBytes.value || maxBytes.value <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((usedBytes.value / maxBytes.value) * 100)));
});

const latestActiveTask = computed(
  () =>
    cloudUpload.tasks.find(
      (t) =>
        t.status === 'uploading' ||
        t.status === 'probing' ||
        t.status === 'matching' ||
        t.status === 'committing' ||
        t.status === 'queued',
    ) || cloudUpload.tasks[0] || null,
);

function patchCloudCover(songKey: string, coverUrl: string) {
  const idx = songs.value.findIndex((s) => (s.hash || s.kvId || s.id).toLowerCase() === songKey);
  if (idx >= 0) {
    songs.value[idx] = { ...songs.value[idx], coverUrl };
  }
}

async function loadCloudSongs(reset = true) {
  if (reset) {
    coverAbort.aborted = true;
    currentPage.value = 1;
  }
  if (!accounts.isLoggedIn) {
    songs.value = [];
    totalCount.value = 0;
    hasMore.value = false;
    return;
  }
  if (reset) loading.value = true;
  else loadingMore.value = true;
  try {
    const targetPage = reset ? 1 : currentPage.value + 1;
    const res = await kugouApi.getCloudSongs(targetPage, PAGE_SIZE);
    if (reset) {
      songs.value = res.songs;
    } else {
      const seen = new Set(songs.value.map(trackKey));
      const merged = [...songs.value];
      for (const s of res.songs) {
        const k = trackKey(s);
        if (!seen.has(k)) {
          seen.add(k);
          merged.push(s);
        }
      }
      songs.value = merged;
    }
    currentPage.value = targetPage;
    hasMore.value = res.hasMore;
    totalCount.value = Math.max(res.total, songs.value.length);
    if (res.listVer > 0) cloudUpload.setCloudListVer(res.listVer);
    if (res.usedSizeBytes) usedBytes.value = res.usedSizeBytes;
    if (res.maxSizeBytes) maxBytes.value = res.maxSizeBytes;

    const sig = { aborted: false };
    coverAbort = sig;
    void hydrateCloudSongCovers(res.songs, patchCloudCover, sig);
  } catch (err: any) {
    ui.showToast(err?.message || '拉取音樂雲端硬碟失敗，請稍後重試');
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

function handleScroll(ev: Event) {
  onScroll(ev);
  if (loading.value || loadingMore.value || !hasMore.value) return;
  const el = ev.target as HTMLElement | null;
  if (!el) return;
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 320) {
    void loadCloudSongs(false);
  }
}

function openUpload(tab: 'choose' | 'queue' = 'choose') {
  echoSystem.haptic('light');
  uploadModalTab.value = tab;
  uploadModalOpen.value = true;
}

function toggleBatchMode(next?: boolean) {
  const val = typeof next === 'boolean' ? next : !batchMode.value;
  batchMode.value = val;
  selectedKeys.value = new Set();
  ui.setBatchDock(val, () => {
    batchMode.value = false;
    selectedKeys.value = new Set();
  });
}

function toggleSelectSong(item: CloudSongItem) {
  const k = trackKey(item);
  const next = new Set(selectedKeys.value);
  if (next.has(k)) next.delete(k);
  else next.add(k);
  selectedKeys.value = next;
}

function toggleSelectAll() {
  if (selectedKeys.value.size === filteredSongs.value.length) {
    selectedKeys.value = new Set();
  } else {
    selectedKeys.value = new Set(filteredSongs.value.map(trackKey));
  }
}

async function playCloudAt(idx: number) {
  const item = filteredSongs.value[idx];
  if (!item) return;
  if (batchMode.value) {
    toggleSelectSong(item);
    return;
  }
  echoSystem.haptic('light');
  // All items in filteredSongs carry `isCloudTrack: true` so urlResolver automatically uses `/user/cloud/url`
  // for track #1, #2, #3... throughout auto-next playback!
  void player.playQueue(filteredSongs.value, idx);
}

async function removeCloudSong(item: CloudSongItem) {
  const fid = item.kvId || item.fileId;
  if (!fid || deletingId.value) return;
  echoSystem.haptic('medium');
  deletingId.value = String(fid);
  try {
    const ok = await kugouApi.deleteCloudSongs([fid], item.mixSongId ? [item.mixSongId] : []);
    if (ok) {
      songs.value = songs.value.filter((s) => (s.kvId || s.fileId) !== fid);
      totalCount.value = Math.max(0, totalCount.value - 1);
      ui.showToast('已從音樂雲端硬碟刪除');
    } else {
      ui.showToast('刪除雲端硬碟曲目失敗');
    }
  } catch {
    ui.showToast('刪除雲端硬碟曲目失敗，請檢查網路');
  } finally {
    deletingId.value = '';
  }
}

async function batchDeleteSelected() {
  if (!selectedSongs.value.length || batchDeleting.value) return;
  batchDeleting.value = true;
  try {
    const fileIds = selectedSongs.value.map((s) => s.kvId || s.fileId).filter((v): v is string | number => Boolean(v));
    const mixIds = selectedSongs.value.map((s) => s.mixSongId).filter((v): v is number => Boolean(v));
    if (!fileIds.length) return;
    const ok = await kugouApi.deleteCloudSongs(fileIds, mixIds);
    if (ok) {
      const removed = new Set(fileIds.map(String));
      songs.value = songs.value.filter((s) => !removed.has(String(s.kvId || s.fileId)));
      totalCount.value = Math.max(0, totalCount.value - fileIds.length);
      ui.showToast(`已從雲端硬碟刪除 ${fileIds.length} 首歌曲`);
      toggleBatchMode(false);
    } else {
      ui.showToast('批次刪除雲端硬碟曲目失敗');
    }
  } catch {
    ui.showToast('批次刪除雲端硬碟曲目失敗');
  } finally {
    batchDeleting.value = false;
  }
}

function batchAddToPlaylist() {
  if (!selectedSongs.value.length) return;
  ui.openAddToPlaylist(selectedSongs.value);
}

onMounted(() => {
  void loadCloudSongs(true);
  stopUploadSub = cloudUpload.onCloudUploaded(() => {
    void loadCloudSongs(true);
  });
});
watch(() => accounts.activeAccount?.userid, () => void loadCloudSongs(true));
onUnmounted(() => {
  coverAbort.aborted = true;
  stopUploadSub?.();
  if (batchMode.value) ui.setBatchDock(false);
});
</script>

<template>
  <div class="h-full flex flex-col relative bg-[var(--bg-canvas)]" data-mobile-cloud-view>
    <header class="sticky-bar" :class="{ 'sticky-glass': headerGlassActive }">
      <div class="h-11 px-3 flex items-center justify-between gap-2">
        <button
          type="button"
          class="flex items-center gap-0.5 text-[16px] font-medium am-accent-text bg-transparent border-0 p-1 am-tap shrink-0"
          @click="batchMode ? toggleBatchMode(false) : router.back()"
        >
          <Icon v-if="!batchMode" :icon="iconChevronLeft" class="w-6 h-6" />
          <span>{{ batchMode ? '取消' : t('common.back') }}</span>
        </button>
        <span
          class="text-[16px] font-semibold truncate flex-1 text-center text-[var(--text-primary)] pointer-events-none"
          :style="{ opacity: batchMode ? 1 : compactTitleOpacity }"
        >
          {{ batchMode ? `已選 ${selectedSongs.length} 首` : '音樂雲端硬碟' }}
        </span>
        <div class="flex items-center gap-1 shrink-0">
          <button
            v-if="accounts.isLoggedIn && !batchMode"
            type="button"
            class="relative w-9 h-9 rounded-full flex items-center justify-center am-accent-text bg-transparent border-0 am-tap"
            aria-label="上傳到雲端硬碟"
            data-mobile-cloud-upload-trigger
            @click="openUpload('choose')"
          >
            <Icon :icon="iconCloudUpload" class="w-5 h-5" />
            <span
              v-if="cloudUpload.activeCount > 0"
              class="absolute top-1 right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-emerald-500 text-white text-[10px] font-bold flex items-center justify-center"
            >
              {{ cloudUpload.activeCount }}
            </span>
          </button>
          <button
            v-if="batchMode"
            type="button"
            class="px-2.5 h-8 rounded-full text-[13.5px] font-semibold am-accent-text bg-transparent border-0 am-tap"
            @click="toggleSelectAll"
          >
            {{ selectedKeys.size === filteredSongs.length ? '全不選' : '全選' }}
          </button>
          <button
            v-else
            type="button"
            class="w-9 h-9 rounded-full flex items-center justify-center am-accent-text bg-transparent border-0 am-tap"
            aria-label="重新整理雲端硬碟"
            :disabled="loading"
            @click="loadCloudSongs(true)"
          >
            <Icon :icon="iconRefresh" class="w-5 h-5" :class="{ 'animate-spin': loading }" />
          </button>
        </div>
      </div>
    </header>

    <div class="flex-1 am-scroll pb-48" @scroll.passive="handleScroll">
      <div class="px-5 pt-[calc(var(--safe-top)+48px)] pb-2">
        <h1
          class="text-[32px] font-bold tracking-[-0.025em] leading-none text-[var(--text-primary)]"
          :style="{ opacity: largeTitleOpacity }"
        >
          音樂雲端硬碟
        </h1>
        <p class="text-[13px] text-[var(--text-secondary)] mt-1.5 tabular-nums">
          {{
            accounts.isLoggedIn
              ? `${totalCount || songs.length} 首雲端硬碟曲目${maxBytes > 0 ? ` · 已用 ${formatBytes(usedBytes)} / ${formatBytes(maxBytes)}` : ''}`
              : '登入酷狗帳號後同步你的私人云盤曲庫'
          }}
        </p>

        <!-- Compact storage progress bar when quota info is available -->
        <div v-if="accounts.isLoggedIn && maxBytes > 0" class="mt-2.5">
          <div class="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
            <div
              class="h-full rounded-full am-accent-bg transition-all duration-300"
              :style="{ width: `${storagePercent}%` }"
            />
          </div>
        </div>
      </div>

      <!-- Not Logged In State -->
      <div v-if="!accounts.isLoggedIn" class="px-5 mt-6">
        <div class="rounded-[22px] bg-[var(--bg-card)] border border-[var(--hairline)] p-6 text-center space-y-3">
          <div class="w-12 h-12 rounded-2xl bg-[var(--accent)]/12 am-accent-text mx-auto flex items-center justify-center">
            <Icon :icon="iconCloud" class="w-6 h-6" />
          </div>
          <div class="text-[16px] font-semibold text-[var(--text-primary)]">登入查看你的音樂雲端硬碟</div>
          <p class="text-[13px] text-[var(--text-secondary)] leading-relaxed m-0">
            同步酷狗帳號內的私有上傳音訊，支援本機上傳與雲端秒傳，隨時在手機、電腦、車機與電視跨端播放。
          </p>
          <button
            type="button"
            class="mt-1 h-10 px-6 rounded-full am-accent-bg text-[14px] font-semibold border-0 am-tap"
            @click="ui.loginModalOpen = true"
          >
            立即登入
          </button>
        </div>
      </div>

      <template v-else>
        <!-- Quick Actions & Search -->
        <div class="px-5 mt-3 space-y-3">
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="flex-1 h-11 rounded-[14px] am-accent-bg text-[14.5px] font-semibold border-0 flex items-center justify-center gap-2 shadow-sm am-tap disabled:opacity-45"
              :disabled="!filteredSongs.length"
              @click="playCloudAt(0)"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-4.5 h-4.5" />
              <span>播放全部</span>
            </button>
            <button
              type="button"
              class="h-11 px-4 rounded-[14px] bg-[var(--bg-card)] border border-[var(--hairline)] text-[var(--text-primary)] text-[14px] font-semibold flex items-center justify-center gap-1.5 am-tap shrink-0"
              @click="openUpload('choose')"
            >
              <Icon :icon="iconCloudUpload" class="w-4.5 h-4.5 text-emerald-500" />
              <span>上傳</span>
            </button>
            <button
              v-if="songs.length > 0"
              type="button"
              class="w-11 h-11 rounded-[14px] bg-[var(--bg-card)] border border-[var(--hairline)] text-[var(--text-primary)] flex items-center justify-center am-tap shrink-0"
              :class="{ 'am-accent-text': batchMode }"
              aria-label="多選管理"
              @click="toggleBatchMode()"
            >
              <Icon :icon="iconChecklist" class="w-5 h-5" />
            </button>
          </div>

          <!-- Inline Active Upload Progress Strip -->
          <button
            v-if="latestActiveTask"
            type="button"
            class="w-full rounded-[14px] bg-[var(--bg-card)] border border-[var(--hairline)] p-3 text-left space-y-1.5 am-tap"
            @click="openUpload('queue')"
          >
            <div class="flex items-center justify-between gap-2 text-[12.5px]">
              <span class="font-semibold text-[var(--text-primary)] truncate">
                {{ cloudUpload.activeCount > 0 ? `正在上傳 (${cloudUpload.activeCount}) · ${latestActiveTask.title}` : `上傳佇列 · ${latestActiveTask.title}` }}
              </span>
              <span class="text-[11.5px] text-emerald-500 font-semibold shrink-0">查看佇列</span>
            </div>
            <div class="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
              <div
                class="h-full rounded-full bg-emerald-500 transition-all duration-200"
                :style="{ width: `${Math.max(5, latestActiveTask.percent)}%` }"
              />
            </div>
            <div class="text-[11px] text-[var(--text-secondary)] truncate">{{ latestActiveTask.message }}</div>
          </button>

          <div
            v-if="songs.length > 0"
            class="h-9.5 rounded-[12px] bg-[var(--bg-subtle)] px-3 flex items-center gap-2"
          >
            <Icon :icon="iconSearch" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
            <input
              v-model="searchQuery"
              type="search"
              placeholder="在雲端硬碟中搜索歌名或歌手…"
              class="flex-1 bg-transparent border-0 outline-none text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] min-w-0"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="w-5 h-5 rounded-full bg-[var(--text-tertiary)]/30 text-[var(--bg-canvas)] border-0 flex items-center justify-center p-0 am-tap"
              @click="searchQuery = ''"
            >
              <Icon :icon="iconX" class="w-3 h-3" />
            </button>
          </div>
        </div>

        <!-- Loading Skeleton -->
        <div v-if="loading && !songs.length" class="px-5 mt-4 space-y-3">
          <div v-for="i in 6" :key="i" class="flex items-center gap-3">
            <div class="w-11 h-11 rounded-[8px] bg-[var(--bg-subtle)] animate-pulse shrink-0" />
            <div class="flex-1 space-y-1.5">
              <div class="h-3.5 w-3/5 rounded bg-[var(--bg-subtle)] animate-pulse" />
              <div class="h-3 w-2/5 rounded bg-[var(--bg-subtle)] animate-pulse" />
            </div>
          </div>
        </div>

        <!-- Empty State -->
        <div v-else-if="!filteredSongs.length" class="px-5 mt-8 text-center">
          <div class="rounded-[22px] bg-[var(--bg-card)] border border-[var(--hairline)] p-6 space-y-2.5">
            <Icon :icon="iconCloud" class="w-9 h-9 text-[var(--text-tertiary)] mx-auto" />
            <div class="text-[15px] font-semibold text-[var(--text-primary)]">
              {{ searchQuery ? '未找到匹配的雲端硬碟歌曲' : '音樂雲端硬碟暫時為空' }}
            </div>
            <p class="text-[12.5px] text-[var(--text-secondary)] m-0">
              {{ searchQuery ? '試試換個關鍵詞檢索' : '點擊下方按鈕直接上傳本機音訊或整個音樂資料夾到私人云盤' }}
            </p>
            <button
              v-if="!searchQuery"
              type="button"
              class="mt-1 h-9.5 px-5 rounded-full bg-emerald-500 text-white text-[13.5px] font-semibold border-0 am-tap inline-flex items-center gap-1.5"
              @click="openUpload('choose')"
            >
              <Icon :icon="iconCloudUpload" class="w-4 h-4" />
              <span>上傳音樂到雲端硬碟</span>
            </button>
          </div>
        </div>

        <!-- Cloud Song List -->
        <div v-else class="mt-3">
          <div
            v-for="(item, idx) in filteredSongs"
            :key="trackKey(item)"
            class="relative flex items-center"
          >
            <button
              v-if="batchMode"
              type="button"
              class="ml-4 mr-1 w-6 h-6 rounded-full border flex items-center justify-center shrink-0 p-0"
              :class="
                selectedKeys.has(trackKey(item))
                  ? 'am-accent-bg border-transparent'
                  : 'bg-transparent border-[var(--text-tertiary)]/50'
              "
              @click.stop="toggleSelectSong(item)"
            >
              <Icon v-if="selectedKeys.has(trackKey(item))" :icon="iconCheck" class="w-3.5 h-3.5 text-white" />
            </button>
            <div class="flex-1 min-w-0">
              <SongRow
                :song="item"
                :show-cover="true"
                @play="playCloudAt(idx)"
              />
            </div>
            <button
              v-if="!batchMode && (item.kvId || item.fileId)"
              type="button"
              class="w-9 h-9 mr-2 rounded-full bg-transparent border-0 text-[var(--text-tertiary)] hover:text-[#ff3b30] flex items-center justify-center shrink-0 am-tap"
              :disabled="deletingId === String(item.kvId || item.fileId)"
              aria-label="從雲端硬碟刪除"
              @click.stop="removeCloudSong(item)"
            >
              <Icon :icon="iconTrash" class="w-4 h-4" />
            </button>
          </div>

          <!-- Load More Footer -->
          <div v-if="hasMore" class="px-5 py-4 text-center">
            <button
              type="button"
              class="h-9.5 px-6 rounded-full bg-[var(--bg-card)] border border-[var(--hairline)] text-[13px] font-semibold text-[var(--text-primary)] am-tap"
              :disabled="loadingMore"
              @click="loadCloudSongs(false)"
            >
              {{ loadingMore ? '正在載入更多…' : `載入更多（已載入 ${songs.length} / ${totalCount}）` }}
            </button>
          </div>
        </div>
      </template>
    </div>

    <!-- Mobile Batch Selection Floating Dock -->
    <div
      v-if="batchMode"
      class="fixed left-4 right-4 bottom-[calc(var(--safe-bottom)+14px)] z-50 rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] shadow-xl px-4 py-3 flex items-center justify-between gap-3"
    >
      <span class="text-[13.5px] font-semibold text-[var(--text-primary)] tabular-nums">
        已選 {{ selectedSongs.length }} 首
      </span>
      <div class="flex items-center gap-2">
        <button
          type="button"
          class="h-9 px-3.5 rounded-[12px] bg-[var(--bg-subtle)] text-[var(--text-primary)] border-0 text-[13px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-40"
          :disabled="!selectedSongs.length"
          @click="batchAddToPlaylist"
        >
          <Icon :icon="iconPlaylistAdd" class="w-4 h-4" />
          <span>入播放清單</span>
        </button>
        <button
          type="button"
          class="h-9 px-3.5 rounded-[12px] bg-rose-500 text-white border-0 text-[13px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-40"
          :disabled="!selectedSongs.length || batchDeleting"
          @click="batchDeleteSelected"
        >
          <Icon :icon="iconTrash" class="w-4 h-4" />
          <span>{{ batchDeleting ? '刪除中…' : '刪除' }}</span>
        </button>
      </div>
    </div>

    <CloudUploadModal
      :open="uploadModalOpen"
      variant="mobile"
      :initial-tab="uploadModalTab"
      @close="uploadModalOpen = false"
    />
  </div>
</template>
