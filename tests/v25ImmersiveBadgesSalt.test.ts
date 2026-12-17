import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  atmosBadgeLabel,
  backfillSongSpecFromDecoded,
  hasAtmosEvidence,
  isHiResSpec,
  resolveDisplayAudioSpec,
} from '@/services/playback/hiResBadge';
import { lyricPaletteFromCover } from '@/utils/lyricPalette';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('v2.5 Atmos badge evidence (item 8)', () => {
  it('recognizes JOC from decoded codec even when song flag is missing', () => {
    expect(hasAtmosEvidence({}, { codec: 'EAC3-JOC' })).toBe(true);
    expect(hasAtmosEvidence({ dolbyAtmosSpec: 'E-AC-3 JOC' }, { codec: 'E-AC-3' })).toBe(true);
    expect(hasAtmosEvidence({}, { isDolbyAtmos: true })).toBe(true);
    expect(atmosBadgeLabel({}, { codec: 'EAC3-JOC' })).toContain('Atmos');
  });
  it('plain E-AC-3 is never Atmos', () => {
    expect(hasAtmosEvidence({}, { codec: 'E-AC-3' })).toBe(false);
    expect(atmosBadgeLabel({}, { codec: 'E-AC-3' })).toBeNull();
  });
});

describe('v2.5 HR badge data flow (item 9)', () => {
  it('local lossless decoded bit depth is trusted when song lacks it', () => {
    const spec = resolveDisplayAudioSpec(
      { isLocal: true, codec: 'ALAC' } as never,
      { codec: 'ALAC', bitDepth: 24, sampleRate: 48000 },
    );
    expect(spec?.bitDepth).toBe(24);
    expect(isHiResSpec(spec)).toBe(true);
  });
  it('lossy decoded depth is not trusted; 16-bit is not HR', () => {
    const aac = resolveDisplayAudioSpec(
      { isLocal: true, codec: 'AAC' } as never,
      { codec: 'AAC', bitDepth: 24 },
    );
    expect(isHiResSpec(aac)).toBe(false);
    expect(isHiResSpec({ codec: 'FLAC', bitDepth: 16 })).toBe(false);
  });
  it('backfill fills missing fields and normalizes JOC codec', () => {
    const song: Record<string, unknown> = { isLocal: true };
    const changed = backfillSongSpecFromDecoded(song as never, {
      codec: 'EAC3-JOC',
      sampleRate: 48000,
      bitrateKbps: 768,
    });
    expect(changed).toBe(true);
    expect(song.codec).toBe('E-AC-3');
    expect(song.isDolbyAtmos).toBe(true);
  });
});

describe('v2.5 lyric palette (item 3)', () => {
  it('derives readable cover-tinted colors, grey cover falls back to white', () => {
    const blue = lyricPaletteFromCover({ dominant: '#2244cc' } as never);
    expect(blue.activeRgb).not.toBe('255, 255, 255');
    const grey = lyricPaletteFromCover({ dominant: '#808080' } as never);
    expect(grey.activeRgb).toBe('255, 255, 255');
  });
});

describe('v2.5 wiring', () => {
  const np = read('src/components/NowPlayingSheet.vue');
  it('immersive: no drag pill, volume hidden in immersive cover, chrome auto-hide', () => {
    expect(np).toContain('data-np-drag-pill');
    expect(np).toContain('immersiveChromeHidden');
    expect(np).toContain('data-np-live-lyric-romanization');
    expect(np).toContain('data-np-live-lyric-translation');
    expect(np).toContain('motionBackdropReady');
    expect(np).toContain('data-np-tablet-badges');
  });
  it('landscape: real spec label, motion cover, badges, romanization toggle', () => {
    const ls = read('src/components/LandscapeStudioStage.vue');
    expect(ls).toContain('player.specialSourceTag');
    expect(ls).toContain('data-landscape-motion-cover');
    expect(ls).toContain('data-landscape-badges');
    expect(ls).toContain('data-landscape-romanization-btn');
    expect(ls).not.toContain('本地無損 ALAC');
  });
  it('3D/shelf/stack motion covers', () => {
    expect(read('src/components/CoverFlowStage.vue')).toContain('data-coverflow-motion-cover');
    expect(read('src/components/AlbumShelfView.vue')).toContain('data-shelf-motion-cover');
    expect(read('src/components/AlbumStackView.vue')).toContain('data-stack-motion-cover');
  });
  it('fluid background degradation + album page', () => {
    const fluid = read('src/components/FluidCoverBackground.vue');
    expect(fluid).toContain('prefers-reduced-motion');
    expect(fluid).toContain('getBattery');
    expect(read('src/views/AlbumDetailView.vue')).toContain('data-album-fluid-bg');
  });
  it('native backdrop + preload + first frame', () => {
    const plugin = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCoverPlugin.kt',
    );
    expect(plugin).toContain('motionCoverFirstFrame');
    expect(plugin).toContain('preload');
    expect(plugin).toContain('VIDEO_SCALING_MODE_SCALE_TO_FIT'); // v2.6.3 aspect-fit, no cropping
    expect(plugin).not.toContain('SCALE_TO_FIT_WITH_CROPPING');
    expect(read('src/native/echoSystem.ts')).toContain('onFirstFrame');
  });
  it('Salt-inspired low-risk adds', () => {
    expect(np).toContain('immersiveHudHidden');
    expect(np).toContain('onPlayPointerDown');
    expect(read('src/components/MiniPlayerPill.vue')).toContain('data-mini-subtitle');
    expect(read('src/components/HrBadge.vue')).toContain('is-style-silver');
    expect(read('src/layouts/AppShell.vue')).toContain('data-shell-cover-wallpaper');
    expect(read('src/utils/lyricCanvasEngine.ts')).toContain('shadowBlur = 18');
    expect(read('src/components/SettingsTabPanel.vue')).toContain('data-hr-badge-style-setting');
  });
  it('version 90 / 2.6.1', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 92');
    expect(gradle).toContain('2.8.3-miyin.2.6.3');
    expect(read('.github/workflows/zh-tw-build.yml')).toContain('ARM64-v2.6.3');
  });
});
