import { describe, expect, it } from 'vitest';
import {
  formatOutputSpecLabel,
  formatQualityPillLabel,
  isGenericQualityTag,
  isHiResSpec,
  resolveDisplayAudioSpec,
} from '@/services/playback/hiResBadge';

describe('v2.4 true 24-bit output: file spec vs output container', () => {
  it('24-bit file with float output shows both', () => {
    const spec = resolveDisplayAudioSpec(
      { codec: 'ALAC', bitDepth: 24, sampleRate: 48000 },
      {
        codec: 'ALAC',
        bitDepth: 0,
        sampleRate: 48000,
        outputBitDepth: 32,
        outputIsFloat: true,
      },
      { isLocal: true },
    );
    expect(spec).toMatchObject({
      codec: 'ALAC',
      bitDepth: 24,
      outputBitDepth: 32,
      outputIsFloat: true,
    });
    expect(isHiResSpec(spec)).toBe(true);
    // v2.6.1: playback pill shows the file spec only; output container
    // is diagnostic-only (opt-in / formatOutputSpecLabel).
    expect(formatQualityPillLabel(spec)).toBe('ALAC 24 Bit 48 kHz');
    expect(formatQualityPillLabel(spec, 'zh-TW', { includeOutput: true })).toBe(
      'ALAC 24 Bit 48 kHz · 輸出 float32',
    );
    expect(formatOutputSpecLabel(spec)).toBe('輸出 float32');
  });

  it('24-bit file truncated to 16-bit output says so', () => {
    const spec = resolveDisplayAudioSpec(
      { codec: 'FLAC', bitDepth: 24, sampleRate: 96000 },
      {
        codec: 'FLAC',
        bitDepth: 0,
        sampleRate: 96000,
        outputBitDepth: 16,
        outputIsFloat: false,
      },
      { isLocal: true },
    );
    expect(formatQualityPillLabel(spec)).toBe('FLAC 24 Bit 96 kHz');
    expect(formatQualityPillLabel(spec, 'zh-TW', { includeOutput: true })).toBe(
      'FLAC 24 Bit 96 kHz · 輸出 16位元',
    );
    expect(formatOutputSpecLabel(spec)).toBe('輸出 16位元');
  });

  it('16-bit file in a float container is not high-resolution', () => {
    const spec = resolveDisplayAudioSpec(
      { codec: 'ALAC', bitDepth: 16, sampleRate: 44100 },
      {
        codec: 'ALAC',
        bitDepth: 0,
        sampleRate: 44100,
        outputBitDepth: 32,
        outputIsFloat: true,
      },
      { isLocal: true },
    );
    expect(isHiResSpec(spec)).toBe(false);
    expect(formatQualityPillLabel(spec)).toBe('ALAC 16 Bit 44.1 kHz');
  });

  it('16-bit in / 16-bit out stays uncluttered on the pill', () => {
    const spec = { codec: 'FLAC', bitDepth: 16, sampleRate: 44100, outputBitDepth: 16 };
    expect(formatQualityPillLabel(spec)).toBe('FLAC 16 Bit 44.1 kHz');
    // The panel label still reports the actual output when asked directly.
    expect(formatOutputSpecLabel(spec)).toBe('輸出 16位元');
  });

  it('unknown output is never guessed from the file', () => {
    expect(formatOutputSpecLabel({ codec: 'ALAC', bitDepth: 24 })).toBe('');
    expect(formatQualityPillLabel({ codec: 'ALAC', bitDepth: 24, sampleRate: 48000 })).toBe(
      'ALAC 24 Bit 48 kHz',
    );
    expect(formatOutputSpecLabel(null)).toBe('');
  });

  it('output fields come only from the decoded stream, not file metadata', () => {
    const spec = resolveDisplayAudioSpec(
      { codec: 'ALAC', bitDepth: 24, sampleRate: 48000, outputBitDepth: 32, outputIsFloat: true },
      { codec: 'ALAC', sampleRate: 48000 },
      { isLocal: true },
    );
    expect(spec?.outputBitDepth).toBeUndefined();
    expect(spec?.outputIsFloat).toBeUndefined();
  });

  it('lossy float output (FFmpeg fallback) shows container, no invented depth', () => {
    const spec = resolveDisplayAudioSpec(
      { codec: 'AAC', sampleRate: 48000 },
      {
        codec: 'AAC',
        sampleRate: 48000,
        bitrateKbps: 256,
        outputBitDepth: 32,
        outputIsFloat: true,
      },
      { isLocal: true },
    );
    expect(isHiResSpec(spec)).toBe(false);
    expect(formatQualityPillLabel(spec)).toBe('AAC 256 kbps 48 kHz');
  });

  it('pill with output suffix is still a replaceable generic tag', () => {
    expect(isGenericQualityTag('ALAC 24位元/48kHz · 輸出 float32')).toBe(true);
    expect(isGenericQualityTag('FLAC 24位元/96kHz · 輸出 16位元')).toBe(true);
    expect(isGenericQualityTag('AAC 48kHz · 256kbps · 輸出 float32')).toBe(true);
  });

  it('localizes the output label', () => {
    expect(
      formatOutputSpecLabel({ outputBitDepth: 32, outputIsFloat: true }, 'en'),
    ).toBe('out float32');
    expect(formatOutputSpecLabel({ outputBitDepth: 16 }, 'en')).toBe('out 16-bit');
    expect(formatOutputSpecLabel({ outputBitDepth: 16 }, 'zh-CN')).toBe('输出 16位');
  });
});
