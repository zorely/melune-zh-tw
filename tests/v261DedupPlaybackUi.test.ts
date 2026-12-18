import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  formatQualityPillLabel,
  formatSpecLineLabel,
  surroundSpecLabel,
} from '@/services/playback/hiResBadge';

const read = (p: string) => readFileSync(p, 'utf8');

/**
 * v2.6.1 playback-UI de-duplication (user screenshots, red X marks):
 * spec shown once per screen, no "輸出 float32" on playback surfaces,
 * no "E-AC-3 JOC" text beside the Atmos badge, HR after the title,
 * no landscape volume row.
 */
describe('v2.6.1 spec labels', () => {
  it('landscape spec line: one line, no JOC, no output container', () => {
    expect(
      formatSpecLineLabel({ codec: 'EAC3-JOC', sampleRate: 48000, bitrateKbps: 768 }),
    ).toBe('E-AC-3 768 kbps 48 kHz');
    expect(formatSpecLineLabel({ codec: 'ALAC', bitDepth: 24, sampleRate: 48000 })).toBe(
      'ALAC 24 Bit 48 kHz',
    );
    expect(formatSpecLineLabel({ codec: 'AAC', sampleRate: 48000, bitrateKbps: 256 })).toBe(
      'AAC 256 kbps 48 kHz',
    );
    expect(formatSpecLineLabel(null)).toBe('');
  });

  it('surround spec text never carries the JOC suffix', () => {
    expect(surroundSpecLabel({ dolbyAtmosSpec: 'E-AC-3 JOC' }, { codec: 'E-AC-3' })).toBe(
      'E-AC-3',
    );
    expect(surroundSpecLabel({}, { codec: 'EAC3-JOC' })).toBe('E-AC-3');
    expect(surroundSpecLabel({}, { codec: 'AC-3' })).toBe('AC-3');
  });

  it('quality pill is file-spec only by default', () => {
    const spec = {
      codec: 'E-AC-3',
      sampleRate: 48000,
      bitrateKbps: 768,
      outputBitDepth: 32,
      outputIsFloat: true,
    };
    expect(formatQualityPillLabel(spec)).toBe('E-AC-3 768 kbps 48 kHz');
    expect(formatQualityPillLabel(spec)).not.toContain('float32');
  });
});

describe('v2.6.1 wiring', () => {
  const np = read('src/components/NowPlayingSheet.vue');
  const ls = read('src/components/LandscapeStudioStage.vue');
  const badges = read('src/components/AudioBadges.vue');

  it('portrait/tablet: HR after title, badges only (v2.6.2)', () => {
    expect(np.split('data-np-title-hr-badge').length - 1).toBe(2);
    expect(np).not.toContain('data-np-hr-badge');
    // Meta/tablet badge rows carry no spec text; progress row has no
    // spec pill at all (v2.6.2), only special-tag / chorus pills.
    expect(np).not.toContain('show-spec');
    expect(np).not.toContain('data-np-audio-pill');
    expect(np).toContain('data-np-special-tag-pill');
    // v2.8.3 批 B：直屏／平板音量滑桿移除，與橫屏一致。
    expect(np).not.toContain('data-np-volume-row');
    expect(np).not.toContain('data-np-tablet-volume-row');
  });

  it('landscape: one spec label under artist, no volume row (v2.8.1)', () => {
    expect(ls).toContain('data-landscape-spec-label');
    expect(ls).not.toContain('data-landscape-volume-row');
    expect(ls).not.toContain('lsVolume');
    expect(ls).toContain('data-landscape-hr-badge');
    expect(ls).not.toContain('spec-line');
    // Special (non-spec) source tags still surface beside the title.
    expect(ls).toContain('specialSourceTag');
  });

  it('AudioBadges: JOC text suppressed beside the Atmos badge', () => {
    expect(badges).toContain('props.showSpec && !props.specLine && !atmosLabel.value');
    expect(badges).toContain('formatSpecLineLabel(props.spec)');
  });

  it('motion cover aspect-fit + landscape playback (v2.6.1, fit since v2.6.3)', () => {
    const mc = read('src/components/MotionCover.vue');
    // Backdrop sends the full viewport rect; periodic re-assert recovers
    // the shared native overlay from other owners; resize re-measures.
    expect(mc).toContain('width: props.backdrop ? window.innerWidth : rect.width');
    expect(mc).toContain('now - lastSentAt > 500');
    expect(mc).toContain("window.addEventListener('orientationchange', onViewportResize)");
    expect(mc).toContain('object-fit: contain'); // v2.6.3 aspect-fit
    const lsSrc = read('src/components/LandscapeStudioStage.vue');
    expect(lsSrc).toContain('data-landscape-motion-cover');
    expect(lsSrc).toContain(":active=\"active && mode === 'studio' && player.isPlaying\"");
    const plugin = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCoverPlugin.kt',
    );
    // Per-slot aspect memory across preload swap + surface re-attach.
    expect(plugin).toContain('preloadVideoAspect');
    expect(plugin).toContain('onSurfaceTextureAvailable');
    expect(plugin).toContain('MotionCover.aspectFitLayout'); // v2.6.3
  });

  it('mini player / song list carry no duplicate spec text', () => {
    const mini = read('src/components/MiniPlayerPill.vue');
    expect(mini).not.toContain('float32');
    expect(mini).not.toContain('JOC');
    // List HR badge is an existing requirement, kept.
    expect(read('src/components/SongRow.vue')).toContain('data-songrow-hr-badge');
  });
});
