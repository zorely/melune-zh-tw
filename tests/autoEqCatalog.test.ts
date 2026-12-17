import { describe, expect, it, vi } from 'vitest';
import {
  parseAutoEqCatalog,
  searchAutoEqCatalog,
  type AutoEqEntry,
} from '@/utils/autoEqCatalog';

const HEADER = [
  '# autoeq-catalog v1\tcommit=7ae0f56d53074872b028649617a22bbb4232feb7\tbands: L<gain>=LSC Fc105 Q0.70, H<gain>=HSC Fc10000 Q0.70, else PK fc,gain,q; order=Filter1..10',
  'brand\tmodel\ttype\tsource\tpreamp\tbands',
].join('\n');

const BANDS = 'L6.5;105,-1.2,0.7;250,2,1.41;1000,-3,2;4000,1.5,3;H-8.6;6000,0.5,4;8000,-0.5,5;12000,1,6;16000,0,6';

function row(
  brand: string,
  model: string,
  type: string,
  source: string,
  preamp: string,
  bands: string = BANDS,
): string {
  return [brand, model, type, source, preamp, bands].join('\t');
}

const SAMPLE = [
  HEADER,
  row('Sennheiser', 'HD 600', 'over-ear', 'oratory1990', '-6.3'),
  row('Sennheiser', 'HD 600S', 'over-ear', 'crinacle', '-5'),
  row('Beyerdynamic', 'DT 770 Pro', 'over-ear', 'oratory1990', '-4.2'),
  row('Moondrop', 'Aria', 'in-ear', 'crinacle', '-3.1'),
  row('Moondrop', 'Aria Snow Edition', 'in-ear', 'Super Review', '-2.8'),
  row('Audio-Technica', 'ATH-M50x', 'over-ear', 'Innerfidelity', '-3.9'),
].join('\n');

describe('parseAutoEqCatalog', () => {
  it('parses rows and restores compact L/H shelf bands', () => {
    const entries = parseAutoEqCatalog(SAMPLE);
    expect(entries).toHaveLength(6);

    const hd600 = entries[0];
    expect(hd600.brand).toBe('Sennheiser');
    expect(hd600.model).toBe('HD 600');
    expect(hd600.type).toBe('over-ear');
    expect(hd600.source).toBe('oratory1990');
    expect(hd600.preampDb).toBe(-6.3);
    expect(hd600.bands).toHaveLength(10);
    expect(hd600.bands[0]).toEqual({
      type: 'low-shelf',
      frequencyHz: 105,
      gainDb: 6.5,
      q: 0.7,
      enabled: true,
    });
    expect(hd600.bands[1]).toEqual({
      type: 'peaking',
      frequencyHz: 105,
      gainDb: -1.2,
      q: 0.7,
      enabled: true,
    });
    expect(hd600.bands[5]).toEqual({
      type: 'high-shelf',
      frequencyHz: 10000,
      gainDb: -8.6,
      q: 0.7,
      enabled: true,
    });
    expect(hd600.bands.every((band) => band.enabled)).toBe(true);
  });

  it('handles CRLF, blank lines and negative shelf gains', () => {
    const text = `${HEADER}\r\n\r\n${row('AKG', 'K701', 'over-ear', 'oratory1990', '-2', 'L-1.5;H2')}\r\n`;
    const entries = parseAutoEqCatalog(text);
    expect(entries).toHaveLength(1);
    expect(entries[0].bands).toEqual([
      { type: 'low-shelf', frequencyHz: 105, gainDb: -1.5, q: 0.7, enabled: true },
      { type: 'high-shelf', frequencyHz: 10000, gainDb: 2, q: 0.7, enabled: true },
    ]);
  });

  it('skips malformed rows without dropping valid ones', () => {
    const text = [
      HEADER,
      row('Good', 'One', 'in-ear', 'crinacle', '-1'),
      'too\tfew\tcolumns',
      row('', 'NoBrand', 'in-ear', 'crinacle', '-1'),
      row('Bad', 'Type', 'on-ear', 'crinacle', '-1'),
      row('Bad', 'Preamp', 'in-ear', 'crinacle', 'loud'),
      row('Bad', 'PreampRange', 'in-ear', 'crinacle', '-99'),
      row('Bad', 'BandText', 'in-ear', 'crinacle', '-1', 'Lx;100,1,1'),
      row('Bad', 'BandParts', 'in-ear', 'crinacle', '-1', '100,1'),
      row('Bad', 'BandFreq', 'in-ear', 'crinacle', '-1', '5,1,1'),
      row('Bad', 'BandQ', 'in-ear', 'crinacle', '-1', '100,1,0'),
      row('Bad', 'BandGain', 'in-ear', 'crinacle', '-1', '100,99,1'),
      row('Bad', 'NoBands', 'in-ear', 'crinacle', '-1', ''),
      row('Good', 'Two', 'earbud', 'oratory1990', '0'),
    ].join('\n');

    const entries = parseAutoEqCatalog(text);
    expect(entries.map((entry) => entry.model)).toEqual(['One', 'Two']);
  });

  it('returns an empty array for empty or header-only text', () => {
    expect(parseAutoEqCatalog('')).toEqual([]);
    expect(parseAutoEqCatalog(HEADER)).toEqual([]);
  });
});

describe('searchAutoEqCatalog', () => {
  const entries: AutoEqEntry[] = parseAutoEqCatalog(SAMPLE);

  it('matches brand/model case-insensitively with AND across tokens', () => {
    expect(searchAutoEqCatalog(entries, 'SENNHEISER hd').map((e) => e.model)).toEqual([
      'HD 600',
      'HD 600S',
    ]);
    expect(searchAutoEqCatalog(entries, 'sennheiser aria')).toEqual([]);
    expect(searchAutoEqCatalog(entries, 'moondrop snow').map((e) => e.model)).toEqual([
      'Aria Snow Edition',
    ]);
  });

  it('matches the measurement source', () => {
    expect(searchAutoEqCatalog(entries, 'oratory1990').map((e) => e.model)).toEqual([
      'DT 770 Pro',
      'HD 600',
    ]);
    expect(searchAutoEqCatalog(entries, 'aria crinacle').map((e) => e.model)).toEqual(['Aria']);
  });

  it('matches compact queries against spaced / hyphenated models', () => {
    expect(searchAutoEqCatalog(entries, 'dt770').map((e) => e.model)).toEqual(['DT 770 Pro']);
    expect(searchAutoEqCatalog(entries, 'athm50x').map((e) => e.model)).toEqual(['ATH-M50x']);
  });

  it('filters by type when given', () => {
    expect(searchAutoEqCatalog(entries, 'aria', 'in-ear')).toHaveLength(2);
    expect(searchAutoEqCatalog(entries, 'aria', 'over-ear')).toEqual([]);
    expect(searchAutoEqCatalog(entries, '', 'over-ear').map((e) => e.model)).toEqual([
      'HD 600',
      'HD 600S',
      'DT 770 Pro',
      'ATH-M50x',
    ]);
  });

  it('ranks exact full-name and exact model matches first', () => {
    expect(searchAutoEqCatalog(entries, 'sennheiser hd 600')[0].model).toBe('HD 600');
    expect(searchAutoEqCatalog(entries, 'aria').map((e) => e.model)).toEqual([
      'Aria',
      'Aria Snow Edition',
    ]);
    expect(searchAutoEqCatalog(entries, 'hd 600').map((e) => e.model)).toEqual([
      'HD 600',
      'HD 600S',
    ]);
  });

  it('applies the result limit and defaults for empty queries', () => {
    expect(searchAutoEqCatalog(entries, '', undefined, 2)).toHaveLength(2);
    expect(searchAutoEqCatalog(entries, 'hd', undefined, 1).map((e) => e.model)).toEqual([
      'HD 600',
    ]);
    expect(searchAutoEqCatalog(entries, 'hd', undefined, 0)).toEqual([]);

    const many: AutoEqEntry[] = Array.from({ length: 80 }, (_, i) => ({
      brand: 'Brand',
      model: `Model ${i}`,
      type: 'in-ear',
      source: 'crinacle',
      preampDb: -1,
      bands: [],
    }));
    expect(searchAutoEqCatalog(many, 'brand')).toHaveLength(50);
    expect(searchAutoEqCatalog(many, '')).toHaveLength(50);
  });
});

describe('loadAutoEqCatalog', () => {
  it('fetches the catalog under BASE_URL once and caches the result', async () => {
    vi.resetModules();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => SAMPLE,
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const mod = await import('@/utils/autoEqCatalog');
      const first = await mod.loadAutoEqCatalog();
      const second = await mod.loadAutoEqCatalog();
      expect(first).toHaveLength(6);
      expect(second).toBe(first);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith('/autoeq/autoeq-catalog.tsv');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('clears the cache after a failed load so a retry can succeed', async () => {
    vi.resetModules();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => '' })
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => SAMPLE });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const mod = await import('@/utils/autoEqCatalog');
      await expect(mod.loadAutoEqCatalog()).rejects.toThrow('HTTP 404');
      await expect(mod.loadAutoEqCatalog()).resolves.toHaveLength(6);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
