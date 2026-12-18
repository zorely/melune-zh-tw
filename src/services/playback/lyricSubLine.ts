/**
 * 歌詞副行（翻譯／羅馬拼音）共用邏輯（v2.8.2 第 6 條）。
 *
 * 3D 封面牆（CoverFlow）與封面矩陣（Folia 馬賽克）歌詞面板的副行
 * 直接讀一般歌詞頁的同一組設定（settings.showTranslation /
 * settings.showRomanization），面板上的切換也寫回同一組設定，
 * 兩邊即時同步，不另存一份狀態。
 */

export type LyricSubMode = 'translation' | 'romanization' | 'off';

export interface LyricSubSettings {
  showTranslation: boolean;
  showRomanization: boolean;
}

export interface LyricSubLineLike {
  translation?: string | null;
  romanization?: string | null;
}

/** 目前模式：兩者都開時以翻譯為面板副行（歌詞頁仍同時顯示兩者）。 */
export function lyricSubMode(settings: LyricSubSettings): LyricSubMode {
  if (settings.showTranslation) return 'translation';
  if (settings.showRomanization) return 'romanization';
  return 'off';
}

/**
 * 面板副行文字：依設定挑翻譯或羅馬拼音，有資料才顯示。
 * 翻譯開但該行無翻譯、且發音也開著時，退回羅馬拼音（反之亦然）；
 * 只開一種時不跨界顯示另一種。
 */
export function pickLyricSubLine(
  line: LyricSubLineLike | null | undefined,
  settings: LyricSubSettings,
): { kind: Exclude<LyricSubMode, 'off'>; text: string } | null {
  if (!line) return null;
  const translation = String(line.translation || '').trim();
  const romanization = String(line.romanization || '').trim();
  if (settings.showTranslation && translation) {
    return { kind: 'translation', text: translation };
  }
  if (settings.showRomanization && romanization) {
    return { kind: 'romanization', text: romanization };
  }
  return null;
}

/**
 * 切換循環：翻譯 → 發音 → 關閉 → 翻譯。
 * 回傳要寫回共用設定的值（歌詞頁同步跟著變）。
 */
export function nextLyricSubSettings(settings: LyricSubSettings): LyricSubSettings {
  const mode = lyricSubMode(settings);
  if (mode === 'translation') return { showTranslation: false, showRomanization: true };
  if (mode === 'romanization') return { showTranslation: false, showRomanization: false };
  return { showTranslation: true, showRomanization: false };
}

/** 切換按鈕標籤（目前模式）。 */
export function lyricSubModeLabel(mode: LyricSubMode): string {
  if (mode === 'translation') return '譯';
  if (mode === 'romanization') return '音';
  return '關';
}
