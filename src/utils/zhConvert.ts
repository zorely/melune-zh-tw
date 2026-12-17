import { ref, type Ref } from 'vue';

/**
 * Simplified Chinese -> Traditional Chinese via OpenCC (opencc-js).
 *
 * Two flavours, deliberately kept apart:
 * - s2twp (cn -> twp): character + Taiwan phrase conversion. For UI text
 *   and lyrics only ("软件" -> "軟體", "歌单" -> "播放清單").
 * - s2t (cn -> t): character-shape conversion only, no phrase rewriting.
 *   For song / artist / album names, where phrase conversion mangles real
 *   names ("Mike 曾比特" must not become "Mike 曾位元").
 *
 * The dictionary bundle (~1.1 MB) is lazy-loaded as a separate chunk on first
 * use so it never weighs down app startup. Until it arrives, the converters
 * return the input unchanged; once loaded, zhConvertVersion increments so
 * any Vue computed that read it re-runs and picks up the converted text.
 */

type ConverterFn = (text: string) => string;

// Taiwan-usage corrections on top of OpenCC s2twp, which over-converts some
// terms that are already correct in Taiwan (電台/平台/權限/點擊/查看/循環…)
// and under-converts a few mainland terms (歌单/云盘/局域网…).
const POST_FIXES: Array<[string, string]> = [
  ['電臺', '電台'], ['平臺', '平台'], ['臺灣', '台灣'], ['許可權', '權限'],
  ['舞臺', '舞台'], ['唱片臺', '唱片台'], ['沉浸臺', '沉浸台'], ['點選', '點擊'],
  ['檢視', '查看'], ['迴圈', '循環'], ['使用者端', '用戶端'], ['指令碼', '腳本'],
  ['映象', '鏡像'], ['字首', '前綴'], ['宣告', '聲明'], ['雲盤', '雲端硬碟'],
  ['歌單', '播放清單'], ['紅心', '收藏'], ['局域網', '區域網'], ['賬號', '帳號'],
  ['賬戶', '帳戶'], ['服務器', '伺服器'],
];

function applyPostFixes(text: string): string {
  let out = text;
  for (const [from, to] of POST_FIXES) out = out.split(from).join(to);
  return out;
}

let phraseConverter: ConverterFn | null = null;
let charConverter: ConverterFn | null = null;
let loadPromise: Promise<void> | null = null;

/** Reactive version counter: 0 = dictionary not loaded yet, >=1 = ready. */
export const zhConvertVersion: Ref<number> = ref(0);

export function isZhConvertReady(): boolean {
  return phraseConverter !== null && charConverter !== null;
}

/** Kick off (once) the lazy dictionary load. Safe to call repeatedly. */
export function ensureZhConvertLoaded(): Promise<void> {
  if (isZhConvertReady()) return Promise.resolve();
  if (!loadPromise) {
    loadPromise = import('opencc-js/cn2t')
      .then((mod) => {
        phraseConverter = mod.Converter({ from: 'cn', to: 'twp' });
        charConverter = mod.Converter({ from: 'cn', to: 't' });
        zhConvertVersion.value += 1;
      })
      .catch(() => {
        // Dictionary failed to load (e.g. chunk fetch error): stay in
        // pass-through mode and allow a later retry.
        loadPromise = null;
      });
  }
  return loadPromise;
}

function runConverter(converter: ConverterFn | null, text: string): string {
  if (!text) return text;
  if (!converter) {
    void ensureZhConvertLoaded();
    return text;
  }
  try {
    return converter(text);
  } catch {
    return text;
  }
}

/**
 * Convert Simplified Chinese text to Taiwan Traditional with phrase
 * conversion (s2twp). UI text and lyrics only — never names.
 * Returns the input unchanged while the dictionary is still loading
 * (and triggers that load); read zhConvertVersion in a computed to
 * re-render once conversion becomes available.
 */
export function convertToTraditional(text: string): string {
  if (!text) return text;
  if (!phraseConverter) {
    void ensureZhConvertLoaded();
    return text;
  }
  try {
    return applyPostFixes(phraseConverter(text));
  } catch {
    return text;
  }
}

/**
 * Character-shape-only Simplified -> Traditional (s2t), no phrase
 * conversion and no Taiwan-usage post-fixes. For song / artist / album /
 * playlist names: "林家谦" -> "林家謙", "无答案" -> "無答案", but
 * "曾比特" stays "曾比特" (never "曾位元"). English passes through.
 */
export function convertToTraditionalChars(text: string): string {
  return runConverter(charConverter, text);
}

/**
 * Display-layer conversion for song title / artist / album names:
 * Simplified Chinese tags render as Traditional (character shapes only,
 * s2t) only when the UI locale is zh-TW; other locales and English names
 * pass through untouched. Never writes back to the file tag or the stored
 * song object.
 */
export function convertNameText(text: string, effectiveLocale: string): string {
  if (!text || effectiveLocale !== 'zh-TW') return text;
  return convertToTraditionalChars(text);
}

/** @deprecated Use convertNameText for names; kept for existing callers. */
export function convertDisplayText(text: string, effectiveLocale: string): string {
  return convertNameText(text, effectiveLocale);
}

/**
 * DOM safety-net conversion (see zhDomConvert): remote UI text gets full
 * s2twp phrase conversion, but text that is already in Traditional
 * character shapes is left completely alone. Without this guard the DOM
 * pass would re-convert an already s2t-converted artist name and mangle
 * it ("曾比特" -> "曾位元") even though the name path itself is s2t.
 * Simplified input still converts fully ("软件" -> "軟體") because its
 * character shapes change under s2t.
 */
export function convertDomText(text: string): string {
  if (!text) return text;
  if (!isZhConvertReady()) {
    void ensureZhConvertLoaded();
    return text;
  }
  if (convertToTraditionalChars(text) === text) return text;
  return convertToTraditional(text);
}
