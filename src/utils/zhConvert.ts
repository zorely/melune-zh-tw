import { ref, type Ref } from 'vue';

/**
 * Simplified Chinese -> Traditional Chinese (Taiwan, with phrase conversion)
 * via OpenCC (opencc-js, cn -> twp, i.e. s2twp).
 *
 * The dictionary bundle (~1.1 MB) is lazy-loaded as a separate chunk on first
 * use so it never weighs down app startup. Until it arrives,
 * convertToTraditional() returns the input unchanged; once loaded,
 * zhConvertVersion increments so any Vue computed that read it re-runs and
 * picks up the converted text.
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

let converter: ConverterFn | null = null;
let loadPromise: Promise<void> | null = null;

/** Reactive version counter: 0 = dictionary not loaded yet, >=1 = ready. */
export const zhConvertVersion: Ref<number> = ref(0);

export function isZhConvertReady(): boolean {
  return converter !== null;
}

/** Kick off (once) the lazy dictionary load. Safe to call repeatedly. */
export function ensureZhConvertLoaded(): Promise<void> {
  if (converter) return Promise.resolve();
  if (!loadPromise) {
    loadPromise = import('opencc-js/cn2t')
      .then((mod) => {
        converter = mod.Converter({ from: 'cn', to: 'twp' });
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

/**
 * Convert Simplified Chinese text to Taiwan Traditional (s2twp).
 * Returns the input unchanged while the dictionary is still loading
 * (and triggers that load); read zhConvertVersion in a computed to
 * re-render once conversion becomes available.
 */
/**
 * Display-layer conversion for song title / artist / album names (v2.2):
 * Simplified Chinese tags render as Taiwan Traditional only when the UI
 * locale is zh-TW; other locales and English names pass through untouched.
 * Never writes back to the file tag or the stored song object.
 */
export function convertDisplayText(text: string, effectiveLocale: string): string {
  if (!text || effectiveLocale !== 'zh-TW') return text;
  return convertToTraditional(text);
}

export function convertToTraditional(text: string): string {
  if (!text) return text;
  if (!converter) {
    void ensureZhConvertLoaded();
    return text;
  }
  try {
    return applyPostFixes(converter(text));
  } catch {
    return text;
  }
}
