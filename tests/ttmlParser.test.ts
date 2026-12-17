import { describe, expect, it } from 'vitest';
import { isTtmlText, parseTtmlLyrics, parseTtmlTime } from '@/services/playback/ttmlParser';
import { pickLocalLyrics } from '@/services/playback/krcParser';
import { layoutLyricLines } from '@/utils/lyricCanvasEngine';

// Synthetic Apple Music-style TTML: word timing, two person agents plus a
// group agent, head-metadata translation (zh-Hant preferred over zh-Hans)
// and transliteration keyed by itunes:key, background vocals.
const APPLE_TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" itunes:timing="Word" xml:lang="ja">
<head><metadata>
<ttm:agent type="person" xml:id="v1"><ttm:name type="full">Singer A</ttm:name></ttm:agent>
<ttm:agent type="person" xml:id="v2"><ttm:name type="full">Singer B</ttm:name></ttm:agent>
<ttm:agent type="group" xml:id="v1000"/>
<iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal">
<translations>
<translation type="subtitle" xml:lang="zh-Hans"><text for="L1">简体第一行</text><text for="L2">简体第二行</text></translation>
<translation type="subtitle" xml:lang="zh-Hant"><text for="L1">繁體第一行</text><text for="L2">繁體第二行</text></translation>
</translations>
<transliterations>
<transliteration xml:lang="ja-Latn"><text for="L1">saisho no ichigyou</text></transliteration>
</transliterations>
</iTunesMetadata>
</metadata></head>
<body dur="0:12.000"><div begin="0:00.000" end="0:12.000">
<p begin="0:01.000" end="0:04.500" itunes:key="L1" ttm:agent="v1"><span begin="0:01.000" end="0:01.500">最</span><span begin="0:01.500" end="0:02.000">初</span><span begin="0:02.000" end="0:03.000">の</span><span begin="0:03.000" end="0:04.500">一行</span></p>
<p begin="0:05.000" end="0:08.000" itunes:key="L2" ttm:agent="v2"><span begin="0:05.000" end="0:06.000">Hello</span> <span begin="0:06.000" end="0:07.000">world</span> <span ttm:role="x-bg"><span begin="0:06.500" end="0:07.500">(echo)</span></span></p>
<p begin="0:08.500" end="0:11.000" itunes:key="L3" ttm:agent="v1000"><span begin="0:08.500" end="0:11.000">合唱</span></p>
</div></body></tt>`;

describe('parseTtmlLyrics (Apple word timing)', () => {
  const parsed = parseTtmlLyrics(APPLE_TTML, { durationSec: 12 });

  it('maps word spans to LyricWord timing for the karaoke renderer', () => {
    expect(parsed.source).toBe('local-ttml');
    expect(parsed.hasWordTiming).toBe(true);
    expect(parsed.lines).toHaveLength(3);
    expect(parsed.lines[0]).toMatchObject({ startMs: 1000, endMs: 4500, text: '最初の一行' });
    expect(parsed.lines[0].words).toEqual([
      { startMs: 1000, durationMs: 500, text: '最' },
      { startMs: 1500, durationMs: 500, text: '初' },
      { startMs: 2000, durationMs: 1000, text: 'の' },
      { startMs: 3000, durationMs: 1500, text: '一行' },
    ]);
  });

  it('keeps inter-word spaces and merges x-bg vocals into timed words', () => {
    const line = parsed.lines[1];
    expect(line.text).toBe('Hello world (echo)');
    // Words are time-ordered so the karaoke sweep lights the echo in place.
    expect(line.words?.map((w) => w.text)).toEqual(['Hello ', 'world ', '(echo)']);
    expect(line.words?.[2]).toMatchObject({ startMs: 6500, durationMs: 1000 });
  });

  it('attaches head translation (zh-Hant preferred) and romanization', () => {
    expect(parsed.hasTranslation).toBe(true);
    expect(parsed.hasRomanization).toBe(true);
    expect(parsed.lines[0].translation).toBe('繁體第一行');
    expect(parsed.lines[0].romanization).toBe('saisho no ichigyou');
    expect(parsed.lines[1].translation).toBe('繁體第二行');
    expect(parsed.lines[2].translation).toBeUndefined();
  });

  it('marks the second singer duetSide=right, group stays left', () => {
    expect(parsed.lines[0]).toMatchObject({ agent: 'v1' });
    expect(parsed.lines[0].duetSide).toBeUndefined();
    expect(parsed.lines[1]).toMatchObject({ agent: 'v2', duetSide: 'right' });
    expect(parsed.lines[2]).toMatchObject({ agent: 'v1000' });
    expect(parsed.lines[2].duetSide).toBeUndefined();
  });
});

describe('parseTtmlLyrics (line timing / inline sub-lines / offsets)', () => {
  it('parses line-only TTML with inline x-translation and x-romanization', () => {
    const parsed = parseTtmlLyrics(
      `<tt xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><div>
       <p begin="00:01.500" end="00:04.000">第一句<span ttm:role="x-translation">First line</span><span ttm:role="x-romanization">di yi ju</span></p>
       <p begin="1:02:03.250" dur="2.5s">第二句</p>
       </div></body></tt>`,
    );
    expect(parsed.hasWordTiming).toBe(false);
    expect(parsed.lines[0]).toMatchObject({
      startMs: 1500,
      endMs: 4000,
      text: '第一句',
      translation: 'First line',
      romanization: 'di yi ju',
    });
    expect(parsed.lines[1]).toMatchObject({ startMs: 3723250, endMs: 3725750, text: '第二句' });
  });

  it('supports offset times, nested syllable spans and entities/CDATA', () => {
    const parsed = parseTtmlLyrics(
      `<tt><body><div>
       <p begin="500ms" end="3s"><span begin="0.5s" end="2s"><span begin="500ms" end="1s">A&amp;B</span><span begin="1s" end="2s"><![CDATA[<C>]]></span></span></p>
       </div></body></tt>`,
    );
    expect(parsed.lines[0]).toMatchObject({ startMs: 500, endMs: 3000, text: 'A&B<C>' });
    expect(parsed.lines[0].words).toEqual([
      { startMs: 500, durationMs: 500, text: 'A&B' },
      { startMs: 1000, durationMs: 1000, text: '<C>' },
    ]);
  });

  it('spreads untimed TTML evenly over the duration', () => {
    const parsed = parseTtmlLyrics(
      `<tt itunes:timing="None"><body><div><p>甲</p><p>乙</p></div></body></tt>`,
      { durationSec: 100 },
    );
    expect(parsed.lines.map((l) => l.startMs)).toEqual([0, 50000]);
    expect(parsed.lines[1].endMs).toBe(100000);
  });

  it('derives missing word/line ends from the next word', () => {
    const parsed = parseTtmlLyrics(
      `<tt><body><div><p begin="0:01.000"><span begin="0:01.000">一</span><span begin="0:02.000">二</span></p></div></body></tt>`,
    );
    expect(parsed.lines[0].words?.[0].durationMs).toBe(1000);
    expect(parsed.lines[0].endMs).toBe(2400);
  });
});

describe('parseTtmlTime', () => {
  it('handles clock and offset formats', () => {
    expect(parseTtmlTime('0:01.500')).toBe(1500);
    expect(parseTtmlTime('01:02.500')).toBe(62500);
    expect(parseTtmlTime('1:02:03.250')).toBe(3723250);
    expect(parseTtmlTime('00:00:03:15', 30)).toBe(3500);
    expect(parseTtmlTime('12.5s')).toBe(12500);
    expect(parseTtmlTime('500ms')).toBe(500);
    expect(parseTtmlTime('2m')).toBe(120000);
    expect(parseTtmlTime('90f', 30)).toBe(3000);
    expect(parseTtmlTime('900t', 30, 100)).toBe(9000);
    expect(parseTtmlTime('')).toBeNull();
    expect(parseTtmlTime('soon')).toBeNull();
    expect(parseTtmlTime(undefined)).toBeNull();
  });
});

describe('malformed TTML tolerance', () => {
  it('returns zero lines instead of throwing', () => {
    expect(parseTtmlLyrics('').lines).toHaveLength(0);
    expect(parseTtmlLyrics('not xml at all').lines).toHaveLength(0);
    expect(parseTtmlLyrics('<tt><body><div><p begin="x">').lines[0]?.text).toBeUndefined();
    expect(parseTtmlLyrics('<tt><head><metadata/></head><body/></tt>').lines).toHaveLength(0);
    // Truncated mid-line still recovers the completed line.
    const truncated = parseTtmlLyrics(
      '<tt><body><div><p begin="0:01.000" end="0:02.000">完整行</p><p begin="0:03.000">被截',
    );
    expect(truncated.lines.map((l) => l.text)).toContain('完整行');
  });

  it('isTtmlText detects TTML and rejects LRC/plain text', () => {
    expect(isTtmlText(APPLE_TTML)).toBe(true);
    expect(isTtmlText('[00:01.00]歌詞')).toBe(false);
    expect(isTtmlText('plain lyrics')).toBe(false);
    expect(isTtmlText(null)).toBe(false);
  });
});

describe('pickLocalLyrics priority: .ttml > .lrc > embedded', () => {
  const lrc = '[00:01.00]外掛 LRC 行\n[00:05.00]第二行';
  const embedded = '內置歌詞';

  it('prefers the .ttml sidecar over .lrc and embedded', () => {
    const parsed = pickLocalLyrics(
      { sidecarTtml: APPLE_TTML, sidecarLyrics: lrc, embeddedLyrics: embedded },
      12,
    );
    expect(parsed?.source).toBe('local-ttml');
    expect(parsed?.hasWordTiming).toBe(true);
  });

  it('falls back to .lrc when the .ttml is malformed', () => {
    const parsed = pickLocalLyrics(
      { sidecarTtml: '<tt><body/></tt>', sidecarLyrics: lrc, embeddedLyrics: embedded },
      12,
    );
    expect(parsed?.source).toBe('local-lrc');
    expect(parsed?.lines[0].text).toBe('外掛 LRC 行');
  });

  it('falls back to embedded when .ttml and .lrc are unusable', () => {
    const parsed = pickLocalLyrics(
      { sidecarTtml: 'garbage', sidecarLyrics: '[ti:只有標題]', embeddedLyrics: embedded },
      60,
    );
    expect(parsed?.source).toBe('embedded');
    expect(parsed?.lines[0].text).toBe('內置歌詞');
  });

  it('parses TTML embedded in tags, still after a usable .lrc', () => {
    const withLrc = pickLocalLyrics(
      { sidecarLyrics: lrc, embeddedLyrics: APPLE_TTML },
      12,
    );
    expect(withLrc?.source).toBe('local-lrc');
    const embeddedOnly = pickLocalLyrics(
      { sidecarLyrics: null, embeddedLyrics: APPLE_TTML },
      12,
    );
    expect(embeddedOnly?.source).toBe('embedded');
    expect(embeddedOnly?.hasWordTiming).toBe(true);
    expect(embeddedOnly?.lines[0].text).toBe('最初の一行');
  });

  it('detects TTML returned in the sidecarLyrics field', () => {
    const parsed = pickLocalLyrics({ sidecarLyrics: APPLE_TTML, embeddedLyrics: null }, 12);
    expect(parsed?.source).toBe('local-ttml');
  });
});

describe('duet layout in the canvas lyric engine', () => {
  it('right-aligns duetSide=right lines, keeps others left', () => {
    const parsed = parseTtmlLyrics(APPLE_TTML, { durationSec: 12 });
    const measure = (text: string) => text.length * 10;
    const doc = layoutLyricLines(
      parsed.lines,
      { viewportWidth: 400, viewportHeight: 800, fontSize: 'standard', showTranslation: true },
      measure,
    );
    const left = doc.lines[0].mainRows[0];
    const right = doc.lines[1].mainRows[0];
    expect(left.x).toBe(doc.metrics.padX);
    expect(right.x).toBeGreaterThan(left.x);
    expect(right.x + right.width).toBeCloseTo(400 - doc.metrics.padX, 0);
    // Translation sub-line follows the same side.
    expect(doc.lines[1].transRows[0].x).toBeGreaterThan(doc.metrics.padX);
  });
});
