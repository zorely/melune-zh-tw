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
export function convertToTraditional(text: string): string {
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
