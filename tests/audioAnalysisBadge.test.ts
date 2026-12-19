import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { qualityBadgeKind, titleBadgeKind } from '@/services/playback/hiResBadge';
import { analyzeAudio, formatLufs } from '@/services/playback/audioAnalysis';

const read = (path: string) => readFileSync(path, 'utf8');

describe('HR/HiFi 徽章判定核實', () => {
  it('24-bit+ 無損 HR、16-bit 無損 HiFi、有損不顯示', () => {
    expect(qualityBadgeKind({ codec: 'FLAC', bitDepth: 24, sampleRate: 48000 })).toBe('hr');
    expect(qualityBadgeKind({ codec: 'ALAC', bitDepth: 24, sampleRate: 96000 })).toBe('hr');
    expect(qualityBadgeKind({ codec: 'FLAC', bitDepth: 16, sampleRate: 44100 })).toBe('hifi');
    expect(qualityBadgeKind({ codec: 'ALAC', bitDepth: 16, sampleRate: 44100 })).toBe('hifi');
    // 截圖案例：MP3 128 kbps 無 HR 正確
    expect(qualityBadgeKind({ codec: 'MP3', bitrateKbps: 128, sampleRate: 44100 })).toBeNull();
    expect(titleBadgeKind({ codec: 'MP3', bitrateKbps: 128, sampleRate: 44100 }, null)).toBeNull();
    expect(qualityBadgeKind({ codec: 'AAC', bitrateKbps: 256, sampleRate: 44100 })).toBeNull();
  });

  it('徽章緊跟歌名（標題列同槽位）', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('data-np-title-quality-badge');
    expect(np).toContain('titleBadgeKind(currentBadgeSpec.value, player.currentSong)');
  });
});

describe('音質分析真資料計算', () => {
  it('峰值／動態範圍／頻譜重心由真頻譜推估，無訊號待檢測', () => {
    const r = analyzeAudio({
      spectrum: [0.1, 0.5, 1, 0.5],
      measuredLufs: -14,
      integratedLufs: -16,
      targetLufs: -14,
      appliedGainDb: 2,
      levelingEnabled: true,
    });
    expect(r.hasSignal).toBe(true);
    expect(r.peakDbfs).toBeCloseTo(0);
    expect(r.dynamicRangeDb).toBeCloseTo(16);
    expect(r.spectralCentroid).toBeGreaterThan(0.4);
    const silent = analyzeAudio({
      spectrum: [0, 0, 0],
      measuredLufs: -70,
      integratedLufs: -70,
      targetLufs: -14,
      appliedGainDb: 0,
      levelingEnabled: false,
    });
    expect(silent.hasSignal).toBe(false);
    expect(silent.peakDbfs).toBeNull();
    expect(formatLufs(-70)).toBe('待檢測');
  });

  it('入口在規格標籤／音質選單，面板用真遙測', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('data-np-open-audio-analysis');
    expect(np).toContain('onSpecLabelTap');
    expect(np).toContain('selectQualityForCurrentTrack');
    const panel = read('src/components/AudioAnalysisPanel.vue');
    expect(panel).toContain('player.audioSpectrum');
    expect(panel).toContain('loudnessTelemetry');
    expect(panel).toContain('音質分析');
  });
});

describe('頻譜範圍按 Nyquist', () => {
  it('48k→24k、96k→48k、192k→96k，不截斷 20kHz', async () => {
    const { spectrumMaxHz, spectrumAxisTicks } = await import(
      '@/services/playback/audioAnalysis'
    );
    expect(spectrumMaxHz(48000)).toBe(24000);
    expect(spectrumMaxHz(96000)).toBe(48000);
    expect(spectrumMaxHz(192000)).toBe(96000);
    expect(spectrumMaxHz(44100)).toBe(22050);
    const ticks = spectrumAxisTicks(192000);
    expect(ticks[ticks.length - 1].hz).toBe(96000);
    expect(ticks[ticks.length - 1].label).toBe('96k');
    expect(ticks.some((t) => t.hz === 40000)).toBe(true);
    expect(spectrumAxisTicks(48000).at(-1)?.label).toBe('24k');
  });
});

describe('播放介面統一設計語言', () => {
  it('沉浸／方形／橫屏／歌詞 mini／平板規格標籤皆可點、徽章緊跟歌名', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    for (const marker of [
      'data-np-spec-pill',
      'data-np-spec-label',
      'data-np-mini-spec-label',
      'data-np-tablet-spec-label',
      'data-np-title-quality-badge',
    ]) {
      expect(np).toContain(marker);
    }
    expect(np.match(/onSpecLabelTap/g)?.length).toBeGreaterThanOrEqual(4);
    const ls = read('src/components/LandscapeStudioStage.vue');
    expect(ls).toContain('data-landscape-spec-label');
    expect(ls).toContain("emit('spec-tap')");
    expect(ls).toContain('data-landscape-quality-badge');
    // 方形上移、沉浸下移分開調
    expect(np).toContain('padding-bottom: calc(var(--safe-bottom) + 52px)');
    expect(np).toContain('padding: 8px 28px calc(var(--safe-bottom) + 4px)');
  });
});

describe('進度條與播放鍵間距統一', () => {
  it('直屏各模式同一間距數值，橫屏同呼吸感', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('gap: clamp(18px, 6vw, 36px)');
    expect(np).toContain('margin: 14px 0 6px');
    expect(np).not.toContain('np-transport !my-1');
    const ls = read('src/components/LandscapeStudioStage.vue');
    expect(ls).toContain('margin-top: 10px');
    expect(ls).toContain('gap: clamp(12px, 3vw, 28px)');
  });
});

describe('專輯頁統一（全寬封面＋漸層＋膠囊）', () => {
  it('靜態封面也全寬頂部、漸層融合、標題疊下緣、隨機/播放膠囊', () => {
    const album = read('src/views/AlbumDetailView.vue');
    expect(album).toContain('data-album-motion-header');
    expect(album).toContain('album-motion-gradient');
    expect(album).toContain('album-hero-over-motion');
    expect(album).toContain('album-pill-row');
    expect(album).toContain('normalizeCoverUrl');
    // header 不再只在有動態封面時出現
    expect(album).not.toContain('v-if="!isDesktop && albumMotionCoverSrc"');
  });
});
