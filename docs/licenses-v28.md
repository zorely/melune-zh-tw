# v2.8 新增第三方依賴授權聲明

迷音 MIYIN v2.8（階段二）新增下列第三方函式庫，僅在使用者主動使用對應功能時啟用：

| 函式庫 | 版本 | 用途 | 授權 |
| --- | --- | --- | --- |
| smbj（com.hierynomus:smbj） | 0.14.0 | SMB2/3 瀏覽與串流 | Apache License 2.0 |
| SLF4J API（org.slf4j:slf4j-api） | 2.0.16 | smbj 日誌介面 | MIT License |
| Apache Commons Net（commons-net:commons-net） | 3.11.1 | FTP/FTPS 瀏覽與串流 | Apache License 2.0 |
| Google Play services Cast Framework（com.google.android.gms:play-services-cast-framework） | 21.5.0 | Chromecast 投放 | Google APIs Terms of Service / Play services SDK 條款 |
| AndroidX MediaRouter（androidx.mediarouter:mediarouter） | 1.7.0 | Cast 裝置探索 | Apache License 2.0 |

## Apache License 2.0（摘要）

上述 Apache-2.0 函式庫依 Apache License, Version 2.0 授權使用、複製與散布，
全文見 https://www.apache.org/licenses/LICENSE-2.0 。使用時保留原著作權與授權聲明；
本軟體以「現況」提供，不附任何明示或默示擔保。

## MIT License（SLF4J）

SLF4J 依 MIT License 授權，著作權屬 QOS.ch。全文見 https://www.slf4j.org/license.html 。

## Google Cast SDK

Chromecast 功能使用 Google Play services Cast SDK，依 Google APIs 服務條款使用；
本程式未向 Google 註冊自訂 receiver app id，使用 Default Media Receiver 播放。

## 獨立實作聲明

v2.8 各功能（OpenSubsonic/Navidrome、Dropbox、UPnP renderer/server、處理後音訊投放、
DoP、SACD ISO 解析、耳機模擬、HiRes Direct 偵測、Shoutcast 目錄）為參考公開規格
（Subsonic/OpenSubsonic REST API、Dropbox API v2、UPnP AV、DoP 開放規格、
SACD Scarlet Book 公開結構、Shoutcast 目錄 API、Android audio policy 檔案格式）
之獨立實作，未複製任何第三方播放器的程式碼、資源或文案。
