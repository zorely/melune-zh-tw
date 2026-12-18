import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');
const np = () => read('src/components/NowPlayingSheet.vue');

/**
 * v2.4 now-playing Apple-Music-style layout (2026-12-18 user screenshots):
 * immersive fullscreen cover by default with a blurred dark gradient
 * scrim under meta/controls, square-card mode kept behind a toggle,
 * shuffle/repeat transport flanks, volume slider row, and the existing
 * quality pill (actual codec label + HR badge, no "Lossless" wording).
 */
describe('v2.4 now-playing immersive cover', () => {
  it('defaults to immersive fullscreen cover and persists the square toggle', () => {
    const src = np();
    expect(src).toContain("localStorage.getItem(NP_IMMERSIVE_COVER_KEY) !== '0'");
    expect(src).toContain('data-np-cover-style-toggle');
    expect(src).toContain('toggleImmersiveCover');
    // Slot rect becomes the full viewport in immersive mode.
    expect(src).toContain('width: window.innerWidth, height: window.innerHeight');
    expect(src).toContain("'is-immersive': immersiveCover");
  });

  it('puts meta/controls on a blurred gradient scrim over the lower cover', () => {
    const src = np();
    expect(src).toContain('data-np-immersive-scrim');
    expect(src).toContain('.np-immersive-scrim');
    expect(src).toContain('backdrop-filter: blur(30px) saturate(160%)');
    expect(src).toContain('mask-image: linear-gradient(180deg, transparent 0%, #000 42%)');
    // Scrim forwards cover gestures; pane must not block the controls.
    expect(src).toContain('.np-content.is-immersive .np-pane-cover.is-active');
    expect(src).toContain('pointer-events: none');
  });

  it('keeps lyrics/queue compatible: fullscreen slot fades to the mini header', () => {
    const src = np();
    expect(src).toContain("immersiveCover.value && ui.nowPlayingMode !== 'cover'");
    expect(src).toContain('np-mini-cover-img');
    // Carousel / hero-morph machinery stays in place.
    expect(src).toContain('data-ring-carousel');
    expect(src).toContain('computeSharedArtworkTransform');
    expect(src).toContain('<MotionCover');
  });
});

describe('v2.4 now-playing transport + volume', () => {
  it('meta row keeps only favorite + more; play mode moves to transport flanks', () => {
    const src = np();
    const metaIdx = src.indexOf('class="np-meta-row"');
    const favIdx = src.indexOf(":aria-label=\"t('player.favoriteAdd')\"");
    const shuffleIdx = src.indexOf('data-np-shuffle-btn');
    const repeatIdx = src.indexOf('data-np-repeat-btn');
    expect(metaIdx).toBeGreaterThan(-1);
    expect(favIdx).toBeGreaterThan(metaIdx);
    expect(shuffleIdx).toBeGreaterThan(favIdx);
    expect(repeatIdx).toBeGreaterThan(shuffleIdx);
    expect(src).not.toContain('data-portrait-playmode-btn');
  });

  it('shuffle/repeat flanks toggle through the existing cyclePlayMode', () => {
    const src = np();
    expect(src).toContain('function toggleShuffleMode()');
    expect(src).toContain("cyclePlayModeTo(player.playMode === 'shuffle' ? 'sequence' : 'shuffle')");
    expect(src).toContain("cyclePlayModeTo(player.playMode === 'repeat-one' ? 'sequence' : 'repeat-one')");
    expect(src).toContain(':aria-pressed="player.playMode === \'shuffle\'"');
    expect(src).toContain(':aria-pressed="player.playMode === \'repeat-one\'"');
  });

  it('volume row wires the existing echoPlayer.setVolume bridge', () => {
    const src = np();
    expect(src).toContain('data-np-volume-row');
    expect(src).toContain('data-np-volume-slider');
    expect(src).toContain('role="slider"');
    expect(src).toContain('void echoPlayer.setVolume(clean)');
    // Volume row sits between transport and the footer tool bar.
    const transportIdx = src.indexOf('data-np-repeat-btn');
    const volumeIdx = src.indexOf('data-np-volume-row');
    const footerIdx = src.indexOf('class="np-footer-bar"');
    expect(volumeIdx).toBeGreaterThan(transportIdx);
    expect(footerIdx).toBeGreaterThan(volumeIdx);
  });

  it('realtime single-line lyric sits between transport and volume row', () => {
    const src = np();
    const transportIdx = src.indexOf('data-np-repeat-btn');
    const lyricIdx = src.indexOf('data-np-live-lyric');
    const volumeIdx = src.indexOf('data-np-volume-row');
    expect(lyricIdx).toBeGreaterThan(transportIdx);
    expect(volumeIdx).toBeGreaterThan(lyricIdx);
    // From player.lyrics (TTML/LRC/embedded + Traditional conversion),
    // word-timing highlight when words reassemble into the line.
    expect(src).toContain('const liveLyricLine = computed');
    expect(src).toContain('player.lyrics.lines');
    expect(src).toContain('word.sung');
    // Immersive cover only; two-line cover preview hidden there.
    expect(src).toContain("v-if=\"immersiveCover && ui.nowPlayingMode === 'cover'\"");
    expect(src).toContain('.np-content.is-immersive .np-cover-lyrics');
  });

  it('quality pill keeps actual codec label, HR sits after the title (v2.6.1)', () => {
    const src = np();
    expect(src).not.toContain('data-np-audio-pill');
    expect(src).toContain('player.specialSourceTag');
    expect(src).toContain('data-np-title-hr-badge');
    expect(src).not.toContain('data-np-hr-badge');
    // v2.8.2: 進度列中央小標籤顯示保真壓縮標誌＋規格格式。
    expect(src).toContain('data-np-spec-pill');
    expect(src).toContain('kind="lossless"');
  });
});
