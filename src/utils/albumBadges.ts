import { isHiFiSpec, isHiResSpec, type AudioSpecLike } from '@/services/playback/hiResBadge';

/**
 * Album-level HR / Dolby Atmos badge policy (v2.4 user request).
 *
 * Judged only from the album's own tracks' actual specs — never from the
 * album title, store labels, or a single showcase track:
 *
 * - HR album: tracks with a known spec (codec + bitDepth from the
 *   scanner/probe) must be a majority of the album, and 24-bit+ lossless
 *   tracks (isHiResSpec) must be a majority of those known-spec tracks.
 *   All-24-bit albums show it; 16-bit albums never do; a mixed album
 *   shows it only when 24-bit is genuinely the main spec, and an album
 *   whose tracks carry no spec metadata (e.g. online catalogue songs)
 *   shows nothing rather than guessing.
 * - Dolby Atmos album: tracks with E-AC-3 JOC evidence (isDolbyAtmos,
 *   set by the codec layer; plain E-AC-3 never sets it) must be a
 *   majority of the album's tracks.
 */
export interface AlbumBadgeTrackLike extends AudioSpecLike {
  isDolbyAtmos?: boolean | null;
}

export function albumIsHr(tracks?: AlbumBadgeTrackLike[] | null): boolean {
  const list = tracks || [];
  if (!list.length) return false;
  const known = list.filter(
    (track) => Boolean(String(track?.codec || '').trim()) && Number(track?.bitDepth || 0) > 0,
  );
  if (known.length * 2 <= list.length) return false;
  const hr = known.filter((track) => isHiResSpec(track)).length;
  return hr * 2 > known.length;
}

export function albumIsDolbyAtmos(tracks?: AlbumBadgeTrackLike[] | null): boolean {
  const list = tracks || [];
  if (!list.length) return false;
  const atmos = list.filter((track) => Boolean(track?.isDolbyAtmos)).length;
  return atmos * 2 > list.length;
}

/** HIFI album: same majority policy as HR, for 16-bit lossless tracks. */
export function albumIsHiFi(tracks?: AlbumBadgeTrackLike[] | null): boolean {
  const list = tracks || [];
  if (!list.length) return false;
  const known = list.filter(
    (track) => Boolean(String(track?.codec || '').trim()) && Number(track?.bitDepth || 0) > 0,
  );
  if (known.length * 2 <= list.length) return false;
  const hifi = known.filter((track) => isHiFiSpec(track)).length;
  return hifi * 2 > known.length;
}
