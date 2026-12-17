/**
 * AutoEq 離線目錄：解析 / 搜尋 / 載入。
 *
 * 目錄檔 `public/autoeq/autoeq-catalog.tsv` 為 AutoEq
 * (jaakkopasanen/AutoEq, MIT) 參數 EQ 結果的去重精簡版，
 * 來源 commit 與欄位格式見 `public/autoeq/NOTICE`。
 * 本模組只做純前端解析與搜尋，不連網（load 時 fetch 本地靜態檔）。
 */

export type AutoEqType = 'over-ear' | 'in-ear' | 'earbud';

export type AutoEqBandType = 'peaking' | 'low-shelf' | 'high-shelf';

export interface AutoEqBand {
  type: AutoEqBandType;
  frequencyHz: number;
  gainDb: number;
  q: number;
  enabled: boolean;
}

export interface AutoEqEntry {
  brand: string;
  model: string;
  type: AutoEqType;
  source: string;
  preampDb: number;
  bands: AutoEqBand[];
}

/** compact band `L<gain>` 還原值（上游 Filter 1，LSC）。 */
const LOW_SHELF_FREQUENCY_HZ = 105;
/** compact band `H<gain>` 還原值（上游 Filter 6，HSC）。 */
const HIGH_SHELF_FREQUENCY_HZ = 10000;
const SHELF_Q = 0.7;

const AUTOEQ_TYPES: ReadonlySet<string> = new Set(['over-ear', 'in-ear', 'earbud']);

/** 搜尋預設回傳上限，避免一次渲染整個目錄。 */
export const AUTOEQ_SEARCH_DEFAULT_LIMIT = 50;

const NUMBER_PATTERN = /^-?\d+(\.\d+)?$/;

function parseCatalogNumber(raw: string, min: number, max: number): number | null {
  const text = raw.trim();
  if (!NUMBER_PATTERN.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < min || value > max) return null;
  return value;
}

function parseBand(raw: string): AutoEqBand | null {
  const text = raw.trim();
  if (!text) return null;

  // L<gain> / H<gain>：shelf 的 Fc/Q 固定，還原為完整 band。
  if (text[0] === 'L' || text[0] === 'H') {
    const gainDb = parseCatalogNumber(text.slice(1), -30, 30);
    if (gainDb === null) return null;
    return text[0] === 'L'
      ? { type: 'low-shelf', frequencyHz: LOW_SHELF_FREQUENCY_HZ, gainDb, q: SHELF_Q, enabled: true }
      : { type: 'high-shelf', frequencyHz: HIGH_SHELF_FREQUENCY_HZ, gainDb, q: SHELF_Q, enabled: true };
  }

  // <fc>,<gain>,<q>：peaking。
  const parts = text.split(',');
  if (parts.length !== 3) return null;
  const frequencyHz = parseCatalogNumber(parts[0], 10, 24000);
  const gainDb = parseCatalogNumber(parts[1], -30, 30);
  const q = parseCatalogNumber(parts[2], 0.05, 20);
  if (frequencyHz === null || gainDb === null || q === null) return null;
  return { type: 'peaking', frequencyHz, gainDb, q, enabled: true };
}

function parseRow(line: string): AutoEqEntry | null {
  const columns = line.split('\t');
  if (columns.length !== 6) return null;
  const [brand, model, type, source, preamp, bandsText] = columns.map((c) => c.trim());
  if (!brand || !model || !source) return null;
  if (!AUTOEQ_TYPES.has(type)) return null;

  const preampDb = parseCatalogNumber(preamp, -30, 30);
  if (preampDb === null) return null;

  const bandTexts = bandsText.split(';');
  if (bandTexts.length === 0 || bandTexts.length > 20) return null;
  const bands: AutoEqBand[] = [];
  for (const bandText of bandTexts) {
    const band = parseBand(bandText);
    if (band === null) return null;
    bands.push(band);
  }

  return { brand, model, type: type as AutoEqType, source, preampDb, bands };
}

/**
 * 解析 autoeq-catalog TSV 全文。`#` 註解行、欄位表頭與空白行略過；
 * 欄位數 / 類型 / 數值不合規格的壞行整行跳過，不中斷解析。
 */
export function parseAutoEqCatalog(text: string): AutoEqEntry[] {
  const entries: AutoEqEntry[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line === 'brand\tmodel\ttype\tsource\tpreamp\tbands') continue;
    const entry = parseRow(line);
    if (entry !== null) entries.push(entry);
  }
  return entries;
}

function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** 去掉非英數字元，讓 `dt770` 能對上 `DT 770`、`athm50x` 對上 `ATH-M50x`。 */
function compactText(text: string): string {
  return text.replace(/[^a-z0-9]/g, '');
}

/** 單一 token 對單一欄位的分數；0 = 不符。weight 區分欄位重要性。 */
function scoreField(field: string, token: string, weight: number): number {
  if (field === token) return 100 * weight;
  if (field.startsWith(token)) return 60 * weight;
  if (field.split(/[^a-z0-9]+/).some((word) => word.startsWith(token))) return 45 * weight;
  if (field.includes(token)) return 30 * weight;
  const compactToken = compactText(token);
  if (compactToken && compactText(field).includes(compactToken)) return 20 * weight;
  return 0;
}

/**
 * 搜尋目錄：query 以空白分詞，token 之間 AND；每個 token 不分大小寫
 * 對 brand / model / source 任一欄位子字串比對（另含去符號比對）。
 * `type` 有給時先按耳機類型過濾。排序：完整片語與欄位命中品質優先，
 * 其次 brand → model → type → source 字母序；回傳上限預設 50。
 * 空 query 視為瀏覽，回傳（過濾後）目錄原序前 limit 筆。
 */
export function searchAutoEqCatalog(
  entries: readonly AutoEqEntry[],
  query: string,
  type?: AutoEqType | null,
  limit: number = AUTOEQ_SEARCH_DEFAULT_LIMIT,
): AutoEqEntry[] {
  if (limit <= 0) return [];
  const pool = type ? entries.filter((entry) => entry.type === type) : [...entries];
  const tokens = normalizeText(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return pool.slice(0, limit);

  const phrase = tokens.join(' ');
  const scored: { entry: AutoEqEntry; score: number }[] = [];

  for (const entry of pool) {
    const brand = normalizeText(entry.brand);
    const model = normalizeText(entry.model);
    const source = normalizeText(entry.source);

    let score = 0;
    let matched = true;
    for (const token of tokens) {
      const tokenScore = Math.max(
        scoreField(brand, token, 3),
        scoreField(model, token, 3),
        scoreField(source, token, 1),
      );
      if (tokenScore === 0) {
        matched = false;
        break;
      }
      score += tokenScore;
    }
    if (!matched) continue;

    const fullName = `${brand} ${model}`;
    if (fullName === phrase) score += 1000;
    else if (fullName.startsWith(phrase)) score += 400;
    else if (fullName.includes(phrase)) score += 200;

    scored.push({ entry, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const byBrand = compareText(a.entry.brand, b.entry.brand);
    if (byBrand !== 0) return byBrand;
    const byModel = compareText(a.entry.model, b.entry.model);
    if (byModel !== 0) return byModel;
    const byType = compareText(a.entry.type, b.entry.type);
    if (byType !== 0) return byType;
    return compareText(a.entry.source, b.entry.source);
  });

  return scored.slice(0, limit).map(({ entry }) => entry);
}

function compareText(a: string, b: string): number {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

let catalogPromise: Promise<AutoEqEntry[]> | null = null;

/**
 * 載入並解析離線目錄（fetch 本地靜態檔，結果快取；
 * 失敗時清除快取，下次呼叫可重試）。回傳的陣列為共用快取，
 * 套用 EQ 時請複製 bands 再修改，勿直接改動。
 */
export function loadAutoEqCatalog(): Promise<AutoEqEntry[]> {
  if (catalogPromise === null) {
    const base = import.meta.env.BASE_URL || '/';
    const url = `${base.endsWith('/') ? base : `${base}/`}autoeq/autoeq-catalog.tsv`;
    catalogPromise = fetch(url)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`AutoEq catalog load failed: HTTP ${response.status}`);
        }
        return parseAutoEqCatalog(await response.text());
      })
      .catch((error: unknown) => {
        catalogPromise = null;
        throw error;
      });
  }
  return catalogPromise;
}
