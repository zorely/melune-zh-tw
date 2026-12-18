import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isHiResSpec } from '@/services/playback/hiResBadge';
import { albumIsDolbyAtmos, albumIsHr } from '@/utils/albumBadges';

const read = (path: string) => readFileSync(path, 'utf8');

/**
 * v2.4 HR badge (2026-12-18 user request): 24-bit songs show a self-drawn
 * gold "HR" badge (black bold letters, Sony HR style reference only — no
 * trademark artwork bundled) after the title / spec label. One HR badge
 * per now-playing screen: it sits after the quality pill, and the
 * cover-corner + meta-row AudioBadges suppress theirs via hide-hi-res.
 */
describe('v2.4 HR badge policy (24-bit lossless only)', () => {
  it('shows for lossless codecs at actual bitDepth >= 24', () => {
    expect(isHiResSpec({ codec: 'ALAC', bitDepth: 24, sampleRate: 48000 })).toBe(true);
    expect(isHiResSpec({ codec: 'FLAC', bitDepth: 24, sampleRate: 44100 })).toBe(true);
    expect(isHiResSpec({ codec: 'WAV', bitDepth: 24 })).toBe(true);
    expect(isHiResSpec({ codec: 'AIFF', bitDepth: 32 })).toBe(true);
    expect(isHiResSpec({ codec: 'alac', bitDepth: 24 })).toBe(true);
  });

  it('never shows for 16-bit, lossy, or unknown specs', () => {
    expect(isHiResSpec({ codec: 'ALAC', bitDepth: 16, sampleRate: 44100 })).toBe(false);
    expect(isHiResSpec({ codec: 'FLAC', bitDepth: 16, sampleRate: 96000 })).toBe(false);
    expect(isHiResSpec({ codec: 'AAC', bitDepth: 24, sampleRate: 48000 })).toBe(false);
    expect(isHiResSpec({ codec: 'MP3', bitDepth: 24 })).toBe(false);
    // Container label alone is not proof of lossless audio.
    expect(isHiResSpec({ codec: 'M4A', bitDepth: 24 })).toBe(false);
    expect(isHiResSpec({ codec: 'ALAC' })).toBe(false);
    expect(isHiResSpec({})).toBe(false);
    expect(isHiResSpec(null)).toBe(false);
    expect(isHiResSpec(undefined)).toBe(false);
  });
});

describe('v2.4 HR badge wiring', () => {
  it('HrBadge is self-drawn monochrome mark + text, no trademark image', () => {
    const badge = read('src/components/HrBadge.vue');
    expect(badge).toContain('data-hr-badge');
    // v2.8.2: Apple 式單色標誌加文字、無描邊框，HiFi casing unified.
    expect(badge).toContain("return 'HiFi'");
    expect(badge).not.toContain("'HIFI'");
    expect(badge).not.toContain('border: 1px solid');
    expect(badge).toContain('data-badge-waveform-mark');
    expect(badge).not.toContain('<img');
    expect(badge.toLowerCase()).not.toContain('sonyselect');
    expect(badge.toLowerCase()).not.toContain('.png');
  });

  it('AudioBadges renders HR after the spec text and supports hide-hi-res', () => {
    const badges = read('src/components/AudioBadges.vue');
    expect(badges).toContain("import HrBadge from './HrBadge.vue'");
    expect(badges).toContain('hideHiRes');
    expect(badges).toContain('data-hires-badge');
    // Spec label first, HR badge after it.
    expect(badges.indexOf('specLabel }}</span>')).toBeLessThan(badges.indexOf('<HrBadge'));
    // Old gold "Hi-Res" text badge is gone (replaced, not stacked).
    expect(badges).not.toContain('audio-badge-hires-main');
    // Spec text still renders when the HR badge is suppressed elsewhere.
    expect(badges).toContain('props.showSpec && isHiRes.value');
  });

  it('now playing: HR after the title only, cover/meta suppressed (v2.6.1)', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('titleBadgeKind(currentBadgeSpec.value, player.currentSong)');
    // Portrait title + tablet title carry the HR badge; the bottom spec
    // pill no longer does.
    expect(np.split('data-np-title-hr-badge').length - 1).toBe(2);
    expect(np).not.toContain('data-np-hr-badge');
    // Cover corner and meta row suppress theirs: exactly one HR per screen.
    expect(np).toContain('size="md" hide-hi-res hide-atmos hide-markers />');
    expect(np).not.toContain('show-spec hide-hi-res />');
  });

  it('SongRow shows HR after the title for qualifying rows only', () => {
    const row = read('src/components/SongRow.vue');
    expect(row).toContain('const rowTitleBadge = computed(() => titleBadgeKind(props.song, props.song))');
    expect(row).toContain('data-songrow-quality-badge');
    // Title truncates (min-w-0) so the badge never squeezes the row layout.
    expect(row.indexOf('displayTextOf(song.title)')).toBeLessThan(row.indexOf('data-songrow-hr-badge'));
  });
});

describe('v2.4 album-level HR / Dolby Atmos badges', () => {
  const hr = { codec: 'ALAC', bitDepth: 24 };
  const cd = { codec: 'ALAC', bitDepth: 16 };
  const aac = { codec: 'AAC', bitDepth: 0 };
  const unknown = {};

  it('HR album: all/majority 24-bit lossless shows, 16-bit never', () => {
    expect(albumIsHr([hr, hr, hr])).toBe(true);
    expect(albumIsHr([hr, hr, hr, hr, hr, hr, cd, cd, cd, cd])).toBe(true); // 6/10 main spec
    expect(albumIsHr([cd, cd, cd])).toBe(false);
    expect(albumIsHr([hr, hr, cd, cd])).toBe(false); // tie is not a majority
    expect(albumIsHr([hr, cd, cd])).toBe(false);
    expect(albumIsHr([aac, aac, aac])).toBe(false);
  });

  it('HR album: unknown-spec tracks cannot carry the claim', () => {
    expect(albumIsHr([unknown, unknown, unknown])).toBe(false); // online catalogue: no data, no badge
    expect(albumIsHr([hr, unknown, unknown])).toBe(false); // known spec not a majority
    expect(albumIsHr([hr, hr, unknown])).toBe(true);
    expect(albumIsHr([])).toBe(false);
    expect(albumIsHr(null)).toBe(false);
  });

  it('Atmos album: JOC-evidence majority only, plain E-AC-3 never', () => {
    const atmos = { codec: 'E-AC-3', isDolbyAtmos: true };
    const plainEac3 = { codec: 'E-AC-3', isDolbyAtmos: false };
    expect(albumIsDolbyAtmos([atmos, atmos, atmos])).toBe(true);
    expect(albumIsDolbyAtmos([atmos, atmos, plainEac3])).toBe(true);
    expect(albumIsDolbyAtmos([atmos, plainEac3, plainEac3])).toBe(false);
    expect(albumIsDolbyAtmos([plainEac3, plainEac3])).toBe(false);
    expect(albumIsDolbyAtmos([unknown, unknown])).toBe(false);
    expect(albumIsDolbyAtmos([])).toBe(false);
  });

  it('badge style unified: double-D + Dolby Atmos, self-drawn, no artwork', () => {
    const badge = read('src/components/DolbyAtmosBadge.vue');
    expect(badge).toContain('data-dolby-atmos-badge');
    expect(badge).toContain('Dolby Atmos');
    expect(badge).toContain('<svg');
    expect(badge).not.toContain('<img');
    const badges = read('src/components/AudioBadges.vue');
    expect(badges).toContain('<DolbyAtmosBadge v-if="atmosLabel"');
    expect(badges).toContain('hideAtmos');
    // HR and Atmos sit side by side in one row (flex gap, no overlap).
    expect(badges.indexOf('data-atmos-badge')).toBeLessThan(badges.indexOf('<HrBadge'));
  });

  it('album surfaces wired: meta line, shelf, stack, desktop local grid', () => {
    const meta = read('src/components/AlbumMetaLine.vue');
    expect(meta).toContain('albumIsHr(props.songs)');
    expect(meta).toContain('albumIsDolbyAtmos(props.songs)');
    expect(meta).toContain('data-meta-hr');
    expect(meta).toContain('data-meta-atmos');
    // Single-track mode must not stack badges on the now-playing screen.
    expect(meta).toContain('isAlbumMode.value && albumIsHr');
    expect(read('src/components/AlbumShelfView.vue')).toContain('data-shelf-hr-badge');
    expect(read('src/components/AlbumStackView.vue')).toContain('data-stack-hr-badge');
    const local = read('src/desktop/views/DesktopLocalMusicView.vue');
    expect(local).toContain('albumIsHr(a.tracks)');
    expect(local).toContain('data-album-grid-hr-badge');
    // Now playing: Atmos once (meta row), cover suppressed.
    expect(read('src/components/NowPlayingSheet.vue')).toContain('hide-hi-res hide-atmos');
  });
});
