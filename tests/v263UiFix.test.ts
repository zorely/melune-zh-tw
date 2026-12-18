import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(p, 'utf8');

/**
 * v2.6.3 UI fix (user real-device screenshots), based on v2.6.2:
 * 1. HIFI badge light blue (was silver), dark readable text.
 * 2. No ">" chevron after the artist name; tapping the name itself
 *    still opens the artist page (portrait / landscape / tablet).
 * 3. Dolby Atmos badge transparent (mark + text only), moved into
 *    the title slot beside HR/HIFI (Atmos first, side by side), so
 *    the landscape scrubber is no longer covered.
 * 4. Artwork / motion video aspect-fit everywhere on playback and
 *    album surfaces: whole frame, never cropped, remaining area
 *    filled by a blurred cover extension (or the native palette
 *    gradient for the fullscreen backdrop) — no blank white space.
 * 5. Portrait immersive bottom block raised, lyric line breathing
 *    room, footer icons not squeezed.
 */
describe('v2.6.3 HIFI badge light blue', () => {
  const badge = read('src/components/HrBadge.vue');

  it('HIFI monochrome mark + text, HR keeps its styles', () => {
    // v2.8.2: Apple 式單色標誌加文字、無框無底（取代 v2.8.1 描邊風）。
    expect(badge).toContain('`is-${props.kind}`');
    expect(badge).toContain('data-badge-waveform-mark');
    expect(badge).toContain('color: inherit');
    expect(badge).not.toContain('border: 1px solid');
    expect(badge).not.toContain('is-style-silver is-hifi');
    expect(badge).not.toContain('is-style-outline.is-hifi');
    // HR style setting (gold/silver/outline) unchanged.
    expect(badge).toContain('.hr-badge.is-style-silver');
    expect(badge).toContain('.hr-badge.is-style-outline');
  });
});

describe('v2.6.3 artist chevron removed, name still tappable', () => {
  const np = read('src/components/NowPlayingSheet.vue');
  const ls = read('src/components/LandscapeStudioStage.vue');

  it('portrait + tablet: no chevron, artist button kept', () => {
    expect(np).not.toContain('iconChevronRight');
    expect(np.split('@click.stop="openCurrentArtist"').length - 1).toBe(2);
  });

  it('landscape: no chevron, artist button kept', () => {
    expect(ls).not.toContain('iconChevronRight');
    expect(ls).toContain('@click="openCurrentArtist"');
  });
});

describe('v2.6.3 Atmos badge transparent + title slot', () => {
  const atmos = read('src/components/DolbyAtmosBadge.vue');
  const np = read('src/components/NowPlayingSheet.vue');
  const ls = read('src/components/LandscapeStudioStage.vue');
  const cf = read('src/components/CoverFlowStage.vue');

  it('transparent background, mark + text only, inherited colour', () => {
    // v2.8.2: Dolby 雙 D 標誌加 ATMOS，單色無框（取代描邊風）。
    expect(atmos).toContain('>ATMOS<');
    expect(atmos).toContain('color: inherit');
    expect(atmos).not.toContain('border: 1px solid');
    expect(atmos).not.toContain('#1b1b22');
    expect(atmos).toContain('Dolby Atmos');
  });

  it('portrait + tablet: Atmos after title before HR/HIFI, meta row purchase-only', () => {
    expect(np.split('data-np-title-atmos-badge').length - 1).toBe(2);
    expect(np.indexOf('data-np-title-atmos-badge')).toBeLessThan(
      np.indexOf('data-np-title-hr-badge'),
    );
    expect(np).toContain('const currentIsAtmos = computed');
    // Meta/tablet rows no longer carry Atmos.
    // meta row + tablet row + cover-corner row all hide Atmos now.
    expect(np.split('hide-hi-res hide-atmos').length - 1).toBe(3);
  });

  it('landscape: Atmos in title slot, under-artist row purchase-only', () => {
    expect(ls).toContain('data-landscape-atmos-badge');
    expect(ls.indexOf('data-landscape-atmos-badge')).toBeLessThan(
      ls.indexOf('data-landscape-hr-badge'),
    );
    expect(ls).toContain('hide-hi-res hide-atmos');
    expect(ls).toContain('v-if="hasPurchaseBadge"');
  });

  it('coverflow: Atmos in title slot before quality badge', () => {
    expect(cf).toContain('data-coverflow-atmos-badge');
    expect(cf.indexOf('data-coverflow-atmos-badge')).toBeLessThan(
      cf.indexOf('data-coverflow-quality-badge'),
    );
  });
});

describe('v2.6.3 aspect-fit artwork + blurred extension', () => {
  const np = read('src/components/NowPlayingSheet.vue');
  const ls = read('src/components/LandscapeStudioStage.vue');
  const cf = read('src/components/CoverFlowStage.vue');
  const album = read('src/views/AlbumDetailView.vue');
  const mc = read('src/components/MotionCover.vue');

  it('portrait immersive/square + tablet: contain over blurred fill', () => {
    expect(np).toContain('data-np-art-blur-fill');
    expect(np).toContain('data-np-tablet-art-blur-fill');
    expect(np).toContain('art-layer w-full h-full object-contain');
    expect(np).not.toContain('art-layer w-full h-full object-cover');
    expect(np).toContain('filter: blur(28px) saturate(160%) brightness(0.72)');
  });

  it('landscape cover card + coverflow centre + album header/hero', () => {
    expect(ls).toContain('data-landscape-art-blur-fill');
    expect(ls).toContain('absolute inset-0 w-full h-full object-contain');
    expect(cf).toContain('data-coverflow-art-blur-fill');
    expect(cf).toContain('object-fit: contain');
    expect(album).toContain('data-album-art-blur-fill');
    expect(album).toContain('data-album-hero-blur-fill');
    expect(album).toContain('object-contain');
    expect(album).not.toContain('object-cover');
  });

  it('web motion video contain; native aspect-fit + palette gradient', () => {
    expect(mc).toContain('object-fit: contain');
    // v2.8.2 定版：直式 tall 框內 cover 貼頂（3:4 框本身不裁主體）。
    expect(mc).toContain('.motion-cover-video.is-tall-frame');
    expect(mc).toContain('backdropColors');
    const plugin = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCoverPlugin.kt',
    );
    expect(plugin).toContain('MotionCover.aspectFitLayout');
    expect(plugin).not.toContain('aspectFillLayout');
    expect(plugin).toContain('VIDEO_SCALING_MODE_SCALE_TO_FIT');
    expect(plugin).not.toContain('SCALE_TO_FIT_WITH_CROPPING');
    expect(plugin).toContain('applyBackdropGradient');
    expect(plugin).toContain('GradientDrawable');
    const motionCover = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCover.kt',
    );
    expect(motionCover).toContain('fun aspectFitLayout');
    expect(motionCover).not.toContain('aspectFillLayout');
    // JS sends the palette colours for the backdrop gradient.
    expect(np).toContain(':backdrop-colors="player.palette.fluidColors"');
  });
});

describe('v2.6.3 immersive bottom block raised', () => {
  const np = read('src/components/NowPlayingSheet.vue');

  it('controls higher, lyric breathing room, meta reservation follows', () => {
    expect(np).toContain(
      '.np-content.is-immersive .np-controls {\n  text-shadow: 0 1px 10px rgba(0, 0, 0, 0.4);',
    );
    expect(np).toContain('padding-bottom: calc(var(--safe-bottom) + 14px)'); // v2.8.2 定版底 margin 14
    // v2.8.2: lyric area elastic by viewport height, meta follows.
    expect(np).toContain('min-height: clamp(76px, 13dvh, 124px)');
    expect(np).toContain(
      'padding-bottom: calc(var(--safe-bottom) + 233px + clamp(76px, 13dvh, 124px))',
    );
  });
});

describe('v2.7 version (v2.6.3 UI fix retained)', () => {
  it('versionCode 95 / 2.7 everywhere', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 95');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.1"');
    expect(read('.github/workflows/zh-tw-build.yml')).toContain('ARM64-v2.8');
  });
});
