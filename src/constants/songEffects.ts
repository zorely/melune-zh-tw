export type SongEffectId =
  | 'off'
  | 'piano'
  | 'vocal'
  | 'accompany'
  | 'subwoofer'
  | 'ancient'
  | 'surnay'
  | 'dj';

export type ActiveSongEffectId = Exclude<SongEffectId, 'off'>;

export interface SongEffectOption {
  id: SongEffectId;
  label: string;
  apiEffect?: 'acappella' | 'piano' | 'subwoofer' | 'ancient' | 'surnay' | 'dj';
  audioTrackIndex?: number;
}

/**
 * EchoMusic-aligned song-level cloud audio effects (KuGou magic_* streams).
 * `accompany` & `vocal` share a single dual-track MKV (`magic_acappella`):
 * Track 0 = 伴奏, Track 1 = 人声, enabling 0ms in-place track flips.
 */
export const SONG_EFFECT_OPTIONS: SongEffectOption[] = [
  { id: 'off', label: '原聲' },
  { id: 'piano', label: '鋼琴', apiEffect: 'piano', audioTrackIndex: -1 },
  { id: 'vocal', label: '人聲', apiEffect: 'acappella', audioTrackIndex: 1 },
  { id: 'accompany', label: '伴奏', apiEffect: 'acappella', audioTrackIndex: 0 },
  { id: 'subwoofer', label: '骨笛', apiEffect: 'subwoofer', audioTrackIndex: -1 },
  { id: 'ancient', label: '尤克里裡', apiEffect: 'ancient', audioTrackIndex: -1 },
  { id: 'surnay', label: '嗩吶', apiEffect: 'surnay', audioTrackIndex: -1 },
  { id: 'dj', label: 'DJ', apiEffect: 'dj', audioTrackIndex: -1 },
];

const VALID_SONG_EFFECT_IDS = new Set<string>(SONG_EFFECT_OPTIONS.map((o) => o.id));

export function sanitizeSongEffectId(raw: unknown): SongEffectId {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'instrumental') return 'accompany';
  if (s === 'off' || !s) return 'off';
  return (VALID_SONG_EFFECT_IDS.has(s) ? s : 'off') as SongEffectId;
}

export function getSongEffectOption(id: SongEffectId): SongEffectOption {
  return SONG_EFFECT_OPTIONS.find((o) => o.id === id) || SONG_EFFECT_OPTIONS[0];
}

export function getSongEffectLabel(id: SongEffectId): string {
  return getSongEffectOption(id).label;
}
