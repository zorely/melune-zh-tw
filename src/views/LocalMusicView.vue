<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconFolderPlus from '@iconify/icons-tabler/folder-plus';
import iconMusic from '@iconify/icons-tabler/music';
import iconSearch from '@iconify/icons-tabler/search';
import iconX from '@iconify/icons-tabler/x';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconShieldCheck from '@iconify/icons-tabler/shield-check';
import type { LocalAudioTrackInfo } from '@/native/echoSystem';
import { echoSystem } from '@/native/echoSystem';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { localTrackToSong } from '@/desktop/localAudioHelper';
import SongRow from '@/components/SongRow.vue';
import {
  LOCAL_PREFS_KEY,
  LOCAL_SCAN_CACHE_KEY,
  dedupeTracks,
  filterTracks,
  groupByAlbum,
  groupByArtist,
  groupByFolder,
  normalizeSafFolders,
  parseScanCache,
  trackAlbum,
  trackArtist,
  trackTitle,
  type LocalGroup,
  type LocalSafFolder,
} from '@/services/localMusic/localLibrary';
import type { Song } from '@/types/music';

// 本地音樂內建曲庫頁（固定入口）。原「本地音樂」擴充套件仍保留在
// 商店可取得／開啟，兩者並存；掃描快取與 SAF 資料夾共用同一份儲存。
const router = useRouter();
const player = usePlayerStore();
const ui = useUiStore();

type TabId = 'songs' | 'albums' | 'artists' | 'folders';
const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'songs', label: '歌曲' },
  { id: 'albums', label: '專輯' },
  { id: 'artists', label: '歌手' },
  { id: 'folders', label: '資料夾' },
];
const PAGE_SIZE = 100;

const tab = ref<TabId>('songs');
const tracks = ref<LocalAudioTrackInfo[]>([]);
const safFolders = ref<LocalSafFolder[]>([]);
const scanning = ref(false);
const loaded = ref(false);
const audioGranted = ref(false);
const videoGranted = ref(false);
const scannedAt = ref('');
const keyword = ref('');
const visibleLimit = ref(PAGE_SIZE);
const activeGroup = ref<LocalGroup | null>(null);

const filtered = computed(() => filterTracks(tracks.value, keyword.value));
const groups = computed<LocalGroup[]>(() => {
  if (tab.value === 'albums') return groupByAlbum(filtered.value);
  if (tab.value === 'artists') return groupByArtist(filtered.value);
  if (tab.value === 'folders') return groupByFolder(filtered.value);
  return [];
});
const visibleTracks = computed(() => filtered.value.slice(0, visibleLimit.value));

function toSong(t: LocalAudioTrackInfo): Song {
  const song = localTrackToSong(t);
  return { ...song, title: trackTitle(t), artist: trackArtist(t), album: trackAlbum(t) };
}
const visibleSongs = computed(() => visibleTracks.value.map(toSong));
const groupSongs = computed(() => (activeGroup.value?.tracks || []).map(toSong));

async function loadPrefs(): Promise<Record<string, unknown>> {
  const prefs = await echoSystem
    .kvGetJson<Record<string, unknown>>(LOCAL_PREFS_KEY, {})
    .catch(() => ({}));
  return prefs && typeof prefs === 'object' ? (prefs as Record<string, unknown>) : {};
}

async function refreshPermissions() {
  const res = await echoSystem.checkLocalMediaPermissions().catch(() => ({
    audioGranted: false,
    videoGranted: false,
  }));
  audioGranted.value = res.audioGranted;
  videoGranted.value = res.videoGranted;
}

async function scan(autoRequestPermission: boolean) {
  if (scanning.value) return;
  scanning.value = true;
  try {
    await refreshPermissions();
    if (!audioGranted.value && autoRequestPermission) {
      await echoSystem.requestLocalAudioPermission().catch(() => false);
      await refreshPermissions();
    }
    if (!audioGranted.value && !safFolders.value.length) {
      ui.showToast('尚未取得本地音樂權限，請授權後重新掃描，或先選資料夾。');
      return;
    }
    const prefs = await loadPrefs();
    const strArr = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    const custom = prefs.folderFilterMode === 'custom';
    const res = await echoSystem.scanLocalAudio({
      minDurationSec: prefs.filterShort === false ? 0 : 15,
      limit: 2000,
      excludeRecordings: prefs.excludeRecordings !== false,
      includeFolders: custom
        ? [...strArr(prefs.selectedFolders), ...strArr(prefs.customFolders), ...safFolders.value.map((s) => s.path)]
        : [],
      excludeFolders: custom ? [] : strArr(prefs.excludedFolders),
      safTreeUris: safFolders.value.map((s) => s.treeUri),
    });
    audioGranted.value = Boolean(res.granted) || audioGranted.value;
    tracks.value = dedupeTracks(res.tracks || []);
    scannedAt.value = new Date().toISOString().slice(0, 16).replace('T', ' ');
    visibleLimit.value = PAGE_SIZE;
    activeGroup.value = null;
    // 與原套件共用同一份掃描快取，兩邊資料一致、不重複。
    await echoSystem
      .kvSetJson(LOCAL_SCAN_CACHE_KEY, {
        tracks: tracks.value.slice(0, 2000),
        folders: res.folders || [],
        scannedAt: scannedAt.value,
      })
      .catch(() => {});
    ui.showToast(
      tracks.value.length ? `已找到 ${tracks.value.length} 首本地音樂` : '未找到本地音樂，可選資料夾再掃描一次。',
    );
  } catch {
    ui.showToast('掃描本地音樂失敗，請稍後再試。');
  } finally {
    scanning.value = false;
  }
}

async function pickFolder() {
  echoSystem.haptic('light');
  const res = await echoSystem.pickLocalAudioFolder().catch(() => ({ cancelled: true }) as Awaited<ReturnType<typeof echoSystem.pickLocalAudioFolder>>);
  if (res.cancelled || !res.treeUri) return;
  const entry: LocalSafFolder = {
    treeUri: res.treeUri,
    path: res.path || res.treeUri,
    label: res.label || res.path || '本機資料夾',
  };
  safFolders.value = normalizeSafFolders([...safFolders.value, entry]);
  const prefs = await loadPrefs();
  await echoSystem
    .kvSetJson(LOCAL_PREFS_KEY, { ...prefs, safFolders: safFolders.value })
    .catch(() => {});
  await scan(false);
}

async function removeSafFolder(treeUri: string) {
  safFolders.value = safFolders.value.filter((s) => s.treeUri !== treeUri);
  const prefs = await loadPrefs();
  await echoSystem
    .kvSetJson(LOCAL_PREFS_KEY, { ...prefs, safFolders: safFolders.value })
    .catch(() => {});
  ui.showToast('已移除該資料夾，重新掃描後生效。');
}

async function requestPermissionAndScan() {
  await echoSystem.requestLocalAudioPermission().catch(() => false);
  await refreshPermissions();
  if (audioGranted.value) {
    await scan(false);
  } else {
    ui.showToast('尚未取得本地音樂權限，請授權後重新掃描，或先選資料夾。');
  }
}

function playFrom(list: Song[], song: Song) {
  const idx = list.findIndex((s) => s.id === song.id);
  void player.playQueue(list, idx >= 0 ? idx : 0);
}
function playAll() {
  const list = filtered.value.map(toSong);
  if (list.length) void player.playQueue(list, 0);
}
function openGroup(g: LocalGroup) {
  echoSystem.haptic('light');
  activeGroup.value = g;
}
function switchTab(id: TabId) {
  echoSystem.haptic('selection');
  tab.value = id;
  activeGroup.value = null;
  visibleLimit.value = PAGE_SIZE;
}

onMounted(async () => {
  const [cache, prefs] = await Promise.all([
    echoSystem.kvGetJson(LOCAL_SCAN_CACHE_KEY, null).catch(() => null),
    loadPrefs(),
  ]);
  const parsed = parseScanCache(cache);
  tracks.value = parsed.tracks;
  scannedAt.value = parsed.scannedAt;
  safFolders.value = normalizeSafFolders(prefs.safFolders);
  await refreshPermissions();
  loaded.value = true;
  // 已授權就直接掃描更新清單；未授權先顯示空狀態引導，不跳權限框。
  if (audioGranted.value || safFolders.value.length) {
    void scan(false);
  }
});
</script>

<template>
  <div class="h-full flex flex-col relative" data-local-music-page>
    <header class="sticky-bar sticky-glass">
      <div class="h-11 px-3 flex items-center justify-between gap-2">
        <button
          type="button"
          class="min-h-[44px] min-w-[68px] flex items-center gap-0.5 text-[16px] font-medium am-accent-text bg-transparent border-0 px-1 am-tap shrink-0"
          @click="router.back()"
        >
          <Icon :icon="iconChevronLeft" class="w-6 h-6 shrink-0" />
          <span>返回</span>
        </button>
        <span class="flex-1 text-center text-[16.5px] font-semibold text-[var(--text-primary)] truncate">
          本地音樂
        </span>
        <span class="min-w-[68px] shrink-0" />
      </div>
    </header>

    <div class="flex-1 am-scroll px-4 pt-[calc(var(--safe-top)+52px)] pb-48">
      <!-- 標題與操作 -->
      <div class="flex items-end justify-between gap-3 px-1 pt-2">
        <div class="min-w-0">
          <h1 class="text-[26px] font-bold tracking-tight text-[var(--text-primary)] m-0">本地音樂</h1>
          <p class="text-[12.5px] text-[var(--text-secondary)] mt-1 mb-0 tabular-nums">
            <template v-if="tracks.length">{{ tracks.length }} 首 · 本機離線播放</template>
            <template v-else>掃描本機音訊，或選資料夾加入曲庫</template>
            <template v-if="scannedAt"> · 上次掃描 {{ scannedAt }}</template>
          </p>
        </div>
        <button
          v-if="tracks.length"
          type="button"
          class="h-9.5 px-4 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold border-0 inline-flex items-center gap-1.5 shrink-0 am-tap"
          @click="playAll"
        >
          <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5" />
          全部播放
        </button>
      </div>

      <div class="flex items-center gap-2 mt-4">
        <button
          type="button"
          class="flex-1 h-10 rounded-full bg-[var(--bg-card)] border border-[var(--hairline)] text-[13px] font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 am-tap"
          :disabled="scanning"
          data-local-scan-btn
          @click="scan(true)"
        >
          <Icon :icon="iconRefresh" class="w-4 h-4 am-accent-text" :class="{ 'animate-spin': scanning }" />
          {{ scanning ? '掃描中…' : tracks.length ? '重新掃描' : '掃描本地音樂' }}
        </button>
        <button
          type="button"
          class="flex-1 h-10 rounded-full bg-[var(--bg-card)] border border-[var(--hairline)] text-[13px] font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 am-tap"
          :disabled="scanning"
          data-local-pick-folder-btn
          @click="pickFolder"
        >
          <Icon :icon="iconFolderPlus" class="w-4 h-4 am-accent-text" />
          選資料夾
        </button>
      </div>

      <!-- 已選資料夾 -->
      <div v-if="safFolders.length" class="flex flex-wrap gap-2 mt-3">
        <span
          v-for="f in safFolders"
          :key="f.treeUri"
          class="inline-flex items-center gap-1.5 h-7.5 pl-3 pr-1.5 rounded-full bg-[var(--bg-subtle)] text-[12px] font-medium text-[var(--text-primary)] max-w-full"
        >
          <span class="truncate">{{ f.label }}</span>
          <button
            type="button"
            class="w-5.5 h-5.5 rounded-full border-0 bg-transparent text-[var(--text-secondary)] inline-flex items-center justify-center am-tap shrink-0"
            aria-label="移除資料夾"
            @click="removeSafFolder(f.treeUri)"
          >
            <Icon :icon="iconX" class="w-3.5 h-3.5" />
          </button>
        </span>
      </div>

      <!-- 影片權限提示（動態封面用） -->
      <div
        v-if="loaded && audioGranted && !videoGranted"
        class="mt-3 rounded-[18px] bg-[var(--bg-card)] border border-[var(--hairline)] px-4 py-3 flex items-center gap-3"
      >
        <Icon :icon="iconShieldCheck" class="w-5 h-5 am-accent-text shrink-0" />
        <p class="flex-1 text-[12.5px] leading-relaxed text-[var(--text-secondary)] m-0">
          尚未取得影片權限，專輯資料夾裡的動態封面影片可能找不到。
        </p>
        <button
          type="button"
          class="h-8 px-3.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[12.5px] font-semibold border-0 shrink-0 am-tap"
          @click="requestPermissionAndScan"
        >
          授權
        </button>
      </div>

      <!-- 搜尋 -->
      <div v-if="tracks.length" class="mt-4 flex items-center gap-2 h-10 px-3.5 rounded-full bg-[var(--bg-subtle)]">
        <Icon :icon="iconSearch" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
        <input
          v-model="keyword"
          type="search"
          placeholder="搜尋歌曲、專輯或歌手"
          class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[14px] text-[var(--text-primary)]"
          @input="visibleLimit = PAGE_SIZE"
        />
        <button
          v-if="keyword"
          type="button"
          class="border-0 bg-transparent text-[var(--text-secondary)] inline-flex am-tap shrink-0"
          aria-label="清除搜尋"
          @click="keyword = ''"
        >
          <Icon :icon="iconX" class="w-4 h-4" />
        </button>
      </div>

      <!-- 分頁 -->
      <div v-if="tracks.length && !activeGroup" class="mt-4 grid grid-cols-4 gap-1 p-1 rounded-full bg-[var(--bg-subtle)]" data-local-tabs>
        <button
          v-for="t in TABS"
          :key="t.id"
          type="button"
          class="h-8.5 rounded-full border-0 text-[13px] font-semibold am-tap"
          :class="tab === t.id ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-xs' : 'bg-transparent text-[var(--text-secondary)]'"
          @click="switchTab(t.id)"
        >
          {{ t.label }}
        </button>
      </div>

      <!-- 群組詳情 -->
      <template v-if="activeGroup">
        <button
          type="button"
          class="mt-4 inline-flex items-center gap-0.5 text-[14px] font-medium am-accent-text bg-transparent border-0 p-0 am-tap"
          @click="activeGroup = null"
        >
          <Icon :icon="iconChevronLeft" class="w-5 h-5" />
          {{ TABS.find((t) => t.id === tab)?.label }}
        </button>
        <div class="flex items-center gap-3.5 mt-3 px-1">
          <div class="w-[64px] h-[64px] rounded-[14px] overflow-hidden bg-[var(--bg-subtle)] shrink-0 flex items-center justify-center">
            <img v-if="activeGroup.coverUrl" :src="activeGroup.coverUrl" :alt="activeGroup.title" class="w-full h-full object-cover" />
            <Icon v-else :icon="iconMusic" class="w-6 h-6 text-[var(--text-tertiary)]" />
          </div>
          <div class="min-w-0">
            <div class="text-[17px] font-bold text-[var(--text-primary)] leading-snug line-clamp-2">{{ activeGroup.title }}</div>
            <div class="text-[12.5px] text-[var(--text-secondary)] mt-0.5">{{ activeGroup.subtitle }}</div>
          </div>
        </div>
        <div class="mt-3 rounded-[22px] bg-[var(--bg-card)] shadow-xs overflow-hidden">
          <SongRow
            v-for="(song, i) in groupSongs"
            :key="song.id"
            :song="song"
            :index="i"
            show-duration
            @play="playFrom(groupSongs, $event)"
          />
        </div>
      </template>

      <!-- 空狀態 -->
      <div
        v-else-if="loaded && !tracks.length && !scanning"
        class="mt-6 rounded-[22px] bg-[var(--bg-card)] px-5 py-8 text-center shadow-xs space-y-3"
        data-local-empty
      >
        <Icon :icon="iconMusic" class="w-10 h-10 text-[var(--text-tertiary)] mx-auto" />
        <div class="text-[15px] font-semibold text-[var(--text-primary)]">
          {{ audioGranted ? '還沒有本地歌曲' : '需要授權才能讀取本地音樂' }}
        </div>
        <p class="text-[12.5px] leading-relaxed text-[var(--text-secondary)] m-0">
          <template v-if="audioGranted">
            掃描後仍找不到的話，用「選資料夾」直接指定存放音樂的資料夾。
          </template>
          <template v-else>
            授權讀取音訊與影片後即可掃描本機曲庫；也可以不授權，直接選資料夾加入。
          </template>
        </p>
        <div class="flex items-center justify-center gap-2 pt-1">
          <button
            type="button"
            class="h-9.5 px-4.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold border-0 am-tap"
            @click="audioGranted ? scan(false) : requestPermissionAndScan()"
          >
            {{ audioGranted ? '重新掃描' : '授權並掃描' }}
          </button>
          <button
            type="button"
            class="h-9.5 px-4.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[13px] font-semibold border-0 am-tap"
            @click="pickFolder"
          >
            選資料夾
          </button>
        </div>
      </div>

      <div v-else-if="scanning && !tracks.length" class="mt-6 rounded-[22px] bg-[var(--bg-card)] p-6 text-center text-[13px] text-[var(--text-secondary)] shadow-xs">
        正在掃描本地音樂…
      </div>

      <!-- 歌曲清單 -->
      <template v-else-if="tab === 'songs'">
        <div v-if="visibleSongs.length" class="mt-4 rounded-[22px] bg-[var(--bg-card)] shadow-xs overflow-hidden" data-local-song-list>
          <SongRow
            v-for="(song, i) in visibleSongs"
            :key="song.id"
            :song="song"
            :index="i"
            show-duration
            @play="playFrom(visibleSongs, $event)"
          />
        </div>
        <p v-else class="mt-6 text-center text-[13px] text-[var(--text-secondary)]">找不到符合的歌曲。</p>
        <button
          v-if="filtered.length > visibleLimit"
          type="button"
          class="mt-4 w-full h-10 rounded-full bg-[var(--bg-card)] border border-[var(--hairline)] text-[13px] font-semibold text-[var(--text-primary)] am-tap tabular-nums"
          @click="visibleLimit += PAGE_SIZE"
        >
          載入更多（已顯示 {{ visibleLimit }} / {{ filtered.length }} 首）
        </button>
      </template>

      <!-- 專輯／歌手／資料夾分組 -->
      <template v-else>
        <div v-if="groups.length" class="mt-4 grid grid-cols-2 gap-3" data-local-group-grid>
          <button
            v-for="g in groups"
            :key="g.key"
            type="button"
            class="rounded-[20px] bg-[var(--bg-card)] border-0 shadow-xs p-3 text-left am-tap"
            @click="openGroup(g)"
          >
            <div class="aspect-square rounded-[14px] overflow-hidden bg-[var(--bg-subtle)] flex items-center justify-center">
              <img v-if="g.coverUrl" :src="g.coverUrl" :alt="g.title" loading="lazy" class="w-full h-full object-cover" />
              <Icon v-else :icon="iconMusic" class="w-8 h-8 text-[var(--text-tertiary)]" />
            </div>
            <div class="mt-2.5 text-[13.5px] font-semibold text-[var(--text-primary)] leading-snug line-clamp-2">{{ g.title }}</div>
            <div class="text-[11.5px] text-[var(--text-secondary)] mt-0.5 truncate tabular-nums">{{ g.subtitle }}</div>
          </button>
        </div>
        <p v-else class="mt-6 text-center text-[13px] text-[var(--text-secondary)]">找不到符合的項目。</p>
      </template>
    </div>
  </div>
</template>
