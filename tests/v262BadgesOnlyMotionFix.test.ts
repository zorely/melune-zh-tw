import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  isGenericQualityTag,
  isHiFiSpec,
  isHiResSpec,
  qualityBadgeKind,
} from '@/services/playback/hiResBadge';
import { albumIsHiFi, albumIsHr } from '@/utils/albumBadges';

const read = (p: string) => readFileSync(p, 'utf8');

/**
 * v2.6.2 (user real-device screenshots):
 * 1. Landscape spec pill survived for Atmos tracks.
 * 2. Playback surfaces show badges only, no spec text.
 * 3. HIFI badge for 16-bit lossless (any sample rate).
 * 4. Square/landscape motion cover never moved.
 * 5. Motion-cover diagnostic in the signal-path panel.
 * 6. Album page full-width motion header.
 */
describe('v2.6.2 HIFI badge policy', () => {
  it('16-bit lossless is HIFI at any sample rate', () => {
    expect(isHiFiSpec({ codec: 'ALAC', bitDepth: 16, sampleRate: 44100 })).toBe(true);
    expect(isHiFiSpec({ codec: 'FLAC', bitDepth: 16, sampleRate: 48000 })).toBe(true);
    expect(isHiFiSpec({ codec: 'WAV', bitDepth: 16, sampleRate: 96000 })).toBe(true);
    expect(qualityBadgeKind({ codec: 'ALAC', bitDepth: 16, sampleRate: 44100 })).toBe('hifi');
  });

  it('24-bit+ lossless stays HR, never HIFI', () => {
    const spec = { codec: 'ALAC', bitDepth: 24, sampleRate: 48000 };
    expect(isHiResSpec(spec)).toBe(true);
    expect(isHiFiSpec(spec)).toBe(false);
    expect(qualityBadgeKind(spec)).toBe('hr');
  });

  it('lossy and unknown depth show nothing', () => {
    expect(isHiFiSpec({ codec: 'AAC', bitDepth: 16, sampleRate: 44100 })).toBe(false);
    expect(isHiFiSpec({ codec: 'MP3', bitDepth: 16, sampleRate: 44100 })).toBe(false);
    expect(isHiFiSpec({ codec: 'OPUS', bitDepth: 16, sampleRate: 48000 })).toBe(false);
    expect(isHiFiSpec({ codec: 'ALAC', sampleRate: 44100 })).toBe(false);
    expect(qualityBadgeKind({ codec: 'AAC', sampleRate: 48000 })).toBeNull();
    expect(qualityBadgeKind(null)).toBeNull();
  });

  it('album HIFI follows the same majority policy as HR', () => {
    const cd = { codec: 'FLAC', bitDepth: 16, sampleRate: 44100 };
    const hr = { codec: 'FLAC', bitDepth: 24, sampleRate: 48000 };
    expect(albumIsHiFi([cd, cd, cd])).toBe(true);
    expect(albumIsHr([cd, cd, cd])).toBe(false);
    expect(albumIsHiFi([hr, hr, cd])).toBe(false);
    expect(albumIsHiFi([{ codec: 'AAC' }, { codec: 'AAC' }])).toBe(false);
  });
});

describe('v2.6.2 generic tag detection (landscape pill root cause)', () => {
  it('Atmos spec labels are generic, never special tags', () => {
    // The exact label that leaked beside the landscape title in v2.6.1.
    expect(isGenericQualityTag('E-AC-3 48kHz · 768kbps')).toBe(true);
    expect(isGenericQualityTag('E-AC-3 · 48 kHz · 768 kbps')).toBe(true);
    expect(isGenericQualityTag('AC-3 48kHz · 640kbps')).toBe(true);
    expect(isGenericQualityTag('ALAC 24位元/48kHz')).toBe(true);
    expect(isGenericQualityTag('24-bit / 48 kHz · ALAC')).toBe(true);
    expect(isGenericQualityTag('DSD128')).toBe(true);
  });

  it('special tags still pass through', () => {
    expect(isGenericQualityTag('試聽片段')).toBe(false);
    expect(isGenericQualityTag('官方收藏解鎖 · 無損 FLAC')).toBe(false);
  });
});

describe('v2.6.2 badges-only playback surfaces', () => {
  const np = read('src/components/NowPlayingSheet.vue');
  const ls = read('src/components/LandscapeStudioStage.vue');
  const cf = read('src/components/CoverFlowStage.vue');

  it('portrait/tablet: no spec pill, HIFI after title, chorus pill kept', () => {
    expect(np).not.toContain('data-np-audio-pill');
    expect(np).not.toContain('player.displaySourceTag');
    expect(np).toContain('data-np-special-tag-pill');
    expect(np).toContain('showChorusJump');
    expect(np.split('data-np-title-hifi-badge').length - 1).toBe(2);
    expect(np.split('data-np-title-hr-badge').length - 1).toBe(2);
  });

  it('landscape: no spec pill/line, special tag from store, HIFI after title', () => {
    expect(ls).not.toContain('spec-line');
    expect(ls).not.toContain('player.displaySourceTag');
    expect(ls).toContain('player.specialSourceTag');
    expect(ls).toContain('data-landscape-hifi-badge');
    expect(ls).toContain('data-landscape-hr-badge');
  });

  it('coverflow: quality badge + one spec label (v2.8.1)', () => {
    expect(cf).not.toContain('player.displaySourceTag');
    expect(cf).toContain('data-coverflow-quality-badge');
    expect(cf).toContain('titleBadgeKind(player.displayAudioSpec, player.currentSong)');
    expect(cf).toContain('data-coverflow-spec-label');
  });

  it('store exposes specialSourceTag (non-generic only)', () => {
    const player = read('src/stores/player.ts');
    expect(player).toContain('const specialSourceTag = computed');
    expect(player).toContain('specialSourceTag,');
  });
});

describe('v2.6.2 motion cover never-moved fix', () => {
  const mc = read('src/components/MotionCover.vue');
  const plugin = read(
    'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCoverPlugin.kt',
  );

  it('obscured check treats ancestors as non-obscurers (pointer-events:none slot)', () => {
    // v2.8.1: hit classification extracted to utils (ancestor/chrome
    // are non-obscurers, only unrelated modals hide the overlay).
    expect(mc).toContain('hit.contains(parent)');
    expect(mc).toContain('isMotionCoverObscuredHit(relation)');
  });

  it('obscured owners never send show() (no ownership steal)', () => {
    expect(mc).toContain('if (!visible) {');
    expect(mc).toContain('hideNative();\n    return true;');
    // Native defense in depth.
    // v2.8.1: generalised to priority arbitration (obscured and
    // lower-priority owners never steal).
    expect(plugin).toContain('MotionCover.shouldAcceptShow(');
  });

  it('diagnostic getState wired native -> JS -> signal-path panel', () => {
    expect(plugin).toContain('fun getState(call: PluginCall)');
    expect(plugin).toContain('.put("fileName", fileName)');
    expect(plugin).toContain('.put("isPlaying", exo?.isPlaying ?: false)');
    expect(plugin).toContain('.put("backdrop", backdropMode)');
    const echo = read('src/native/echoSystem.ts');
    expect(echo).toContain('async getState(): Promise<MotionCoverState | null>');
    const panels = read('src/components/V26AudioPanels.vue');
    expect(panels).toContain('data-v26-motion-cover-diag');
    expect(panels).toContain('motionCoverNative.getState()');
    const messages = read('src/i18n/messages.ts');
    expect(messages).toContain("'audioV26.motionCoverNone': '未找到動態封面影片'");
  });

  it('album page full-width motion header', () => {
    const album = read('src/views/AlbumDetailView.vue');
    expect(album).toContain('data-album-motion-header');
    expect(album).toContain('data-album-motion-cover');
    expect(album).toContain('albumMotionCoverSrc');
    // No motion video -> square cover hero unchanged.
    expect(album).toContain('v-if="!albumMotionCoverSrc"');
  });
});

describe('v2.6.2 version', () => {
  it('versionCode 96 / 2.6.2 everywhere', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 96');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.2"');
    expect(read('.github/workflows/zh-tw-build.yml')).toContain('ARM64-v2.8');
  });
});
