import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { AudioQuality, ParsedLyrics, Song } from '@/types/music';
import { echoSystem } from '@/native/echoSystem';
import { isDesktopRuntime } from '@/platform/runtime';
import { tauriSystemBridge } from '@/platform/tauriBridges';
import { fetchLyricsForSong } from '@/services/playback/krcParser';
import { resolvePlayableStream } from '@/services/playback/urlResolver';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';

export type DesktopDownloadStatus =
  | 'queued'
  | 'resolving'
  | 'downloading'
  | 'tagging'
  | 'paused'
  | 'done'
  | 'cancelled'
  | 'error';

export type DownloadFileNameFormat = 'artist-title' | 'title-artist' | 'title';

export interface DesktopDownloadTask {
  id: string;
  song: Song;
  quality: AudioQuality;
  status: DesktopDownloadStatus;
  stageDetail: string;
  progress: number;
  receivedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  savedPath: string;
  contentUri: string;
  subfolder?: string;
  errorMessage: string;
  createdAt: number;
  completedAt?: number;
  lrcWritten?: boolean;
  tagged?: boolean;
  forceUnblock?: boolean;
  unblocked?: boolean;
}

export interface EnqueueSongsOptions {
  quality?: AudioQuality;
  subfolder?: string;
  startPaused?: boolean;
  skipExisting?: boolean;
}

interface PersistedDownloadState {
  downloadDir: string;
  preferredQuality?: AudioQuality;
  fileNameFormat?: DownloadFileNameFormat;
  maxConcurrency?: number;
  embedTags?: boolean;
  writeLrc?: boolean;
  preferBilingualLrc?: boolean;
  useUnblockFallback?: boolean;
  playlistSubfolder?: boolean;
  skipExisting?: boolean;
  history: DesktopDownloadTask[];
}

const STORAGE_KEY = 'desktop.downloads.v1';
const LOCAL_FOLDERS_KV_KEY = 'desktop.localFolders.v1';

function inferExtensionFromUrl(url: string, quality: AudioQuality): string {
  const clean = String(url || '').split('?')[0].toLowerCase();
  if (clean.endsWith('.flac')) return 'flac';
  if (clean.endsWith('.wav')) return 'wav';
  if (clean.endsWith('.m4a')) return 'm4a';
  if (clean.endsWith('.ogg')) return 'ogg';
  if (clean.endsWith('.aac')) return 'aac';
  if (clean.endsWith('.mp3')) return 'mp3';
  return quality === 'flac' || quality === 'high' ? 'flac' : 'mp3';
}

export function formatDownloadBaseFileName(
  song: Pick<Song, 'title' | 'artist'>,
  format: DownloadFileNameFormat = 'artist-title',
): string {
  const title = (song.title || '').trim() || 'Track';
  const artist = (song.artist || '').trim();
  if (format === 'title') return title;
  if (format === 'title-artist') return artist ? `${title} - ${artist}` : title;
  return artist ? `${artist} - ${title}` : title;
}

function formatLrcTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const mins = Math.floor(clamped / 60000);
  const secs = Math.floor((clamped % 60000) / 1000);
  const cs = Math.floor((clamped % 1000) / 10);
  return `[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`;
}

export function serializeParsedLyricsToLrc(
  parsed: ParsedLyrics | null | undefined,
  song?: Partial<Song>,
  includeTranslation = true,
): string {
  if (!parsed?.lines?.length) return '';
  const out: string[] = [];
  if (song?.title) out.push(`[ti:${song.title}]`);
  if (song?.artist) out.push(`[ar:${song.artist}]`);
  if (song?.album) out.push(`[al:${song.album}]`);
  for (const line of parsed.lines) {
    const text = (line.text || '').trim();
    if (!text) continue;
    const tag = formatLrcTimestamp(line.startMs);
    out.push(`${tag}${text}`);
    if (includeTranslation) {
      const tr = (line.translation || '').trim();
      if (tr) {
        out.push(`${tag}${tr}`);
      }
    }
  }
  return out.join('\n');
}

function normalizeSongIdentity(song: Pick<Song, 'id' | 'hash' | 'title' | 'artist'>): {
  hashKey: string;
  metaKey: string;
} {
  const hashKey = (song.hash || '').trim().toLowerCase();
  const metaKey = `${(song.title || '').trim().toLowerCase()}::${(song.artist || '').trim().toLowerCase()}`;
  return { hashKey, metaKey };
}

export const useDesktopDownloadStore = defineStore('desktopDownloads', () => {
  const tasks = ref<DesktopDownloadTask[]>([]);
  const downloadDir = ref<string>('');
  const preferredQuality = ref<AudioQuality>('flac');
  const fileNameFormat = ref<DownloadFileNameFormat>('artist-title');
  const maxConcurrency = ref<number>(3);
  const embedTags = ref<boolean>(true);
  const writeLrc = ref<boolean>(true);
  const preferBilingualLrc = ref<boolean>(true);
  const useUnblockFallback = ref<boolean>(true);
  const playlistSubfolder = ref<boolean>(false);
  const skipExisting = ref<boolean>(true);
  const hydrated = ref(false);

  // Non-reactive external runtime tracking (avoids Vue 3 Proxy comparison issues)
  let listenerBound = false;
  const runningTaskIds = new Set<string>();

  const activeTasks = computed(() =>
    tasks.value.filter(
      (t) =>
        t.status === 'queued' ||
        t.status === 'resolving' ||
        t.status === 'downloading' ||
        t.status === 'tagging' ||
        t.status === 'paused' ||
        t.status === 'error',
    ),
  );
  const runningTasks = computed(() =>
    tasks.value.filter(
      (t) => t.status === 'queued' || t.status === 'resolving' || t.status === 'downloading' || t.status === 'tagging',
    ),
  );
  const completedTasks = computed(() => tasks.value.filter((t) => t.status === 'done'));
  const pausedTasks = computed(() => tasks.value.filter((t) => t.status === 'paused'));
  const failedTasks = computed(() => tasks.value.filter((t) => t.status === 'error' || t.status === 'cancelled'));

  const activeCount = computed(() => runningTasks.value.length);
  const activeTabCount = computed(() => activeTasks.value.length);
  const pausedCount = computed(() => pausedTasks.value.length);
  const failedCount = computed(() => failedTasks.value.length);
  const totalCompletedBytes = computed(() =>
    completedTasks.value.reduce((acc, t) => acc + Math.max(0, Number(t.totalBytes || t.receivedBytes || 0)), 0),
  );
  const currentTotalSpeedBytesPerSec = computed(() =>
    runningTasks.value.reduce((acc, t) => acc + Math.max(0, Number(t.speedBytesPerSec || 0)), 0),
  );

  function isSongAlreadyDownloaded(song: Pick<Song, 'id' | 'hash' | 'title' | 'artist'>): boolean {
    const target = normalizeSongIdentity(song);
    return completedTasks.value.some((t) => {
      const existing = normalizeSongIdentity(t.song);
      if (target.hashKey && existing.hashKey && target.hashKey === existing.hashKey) return true;
      return target.metaKey !== '::' && target.metaKey === existing.metaKey;
    });
  }

  async function persist() {
    const history = tasks.value
      .filter((t) => t.status === 'done' || t.status === 'error' || t.status === 'paused' || t.status === 'cancelled')
      .slice(0, 200);
    await echoSystem
      .kvSetJson(STORAGE_KEY, {
        downloadDir: downloadDir.value,
        preferredQuality: preferredQuality.value,
        fileNameFormat: fileNameFormat.value,
        maxConcurrency: maxConcurrency.value,
        embedTags: embedTags.value,
        writeLrc: writeLrc.value,
        preferBilingualLrc: preferBilingualLrc.value,
        useUnblockFallback: useUnblockFallback.value,
        playlistSubfolder: playlistSubfolder.value,
        skipExisting: skipExisting.value,
        history,
      })
      .catch(() => {});
  }

  async function ensureInitialized() {
    if (!hydrated.value) {
      hydrated.value = true;
      const saved = await echoSystem.kvGetJson<PersistedDownloadState | null>(STORAGE_KEY, null).catch(() => null);
      if (saved) {
        downloadDir.value = String(saved.downloadDir || '').trim();
        if (saved.preferredQuality) preferredQuality.value = saved.preferredQuality;
        if (saved.fileNameFormat) fileNameFormat.value = saved.fileNameFormat;
        if (typeof saved.maxConcurrency === 'number') {
          maxConcurrency.value = Math.max(1, Math.min(4, Math.round(saved.maxConcurrency)));
        }
        if (typeof saved.embedTags === 'boolean') embedTags.value = saved.embedTags;
        if (typeof saved.writeLrc === 'boolean') writeLrc.value = saved.writeLrc;
        if (typeof saved.preferBilingualLrc === 'boolean') preferBilingualLrc.value = saved.preferBilingualLrc;
        if (typeof saved.useUnblockFallback === 'boolean') useUnblockFallback.value = saved.useUnblockFallback;
        if (typeof saved.playlistSubfolder === 'boolean') playlistSubfolder.value = saved.playlistSubfolder;
        if (typeof saved.skipExisting === 'boolean') skipExisting.value = saved.skipExisting;
        if (Array.isArray(saved.history)) {
          const existingIds = new Set(tasks.value.map((t) => t.id));
          const restored = saved.history
            .filter((h) => h?.id && !existingIds.has(h.id))
            .map((h) => ({ ...h, stageDetail: h.stageDetail || '' }));
          tasks.value = [...tasks.value, ...restored];
        }
      }
    }

    if (!listenerBound && isDesktopRuntime()) {
      listenerBound = true;
      void echoSystem.onAudioDownloadProgress((ev) => {
        const target = tasks.value.find((t) => t.id === ev.taskId);
        if (!target || target.status === 'paused' || target.status === 'cancelled') return;
        target.receivedBytes = Number(ev.receivedBytes || 0);
        target.totalBytes = Number(ev.totalBytes || 0);
        target.speedBytesPerSec = Number(ev.speedBytesPerSec || 0);
        if (ev.stage === 'tagging') {
          target.status = 'tagging';
          target.stageDetail = '写入封面与音频标签…';
          target.progress = 98;
        } else {
          target.status = 'downloading';
          target.stageDetail = '原生流式下载中…';
          target.progress =
            target.totalBytes > 0
              ? Math.max(1, Math.min(97, Math.round((target.receivedBytes / target.totalBytes) * 100)))
              : 15;
        }
      });
    }
  }

  function setPreferredQuality(q: AudioQuality) {
    preferredQuality.value = q;
    void persist();
  }

  function setFileNameFormat(fmt: DownloadFileNameFormat) {
    fileNameFormat.value = fmt;
    void persist();
  }

  function setMaxConcurrency(n: number) {
    maxConcurrency.value = Math.max(1, Math.min(4, Math.round(n)));
    void persist();
    pumpQueue();
  }

  function setEmbedTags(val: boolean) {
    embedTags.value = val;
    void persist();
  }

  function setWriteLrc(val: boolean) {
    writeLrc.value = val;
    void persist();
  }

  function setPreferBilingualLrc(val: boolean) {
    preferBilingualLrc.value = val;
    void persist();
  }

  function setUseUnblockFallback(val: boolean) {
    useUnblockFallback.value = val;
    void persist();
  }

  function setPlaylistSubfolder(val: boolean) {
    playlistSubfolder.value = val;
    void persist();
  }

  function setSkipExisting(val: boolean) {
    skipExisting.value = val;
    void persist();
  }

  function pumpQueue() {
    const cap = Math.max(1, Math.min(4, maxConcurrency.value || 3));
    while (runningTaskIds.size < cap) {
      const next = tasks.value.find((t) => t.status === 'queued' && !runningTaskIds.has(t.id));
      if (!next) break;
      runningTaskIds.add(next.id);
      void runTask(next).finally(() => {
        runningTaskIds.delete(next.id);
        pumpQueue();
      });
    }
  }

  function isTaskInterrupted(task: DesktopDownloadTask): boolean {
    return task.status === 'paused' || task.status === 'cancelled';
  }

  async function runTask(task: DesktopDownloadTask) {
    if (!isDesktopRuntime()) {
      task.status = 'error';
      task.stageDetail = '';
      task.errorMessage = '原生流式下载仅支持桌面客户端运行';
      return;
    }

    try {
      task.status = 'resolving';
      task.errorMessage = '';
      task.progress = 3;
      task.stageDetail = task.forceUnblock
        ? '正在尝试多源解灰换源…'
        : `正在解析 ${task.quality.toUpperCase()} 音源…`;

      const stream = await resolvePlayableStream(task.song, task.quality, {
        enableUnblock: task.forceUnblock ? true : useUnblockFallback.value,
        bypassCache: Boolean(task.forceUnblock),
        forceUnblock: Boolean(task.forceUnblock),
      });

      if (isTaskInterrupted(task)) return;
      if (!stream?.url) {
        throw new Error('无法获取该曲目的可下载音频流，可点击「换源重下」尝试解灰');
      }

      task.unblocked = Boolean(stream.isUnblocked || task.forceUnblock);

      let lrcContent = '';
      if (writeLrc.value || embedTags.value) {
        task.stageDetail = '正在匹配双语歌词…';
        const parsed = await fetchLyricsForSong(task.song).catch(() => null);
        lrcContent = serializeParsedLyricsToLrc(parsed, task.song, preferBilingualLrc.value);
      }

      if (isTaskInterrupted(task)) return;

      const ext = inferExtensionFromUrl(stream.url, stream.quality || task.quality);
      const baseFileName = formatDownloadBaseFileName(task.song, fileNameFormat.value);
      const subfolder = task.subfolder ? `MELUNE/${task.subfolder}` : 'MIYIN';

      task.status = 'downloading';
      task.stageDetail = '连接下载服务器…';
      task.progress = 6;

      const res = await echoSystem.downloadAudioFile({
        taskId: task.id,
        url: stream.url,
        headers: stream.headers,
        baseFileName,
        ext,
        subfolder,
        safTreeUri: downloadDir.value || undefined,
        skipExisting: skipExisting.value,
        embedTags: embedTags.value,
        title: task.song.title,
        artist: task.song.artist,
        album: task.song.album,
        coverUrl: task.song.coverUrl,
        lyricsText: embedTags.value && lrcContent ? lrcContent : undefined,
        writeLrc: writeLrc.value && Boolean(lrcContent),
        lrcContent: writeLrc.value && lrcContent ? lrcContent : undefined,
      });

      if (isTaskInterrupted(task)) return;
      task.status = 'done';
      task.stageDetail = res.skipped ? '本地文件已存在（已跳过）' : '下载与标签写入完成';
      task.progress = 100;
      task.savedPath = res.savedPath || '';
      task.contentUri = res.contentUri || '';
      task.receivedBytes = res.bytesWritten || task.receivedBytes;
      task.totalBytes = res.bytesWritten || task.totalBytes;
      task.speedBytesPerSec = 0;
      task.tagged = Boolean(res.tagged);
      task.lrcWritten = Boolean(res.lrcWritten);
      task.completedAt = Date.now();
      void persist();
    } catch (err: any) {
      if (isTaskInterrupted(task)) return;
      task.status = 'error';
      task.stageDetail = '';
      task.speedBytesPerSec = 0;
      task.errorMessage = err?.message || '下载失败，请稍后重试';
      void persist();
    }
  }

  async function enqueueSongs(
    songs: Song[],
    qualityOrOptions?: AudioQuality | EnqueueSongsOptions,
  ): Promise<number> {
    await ensureInitialized();
    const ui = useUiStore();
    const opts: EnqueueSongsOptions =
      typeof qualityOrOptions === 'string'
        ? { quality: qualityOrOptions }
        : qualityOrOptions || {};
    const q = opts.quality || preferredQuality.value || 'flac';
    const shouldSkipDone = opts.skipExisting ?? skipExisting.value;
    const valid = songs.filter((s) => Boolean(s && (s.hash || s.resolvedUrl)));
    if (!valid.length) return 0;

    let added = 0;
    let skippedDone = 0;
    for (const song of valid) {
      if (shouldSkipDone && isSongAlreadyDownloaded(song)) {
        skippedDone += 1;
        continue;
      }
      const key = (song.hash || song.id).toLowerCase();
      const dupActive = tasks.value.find(
        (t) =>
          (t.song.hash || t.song.id).toLowerCase() === key &&
          (t.status === 'queued' ||
            t.status === 'resolving' ||
            t.status === 'downloading' ||
            t.status === 'tagging' ||
            t.status === 'paused'),
      );
      if (dupActive) continue;

      tasks.value.unshift({
        id: `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        song: { ...song },
        quality: q,
        status: opts.startPaused ? 'paused' : 'queued',
        stageDetail: opts.startPaused ? '已暂停加入队列' : '排队等待下载…',
        progress: 0,
        receivedBytes: 0,
        totalBytes: 0,
        speedBytesPerSec: 0,
        savedPath: '',
        contentUri: '',
        subfolder: opts.subfolder?.trim() || undefined,
        errorMessage: '',
        createdAt: Date.now(),
      });
      added += 1;
    }

    if (added > 0) {
      const skipNote = skippedDone > 0 ? `（已自动跳过 ${skippedDone} 首已下载）` : '';
      ui.showToast(
        opts.startPaused
          ? `已以暂停状态加入 ${added} 首歌曲${skipNote}`
          : `已添加 ${added} 首歌曲至下载队列${skipNote}`,
      );
      if (!opts.startPaused) {
        pumpQueue();
      } else {
        void persist();
      }
    } else if (skippedDone > 0) {
      ui.showToast(`所选 ${skippedDone} 首歌曲均已下载完成`);
    }
    return added;
  }

  async function pauseTask(taskId: string) {
    const target = tasks.value.find((t) => t.id === taskId);
    if (!target) return;
    if (
      target.status !== 'queued' &&
      target.status !== 'resolving' &&
      target.status !== 'downloading' &&
      target.status !== 'tagging'
    ) {
      return;
    }
    target.status = 'paused';
    target.stageDetail = '已暂停';
    target.speedBytesPerSec = 0;
    if (isDesktopRuntime()) {
      await echoSystem.cancelAudioDownload(taskId).catch(() => {});
    }
    void persist();
  }

  function resumeTask(taskId: string) {
    const target = tasks.value.find((t) => t.id === taskId);
    if (!target) return;
    if (target.status !== 'paused' && target.status !== 'error' && target.status !== 'cancelled') return;
    target.status = 'queued';
    target.stageDetail = '重新排队中…';
    target.errorMessage = '';
    pumpQueue();
  }

  async function cancelTask(taskId: string) {
    const target = tasks.value.find((t) => t.id === taskId);
    if (!target) return;
    target.status = 'cancelled';
    target.stageDetail = '已取消';
    target.speedBytesPerSec = 0;
    if (isDesktopRuntime()) {
      await echoSystem.cancelAudioDownload(taskId).catch(() => {});
    }
    void persist();
  }

  function retryTask(taskId: string) {
    const target = tasks.value.find((t) => t.id === taskId);
    if (!target) return;
    target.forceUnblock = false;
    target.status = 'queued';
    target.stageDetail = '重新排队中…';
    target.progress = 0;
    target.errorMessage = '';
    pumpQueue();
  }

  function retryWithUnblock(taskId: string) {
    const target = tasks.value.find((t) => t.id === taskId);
    if (!target) return;
    target.forceUnblock = true;
    target.status = 'queued';
    target.stageDetail = '排队使用解灰换源…';
    target.progress = 0;
    target.errorMessage = '';
    pumpQueue();
  }

  async function pauseAll() {
    const targets = tasks.value.filter(
      (t) => t.status === 'queued' || t.status === 'resolving' || t.status === 'downloading' || t.status === 'tagging',
    );
    await Promise.all(targets.map((t) => pauseTask(t.id)));
  }

  function resumeAll() {
    let resumed = 0;
    for (const t of tasks.value) {
      if (t.status === 'paused') {
        t.status = 'queued';
        t.stageDetail = '重新排队中…';
        resumed += 1;
      }
    }
    if (resumed > 0) pumpQueue();
  }

  async function cancelAllActive() {
    const targets = tasks.value.filter(
      (t) =>
        t.status === 'queued' ||
        t.status === 'resolving' ||
        t.status === 'downloading' ||
        t.status === 'tagging' ||
        t.status === 'paused',
    );
    await Promise.all(targets.map((t) => cancelTask(t.id)));
  }

  function retryAllFailed(): number {
    let count = 0;
    for (const task of tasks.value) {
      if (task.status === 'error' || task.status === 'cancelled') {
        task.status = 'queued';
        task.stageDetail = '重新排队中…';
        task.progress = 0;
        task.errorMessage = '';
        count += 1;
      }
    }
    if (count > 0) pumpQueue();
    return count;
  }

  async function batchPause(ids: string[]) {
    const set = new Set(ids);
    await Promise.all(tasks.value.filter((t) => set.has(t.id)).map((t) => pauseTask(t.id)));
  }

  function batchResume(ids: string[]) {
    const set = new Set(ids);
    let count = 0;
    for (const t of tasks.value) {
      if (set.has(t.id) && (t.status === 'paused' || t.status === 'error' || t.status === 'cancelled')) {
        t.status = 'queued';
        t.stageDetail = '重新排队中…';
        t.errorMessage = '';
        count += 1;
      }
    }
    if (count > 0) pumpQueue();
  }

  async function batchCancel(ids: string[]) {
    const set = new Set(ids);
    await Promise.all(tasks.value.filter((t) => set.has(t.id)).map((t) => cancelTask(t.id)));
  }

  function batchRemove(ids: string[]) {
    const set = new Set(ids);
    tasks.value = tasks.value.filter((t) => !set.has(t.id));
    void persist();
  }

  function removeTask(taskId: string) {
    tasks.value = tasks.value.filter((t) => t.id !== taskId);
    void persist();
  }

  function clearFinished() {
    tasks.value = tasks.value.filter(
      (t) =>
        t.status === 'queued' ||
        t.status === 'resolving' ||
        t.status === 'downloading' ||
        t.status === 'tagging' ||
        t.status === 'paused',
    );
    void persist();
  }

  async function pickDownloadDir(): Promise<string> {
    await ensureInitialized();
    const res = await echoSystem.pickLocalAudioFolder();
    if (!res.cancelled && res.path) {
      downloadDir.value = res.path;
      await persist();
      return res.path;
    }
    return downloadDir.value;
  }

  async function openDownloadDir() {
    if (!isDesktopRuntime()) return;
    await tauriSystemBridge.openFolder(downloadDir.value || '').catch(() => {});
  }

  async function revealTaskFile(task: DesktopDownloadTask) {
    if (!isDesktopRuntime()) return;
    const target = task.savedPath || task.contentUri || downloadDir.value;
    if (target) {
      await echoSystem.revealFileInFolder(target).catch(() => {});
    }
  }

  async function linkDownloadDirToLocalLibrary(): Promise<boolean> {
    await ensureInitialized();
    const ui = useUiStore();
    const targetDir = downloadDir.value.trim();
    if (!targetDir) {
      ui.showToast('默认下载目录（Music/MIYIN）已自动包含在本地音乐扫描范围内');
      return true;
    }
    const existing = await echoSystem.kvGetJson<string[]>(LOCAL_FOLDERS_KV_KEY, []).catch(() => []);
    const list = Array.isArray(existing) ? existing.filter((s) => typeof s === 'string' && s.trim()) : [];
    if (!list.includes(targetDir)) {
      await echoSystem.kvSetJson(LOCAL_FOLDERS_KV_KEY, [...list, targetDir]).catch(() => {});
    }
    ui.showToast('已将下载目录同步添加至本地音乐扫描列表');
    return true;
  }

  function playDownloadedTask(task: DesktopDownloadTask) {
    const player = usePlayerStore();
    if (task.contentUri) {
      void player.playSong({
        ...task.song,
        resolvedUrl: task.contentUri,
        resolvedQuality: task.quality,
        sourceTag: `本地下载 ${task.quality.toUpperCase()}`,
      });
    } else {
      void player.playSong(task.song);
    }
  }

  return {
    tasks,
    downloadDir,
    preferredQuality,
    fileNameFormat,
    maxConcurrency,
    embedTags,
    writeLrc,
    preferBilingualLrc,
    useUnblockFallback,
    playlistSubfolder,
    skipExisting,
    activeTasks,
    runningTasks,
    completedTasks,
    pausedTasks,
    failedTasks,
    activeCount,
    activeTabCount,
    pausedCount,
    failedCount,
    totalCompletedBytes,
    currentTotalSpeedBytesPerSec,
    isSongAlreadyDownloaded,
    ensureInitialized,
    setPreferredQuality,
    setFileNameFormat,
    setMaxConcurrency,
    setEmbedTags,
    setWriteLrc,
    setPreferBilingualLrc,
    setUseUnblockFallback,
    setPlaylistSubfolder,
    setSkipExisting,
    enqueueSongs,
    pauseTask,
    resumeTask,
    cancelTask,
    retryTask,
    retryWithUnblock,
    pauseAll,
    resumeAll,
    cancelAllActive,
    retryAllFailed,
    batchPause,
    batchResume,
    batchCancel,
    batchRemove,
    removeTask,
    clearFinished,
    pickDownloadDir,
    openDownloadDir,
    revealTaskFile,
    linkDownloadDirToLocalLibrary,
    playDownloadedTask,
  };
});
