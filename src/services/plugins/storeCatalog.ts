import type { MelunePluginCategory, MelunePluginManifest } from './types';

/** 商店載入總逾時：骨架最長顯示這麼久，逾時一律退場到錯誤/備援狀態。 */
export const STORE_LOAD_TIMEOUT_MS = 15_000;

export interface StoreCatalogItem {
  manifest: MelunePluginManifest;
  registryUrl: string;
  registryName: string;
}

export type StoreCategoryFilter = 'all' | MelunePluginCategory;

export function filterStoreCatalog<T extends { manifest: MelunePluginManifest }>(
  items: readonly T[],
  category: StoreCategoryFilter,
): T[] {
  if (category === 'all') return [...items];
  return items.filter((item) => (item.manifest.category || 'utility') === category);
}

export type StoreViewState = 'loading' | 'error' | 'list' | 'empty';

/**
 * 商店畫面狀態判定（純函式，供 UI 與測試共用）：
 * - 有清單就顯示清單（即使遠端同步失敗、正在用內建備援清單）
 * - 沒清單且載入中、未逾時才顯示骨架
 * - 沒清單且（有錯誤或已逾時）顯示錯誤與重試，骨架永遠不會卡住
 */
export function resolveStoreViewState(input: {
  loading: boolean;
  error: string;
  catalogCount: number;
  elapsedMs: number;
  timeoutMs?: number;
}): StoreViewState {
  if (input.catalogCount > 0) return 'list';
  const timeoutMs = input.timeoutMs ?? STORE_LOAD_TIMEOUT_MS;
  if (input.error) return 'error';
  if (input.loading && input.elapsedMs < timeoutMs) return 'loading';
  if (input.loading && input.elapsedMs >= timeoutMs) return 'error';
  return 'empty';
}

/** 給 Promise 加總逾時；逾時 reject 繁體錯誤訊息，原 Promise 繼續在背景跑但不影響畫面。 */
export function withStoreTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number = STORE_LOAD_TIMEOUT_MS,
  timeoutMessage = '連線擴充商店逾時，請檢查網路後重試',
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
