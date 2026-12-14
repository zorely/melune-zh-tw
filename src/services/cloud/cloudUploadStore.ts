import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import CryptoJS from 'crypto-js';
import { echoSystem } from '@/native/echoSystem';
import { kugouApi } from '@/services/kugou/kugouEngine';
import type { Song } from '@/types/music';

export const MAX_CLOUD_UPLOAD_BYTES = 100 * 1024 * 1024;
export const CLOUD_UPLOAD_EXTENSIONS = new Set([
  'mp3',
  'flac',
  'wav',
  'm4a',
  'aac',
  'ogg',
  'ape',
  'wma',
  'opus',
]);

export type CloudUploadTaskStatus =
  | 'queued'
  | 'probing'
  | 'matching'
  | 'uploading'
  | 'committing'
  | 'done'
  | 'error'
  | 'cancelled';

export interface CloudManualMatchInfo {
  hashStd: string;
  audioId?: number;
  albumAudioId?: number;
  authorName: string;
  trackName: string;
  coverUrl?: string;
}

export interface CloudUploadTask {
  id: string;
  sourceKind: 'native' | 'web-file';
  pathOrUri?: string;
  webFile?: File;
  fileName: string;
  title: string;
  artist: string;
  ext: string;
  sizeBytes: number;
  status: CloudUploadTaskStatus;
  percent: number;
  uploadedBytes: number;
  speedBytesPerSec: number;
  partLabel: string;
  instantUpload: boolean;
  matched: boolean;
  manualMatch?: CloudManualMatchInfo;
  message: string;
  createdAt: number;
}

export interface CloudUploadValidationResult {
  valid: boolean;
  ext: string;
  reason?: string;
}

export function extractFileExtension(fileName: string): string {
  const clean = String(fileName || '').trim();
  const idx = clean.lastIndexOf('.');
  if (idx < 0 || idx === clean.length - 1) return '';
  return clean.slice(idx + 1).toLowerCase();
}

export function validateCloudUploadCandidate(
  fileName: string,
  sizeBytes: number,
): CloudUploadValidationResult {
  const ext = extractFileExtension(fileName);
  if (!ext || !CLOUD_UPLOAD_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      ext,
      reason: `不支援 .${ext || '未知'} 格式（支援 MP3/FLAC/WAV/M4A/AAC/OGG/APE/WMA/OPUS）`,
    };
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { valid: false, ext, reason: '檔案為空或無法讀取大小' };
  }
  if (sizeBytes > MAX_CLOUD_UPLOAD_BYTES) {
    return { valid: false, ext, reason: '單檔案大小超過 100MB 雲端硬碟上限' };
  }
  return { valid: true, ext };
}

export function inferCloudBitrateCode(bitrateKbps: number, ext: string): number {
  const lower = ext.toLowerCase();
  if (lower === 'flac' || lower === 'wav' || lower === 'ape' || bitrateKbps >= 700) return 5;
  if (bitrateKbps >= 256) return 4;
  return 2;
}

export function formatCloudFileSize(bytes?: number): string {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 MB';
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

export function formatUploadSpeed(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return '';
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
}

export function parseArtistTitleFromFileName(fileName: string): { artist: string; title: string } {
  const stem = String(fileName || '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.[^.]+$/, '')
    .trim();
  const dashIdx = stem.indexOf(' - ');
  if (dashIdx > 0 && dashIdx < stem.length - 3) {
    return {
      artist: stem.slice(0, dashIdx).trim(),
      title: stem.slice(dashIdx + 3).trim(),
    };
  }
  return { artist: '', title: stem || '未命名音訊' };
}

async function computeWebFileMd5Streaming(file: File, signal?: AbortSignal): Promise<string> {
  const CHUNK_SIZE = 1024 * 1024;
  const hasher = CryptoJS.algo.MD5.create();
  for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
    if (signal?.aborted) {
      const err = new Error('上傳已取消');
      err.name = 'AbortError';
      throw err;
    }
    const buf = await file.slice(offset, Math.min(file.size, offset + CHUNK_SIZE)).arrayBuffer();
    const u8 = new Uint8Array(buf);
    const words: number[] = [];
    for (let i = 0; i < u8.length; i += 1) {
      words[i >>> 2] = (words[i >>> 2] || 0) | (u8[i] << (24 - (i % 4) * 8));
    }
    hasher.update(CryptoJS.lib.WordArray.create(words, u8.length));
  }
  return hasher.finalize().toString(CryptoJS.enc.Hex).toLowerCase();
}

async function readWebFileSliceBase64(file: File, offset: number, length: number): Promise<{ base64: string; bytesRead: number }> {
  const slice = file.slice(offset, Math.min(file.size, offset + length));
  const buf = await slice.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + step)));
  }
  return { base64: btoa(bin), bytesRead: bytes.length };
}

export function songToManualMatch(song: Song): CloudManualMatchInfo {
  return {
    hashStd: song.hash,
    audioId: song.fileId || undefined,
    albumAudioId: song.mixSongId || undefined,
    authorName: song.artist || '',
    trackName: song.title || '',
    coverUrl: song.coverUrl || undefined,
  };
}

let seqCounter = 0;

export const useCloudUploadStore = defineStore('cloudUpload', () => {
  const tasks = ref<CloudUploadTask[]>([]);
  const listVer = ref(0);
  const controllers = new Map<string, AbortController>();
  const refreshCallbacks = new Set<() => void>();
  let activeWorkers = 0;
  const MAX_CONCURRENCY = 2;

  const activeCount = computed(
    () =>
      tasks.value.filter(
        (t) =>
          t.status === 'queued' ||
          t.status === 'probing' ||
          t.status === 'matching' ||
          t.status === 'uploading' ||
          t.status === 'committing',
      ).length,
  );
  const doneCount = computed(() => tasks.value.filter((t) => t.status === 'done').length);
  const failedCount = computed(() => tasks.value.filter((t) => t.status === 'error').length);
  const isUploading = computed(() => activeCount.value > 0);

  function setCloudListVer(ver: number): void {
    if (Number.isFinite(ver) && ver > 0) listVer.value = ver;
  }

  function onCloudUploaded(cb: () => void): () => void {
    refreshCallbacks.add(cb);
    return () => {
      refreshCallbacks.delete(cb);
    };
  }

  function triggerCloudRefresh(): void {
    for (const cb of refreshCallbacks) {
      try {
        cb();
      } catch {
        // non-fatal
      }
    }
  }

  function pumpQueue(): void {
    while (activeWorkers < MAX_CONCURRENCY) {
      const next = tasks.value.find((t) => t.status === 'queued');
      if (!next) break;
      activeWorkers += 1;
      void runTask(next).finally(() => {
        activeWorkers = Math.max(0, activeWorkers - 1);
        pumpQueue();
      });
    }
  }

  async function runTask(task: CloudUploadTask): Promise<void> {
    const controller = new AbortController();
    controllers.set(task.id, controller);
    try {
      task.status = 'probing';
      task.percent = 2;
      task.message = '正在計算 MD5 與音訊資訊…';

      let md5 = '';
      let sizeBytes = task.sizeBytes;
      let ext = task.ext;
      let title = task.title;
      let artist = task.artist;
      let durationMs = 0;
      let bitrateKbps = 320;
      let readSlice: (offset: number, length: number) => Promise<{ base64: string; bytesRead: number }>;

      if (task.sourceKind === 'native' && task.pathOrUri) {
        const probe = await echoSystem.probeUploadAudioFile(task.pathOrUri);
        task.fileName = probe.fileName || task.fileName;
        task.sizeBytes = probe.sizeBytes;
        task.ext = probe.ext || task.ext;
        if (!probe.supported) {
          throw new Error(`不支援的音訊格式 (.${probe.ext || '未知'})`);
        }
        if (probe.tooLarge || probe.sizeBytes > MAX_CLOUD_UPLOAD_BYTES) {
          throw new Error('單檔案超過 100MB 雲端硬碟限制');
        }
        md5 = probe.md5;
        sizeBytes = probe.sizeBytes;
        ext = probe.ext;
        title = probe.title || task.title;
        artist = probe.artist || task.artist;
        durationMs = probe.durationMs || 0;
        bitrateKbps = probe.bitrateKbps || 320;
        task.title = task.manualMatch?.trackName || title;
        task.artist = task.manualMatch?.authorName || artist;
        const targetPath = task.pathOrUri;
        readSlice = (offset, length) => echoSystem.readAudioFileSliceBase64(targetPath, offset, length);
      } else if (task.sourceKind === 'web-file' && task.webFile) {
        const check = validateCloudUploadCandidate(task.webFile.name, task.webFile.size);
        if (!check.valid) {
          throw new Error(check.reason || '不支援的檔案');
        }
        md5 = await computeWebFileMd5Streaming(task.webFile, controller.signal);
        sizeBytes = task.webFile.size;
        ext = check.ext;
        const f = task.webFile;
        readSlice = (offset, length) => readWebFileSliceBase64(f, offset, length);
      } else {
        throw new Error('缺少有效上傳檔案源');
      }

      const result = await kugouApi.uploadCloudTrackStepByStep(
        {
          fileMd5: md5,
          fileSizeBytes: sizeBytes,
          ext,
          fileName: task.fileName,
          title,
          artist,
          durationMs,
          bitrateCode: inferCloudBitrateCode(bitrateKbps, ext),
          listVer: listVer.value,
          autoMatch: !task.manualMatch,
          manualMatch: task.manualMatch
            ? {
                hashStd: task.manualMatch.hashStd,
                audioId: task.manualMatch.audioId,
                albumAudioId: task.manualMatch.albumAudioId,
                authorName: task.manualMatch.authorName,
                trackName: task.manualMatch.trackName,
              }
            : undefined,
          readSliceBase64: readSlice,
        },
        (ev) => {
          task.percent = ev.percent;
          task.uploadedBytes = ev.uploadedBytes;
          task.speedBytesPerSec = ev.speedBytesPerSec || 0;
          if (ev.stage === 'matching') {
            task.status = 'matching';
            task.message = '正在匹配酷狗曲庫資訊…';
          } else if (ev.stage === 'auth' || ev.stage === 'initiating') {
            task.status = 'uploading';
            task.message = '正在連線雲端硬碟上傳節點…';
          } else if (ev.stage === 'uploading') {
            task.status = 'uploading';
            task.partLabel = ev.totalParts ? `${ev.part || 1}/${ev.totalParts} 片` : '';
            const spd = formatUploadSpeed(ev.speedBytesPerSec || 0);
            task.message = spd ? `上傳中 ${ev.percent}% · ${spd}` : `上傳中 ${ev.percent}%`;
          } else if (ev.stage === 'instant') {
            task.status = 'committing';
            task.instantUpload = true;
            task.message = '命中雲端秒傳，正在入庫…';
          } else if (ev.stage === 'completing' || ev.stage === 'committing') {
            task.status = 'committing';
            task.message = '正在寫入個人雲端硬碟曲庫…';
          }
        },
        controller.signal,
      );

      task.status = 'done';
      task.percent = 100;
      task.uploadedBytes = sizeBytes;
      task.instantUpload = result.instantUpload;
      task.matched = result.matched;
      task.message = result.instantUpload
        ? result.matched
          ? '秒傳成功 · 已匹配封面歌詞'
          : '雲端秒傳成功'
        : result.matched
          ? '上傳完成 · 已匹配封面歌詞'
          : '上傳完成';
      triggerCloudRefresh();
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        task.status = 'cancelled';
        task.message = '已取消上傳';
      } else {
        task.status = 'error';
        task.message = String(err?.message || '上傳失敗，請稍後重試');
      }
    } finally {
      controllers.delete(task.id);
    }
  }

  function enqueueNativePaths(
    paths: string[],
    options?: {
      manualMatch?: CloudManualMatchInfo;
      hints?: Record<string, { fileName?: string; title?: string; artist?: string; sizeBytes?: number }>;
    },
  ): number {
    let added = 0;
    for (const rawPath of paths) {
      const clean = String(rawPath || '').trim();
      if (!clean) continue;
      const hint = options?.hints?.[clean];
      const fallbackName = hint?.fileName || clean.split(/[\\/]/).pop() || 'audio.mp3';
      const parsed = parseArtistTitleFromFileName(fallbackName);
      const ext = extractFileExtension(fallbackName) || 'mp3';
      tasks.value.unshift({
        id: `cloud_up_${Date.now()}_${++seqCounter}`,
        sourceKind: 'native',
        pathOrUri: clean,
        fileName: fallbackName,
        title: options?.manualMatch?.trackName || hint?.title || parsed.title,
        artist: options?.manualMatch?.authorName || hint?.artist || parsed.artist,
        ext,
        sizeBytes: hint?.sizeBytes || 0,
        status: 'queued',
        percent: 0,
        uploadedBytes: 0,
        speedBytesPerSec: 0,
        partLabel: '',
        instantUpload: false,
        matched: Boolean(options?.manualMatch),
        manualMatch: options?.manualMatch,
        message: '等待上傳…',
        createdAt: Date.now(),
      });
      added += 1;
    }
    if (added > 0) pumpQueue();
    return added;
  }

  function enqueueWebFiles(
    files: File[],
    options?: { manualMatch?: CloudManualMatchInfo },
  ): { added: number; rejected: Array<{ name: string; reason: string }> } {
    let added = 0;
    const rejected: Array<{ name: string; reason: string }> = [];
    for (const file of files) {
      const check = validateCloudUploadCandidate(file.name, file.size);
      if (!check.valid) {
        rejected.push({ name: file.name, reason: check.reason || '不支援的檔案' });
        continue;
      }
      const parsed = parseArtistTitleFromFileName(file.name);
      tasks.value.unshift({
        id: `cloud_up_${Date.now()}_${++seqCounter}`,
        sourceKind: 'web-file',
        webFile: file,
        fileName: file.name,
        title: options?.manualMatch?.trackName || parsed.title,
        artist: options?.manualMatch?.authorName || parsed.artist,
        ext: check.ext,
        sizeBytes: file.size,
        status: 'queued',
        percent: 0,
        uploadedBytes: 0,
        speedBytesPerSec: 0,
        partLabel: '',
        instantUpload: false,
        matched: Boolean(options?.manualMatch),
        manualMatch: options?.manualMatch,
        message: '等待上傳…',
        createdAt: Date.now(),
      });
      added += 1;
    }
    if (added > 0) pumpQueue();
    return { added, rejected };
  }

  function cancelTask(id: string): void {
    const t = tasks.value.find((x) => x.id === id);
    if (!t) return;
    const ctrl = controllers.get(id);
    if (ctrl) {
      ctrl.abort();
    } else if (t.status === 'queued') {
      t.status = 'cancelled';
      t.message = '已取消上傳';
    }
  }

  function retryTask(id: string): void {
    const t = tasks.value.find((x) => x.id === id);
    if (!t || (t.status !== 'error' && t.status !== 'cancelled')) return;
    t.status = 'queued';
    t.percent = 0;
    t.uploadedBytes = 0;
    t.speedBytesPerSec = 0;
    t.partLabel = '';
    t.message = '等待重試…';
    pumpQueue();
  }

  function clearFinished(): void {
    tasks.value = tasks.value.filter(
      (t) => t.status !== 'done' && t.status !== 'cancelled' && t.status !== 'error',
    );
  }

  return {
    tasks,
    listVer,
    activeCount,
    doneCount,
    failedCount,
    isUploading,
    setCloudListVer,
    onCloudUploaded,
    enqueueNativePaths,
    enqueueWebFiles,
    cancelTask,
    retryTask,
    clearFinished,
  };
});
