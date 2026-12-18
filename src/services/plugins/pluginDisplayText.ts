import { convertToTraditional, zhConvertVersion } from '@/utils/zhConvert';
import type { MelunePluginManifest } from './types';

/**
 * 擴充套件說明文字的顯示層轉換（迷音 Mein 1.0.0 正式版原則）：
 * 套件本身、來源、功能、安裝流程全部不動；只有說明文字（tagline /
 * description）在 zh-TW 介面顯示時轉成繁體正體中文、台灣講法。
 * 套件名稱照原樣，不在此轉換。
 */
export function pluginDescriptionText(
  manifest: Pick<MelunePluginManifest, 'tagline' | 'description'>,
  effectiveLocale: string,
): string {
  const raw = manifest.tagline || manifest.description || '';
  if (effectiveLocale !== 'zh-TW' || !raw) return raw;
  // 讀取版本計數，讓字典載入完成後 Vue computed 重新計算
  void zhConvertVersion.value;
  return convertToTraditional(raw);
}
