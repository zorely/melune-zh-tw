# 迷音 · MIYIN（台灣正體中文版，與原版彌音共存）

本倉庫是 [HaydenXue/puretone](https://github.com/HaydenXue/puretone)（彌音 · MELUNE，作者 Hayden Xue）的台灣正體中文修改版，基於上游 v2.8.3，依 GNU GPL-3.0 授權發布，保留上游署名與授權條款。與上游作者及酷狗音樂官方無隸屬關係。

## 與上游的差異

- 介面預設台灣正體中文（zh-TW），App 名稱「迷音」，與原版「彌音」區分。
- 歌詞介面「詞軸」按鈕旁新增「繁」切換鈕：即時把歌詞簡體轉台灣繁體（OpenCC s2twp），偏好會記住。
- 本地音樂格式補齊：ALAC / AAC（.m4a、.aac、.mp4）、WAV、AIFF / AIF、AC3 / E-AC3 的辨識與播放路徑（各平台解碼能力見交付說明，AC3 桌面版需系統 ffmpeg 轉碼 fallback，Android 依裝置 MediaCodec）。
- 本地歌曲歌詞：優先讀同名 `.lrc` 側車檔，其次讀歌曲內置歌詞（MP4 ©lyr、ID3 USLT/SYLT、FLAC/Vorbis LYRICS 等），再退回線上歌詞。
- 成品平台：Android ARM64 APK、macOS ARM64 DMG、Windows ARM64 免安裝便攜版，由 `.github/workflows/zh-tw-build.yml` 以 GitHub Actions 編譯。
- 全介面台灣正體審查：硬編碼 UI 字串、zh-TW 語言包、Android/Kotlin、Rust 桌面字串逐一掃描修正（OpenCC s2twp + 台灣用語校正）；插件商店等遠端文案在顯示層轉繁體。伺服器回傳的歌曲/專輯名稱等第三方內容亦經顯示層轉換，使用者輸入不轉。
- 專輯「疊盤」顯示模式：搜尋專輯、歌手專輯、桌面本地音樂專輯可切換格狀/疊盤（CSS 3D 堆疊、書脊主色取樣、虛擬化捲動），偏好會記住，預設仍為格狀。
- 自動更新預設關閉，避免被上游版本覆蓋本修改版；更新檢查指向本倉庫。

## 安裝注意

- Android package name 為 `tw.zorely.miyin`（原版 `com.xhd2005.puretone`），使用本版自己的簽名，**可與原版彌音同時安裝、資料互不影響**，不需卸載原版。
- macOS DMG（迷音.app） 未經 Apple 公證（ad-hoc 簽名），第一次開啟請右鍵 → 開啟。
- Windows 便攜版免安裝，`WebView2Loader.dll` 需與 `MIYIN.exe` 放在同一目錄。

## 授權

GNU General Public License v3.0，見 [LICENSE](LICENSE)。音樂、歌詞、封面等內容權利歸原權利人所有，請支持正版音樂服務。
