import type { LocalAudioTrackInfo } from '@/native/echoSystem';
import { echoSystem } from '@/native/echoSystem';
import { isDesktopRuntime, tauriConvertFileSrc } from '@/platform/runtime';
import type { AudioQuality, Song } from '@/types/music';
import { formatQualityPillLabel } from '@/services/playback/hiResBadge';
import { applyItunesMetaOverrideSync } from '@/services/itunes/itunesMeta';

export const LOCAL_AUDIO_EXTENSIONS = ['flac', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'alac', 'aiff', 'aif', 'ac3', 'eac3', 'mp4', 'dsf', 'dff', 'dsd'] as const;
const AUDIO_EXT_SET = new Set<string>(LOCAL_AUDIO_EXTENSIONS);
// m4a/mp4/ac3/eac3 are typically lossy containers/codecs: playable, but never labelled lossless/ALAC.
const LOSSLESS_EXT_SET = new Set<string>(['flac', 'wav', 'alac', 'aiff', 'aif', 'dsf', 'dff', 'dsd']);
const DSD_EXT_SET = new Set<string>(['dsf', 'dff', 'dsd']);
const MAX_DROPPED_FILE_BYTES = 600 * 1024 * 1024;

export function getFileExtension(fileName: string): string {
  const clean = String(fileName || '').trim();
  const dot = clean.lastIndexOf('.');
  if (dot < 0 || dot === clean.length - 1) return '';
  return clean.slice(dot + 1).toLowerCase();
}

export function isSupportedAudioFileName(fileName: string): boolean {
  return AUDIO_EXT_SET.has(getFileExtension(fileName));
}

export function stripFileExtension(fileName: string): string {
  const clean = String(fileName || '').trim();
  const dot = clean.lastIndexOf('.');
  return dot > 0 ? clean.slice(0, dot) : clean;
}

export function formatFileSize(bytes: number): string {
  const n = Math.max(0, Number(bytes || 0));
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function localTrackToSong(track: LocalAudioTrackInfo): Song {
  const fmt = String(track.format || getFileExtension(track.fileName) || 'AUDIO').toUpperCase();
  const extLower = fmt.toLowerCase();
  const isLossless = LOSSLESS_EXT_SET.has(extLower);
  const quality: AudioQuality = isLossless ? 'flac' : '320';
  const coverUrl =
    track.coverDataUrl ||
    track.coverUrl ||
    (track.coverFilePath && isDesktopRuntime() ? tauriConvertFileSrc(track.coverFilePath) : '');

  // iTunes 補齊覆寫（封面 / 英文名 / 發行日等）在組裝時套用；
  // 紀錄尚未載入時由 SongRow 等顯示層即時查詢補上。
  return applyItunesMetaOverrideSync({
    id: track.id || `local_${track.fileName}_${track.sizeBytes}`,
    hash: '',
    title: track.title?.trim() || stripFileExtension(track.fileName) || '本地音訊',
    artist: track.artist?.trim() || '本地藝術家',
    album: track.album?.trim() || track.folder?.trim() || '本地音樂',
    duration: Math.max(0, Number(track.duration || 0)),
    coverUrl,
    coverThumbUrl: track.coverThumbUrl || undefined,
    resolvedUrl: track.contentUri,
    resolvedQuality: quality,
    // Actual encoding/spec label when the probe knows it ("ALAC 24 Bit 48 kHz");
    // generic local tag only as a fallback.
    sourceTag:
      formatQualityPillLabel({
        codec: track.codec || undefined,
        bitDepth: track.bitDepth || undefined,
        sampleRate: track.sampleRate || undefined,
        bitrateKbps: track.bitrateKbps || undefined,
      }) || (isLossless ? `本地無損 ${fmt}` : `本地音訊 ${fmt}`),
    localFilePath: track.contentUri || undefined,
    localFileName: track.fileName || undefined,
    codec: track.codec || undefined,
    bitDepth: track.bitDepth || undefined,
    sampleRate: track.sampleRate || undefined,
    bitrateKbps: track.bitrateKbps || undefined,
    motionCover: track.motionCover || undefined,
    isItunesPurchase: track.isItunesPurchase || undefined,
    isAppleDigitalMaster: track.isAppleDigitalMaster || undefined,
    isDolbyAtmos: track.isDolbyAtmos || undefined,
    dolbyAtmosSpec: track.dolbyAtmosSpec || undefined,
    // CUE virtual-track window (v2.6): keep only sane values so ordinary
    // tracks stay cue-free; cueEndMs <= 0 means "to end of file".
    discNumber: track.discNumber && track.discNumber > 0 ? Math.round(track.discNumber) : undefined,
    trackNumber: track.trackNumber && track.trackNumber > 0 ? Math.round(track.trackNumber) : undefined,
    replayGainTrackDb: typeof track.replayGainTrackDb === 'number' ? track.replayGainTrackDb : undefined,
    replayGainAlbumDb: typeof track.replayGainAlbumDb === 'number' ? track.replayGainAlbumDb : undefined,
    replayGainTrackPeak: typeof track.replayGainTrackPeak === 'number' ? track.replayGainTrackPeak : undefined,
    replayGainAlbumPeak: typeof track.replayGainAlbumPeak === 'number' ? track.replayGainAlbumPeak : undefined,
    encoder: track.encoder || undefined,
    cueStartMs:
      typeof track.cueStartMs === 'number' && Number.isFinite(track.cueStartMs) && track.cueStartMs >= 0
        ? Math.round(track.cueStartMs)
        : undefined,
    cueEndMs:
      typeof track.cueEndMs === 'number' && Number.isFinite(track.cueEndMs) && track.cueEndMs > 0
        ? Math.round(track.cueEndMs)
        : undefined,
    cueTrackNumber:
      typeof track.cueTrackNumber === 'number' && Number.isFinite(track.cueTrackNumber) && track.cueTrackNumber > 0
        ? Math.round(track.cueTrackNumber)
        : undefined,
  });
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Converts HTML5 dropped File objects into playable Songs:
 * - On Tauri Desktop: caches deduped files into app cache and parses full lofty tags + embedded artwork.
 * - On Browser preview: creates local blob: URLs playable immediately.
 */
export async function importDroppedAudioFiles(files: File[]): Promise<{
  songs: Song[];
  tracks: LocalAudioTrackInfo[];
  skippedCount: number;
}> {
  const validFiles = files.filter((f) => isSupportedAudioFileName(f.name) && f.size > 0 && f.size <= MAX_DROPPED_FILE_BYTES);
  const skippedCount = Math.max(0, files.length - validFiles.length);
  const songs: Song[] = [];
  const tracks: LocalAudioTrackInfo[] = [];

  for (const file of validFiles) {
    if (isDesktopRuntime()) {
      try {
        const buf = await file.arrayBuffer();
        const b64 = arrayBufferToBase64(buf);
        const probed = await echoSystem.importDroppedAudio(file.name, b64);
        if (probed) {
          tracks.push(probed);
          songs.push(localTrackToSong(probed));
          continue;
        }
      } catch {
        // fall through to skip
      }
    } else if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const ext = getFileExtension(file.name).toUpperCase();
      const blobUrl = URL.createObjectURL(file);
      const track: LocalAudioTrackInfo = {
        id: `drop_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        contentUri: blobUrl,
        title: stripFileExtension(file.name),
        artist: '本地音訊',
        album: '拖入播放',
        duration: 0,
        sizeBytes: file.size,
        fileName: file.name,
        folder: '拖入播放',
        mimeType: file.type || 'audio/mpeg',
        format: ext || 'AUDIO',
        dateAdded: Math.floor(Date.now() / 1000),
      };
      tracks.push(track);
      songs.push(localTrackToSong(track));
    }
  }

  return { songs, tracks, skippedCount };
}
