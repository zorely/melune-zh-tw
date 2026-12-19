# 迷音 Mein 擴充套件伺服器

迷音 Mein App 擴充商店的 registry 與套件檔，放在使用者自己的 GitHub 上。

- Android 商店清單：`melune-registry.json`（14 款）
- 桌面版清單：`melune-desktop-registry.json`（10 款）
- 套件檔：`plugins/<套件 id>/index.js`，安裝時 App 會校驗 SHA-256

套件來源：HaydenXue/melune-plugins，MIT 授權（見 `LICENSE`，版權屬原作者）。
套件程式碼原樣保留、未修改；僅 registry 內的說明文字改為繁體正體中文、台灣講法，套件名稱照原樣。

## 上游同步

- 方式：GitHub Actions 每日台北時間 03:17 自動檢查上游 registry
  （`.github/workflows/sync-upstream.yml`），也可手動觸發
  （workflow_dispatch）或本機跑 `node scripts/sync-upstream.mjs`
  （`--dry-run` 只看不寫）。
- 規則：套件程式原樣同步並校驗 SHA-256；說明文字保留本分支繁體版；
  不加回版本限制；商店顯示資訊維持迷音自身。App 商店下次同步清單
  時自動看到新版。
- 失敗處理：任一下載或 SHA-256 校驗失敗，腳本整批中止、不寫入
  任何檔案，workflow 顯示失敗，商店維持上一版；隔日排程自動重試。
- 新套件：自動加入，說明文字先用上游原文，摘要會標記待繁體校訂，
  需人工改繁體後提交（同步不會覆蓋既有繁體說明）。
