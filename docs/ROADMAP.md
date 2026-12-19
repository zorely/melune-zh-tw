# 迷音 Mein 产品演进路线图（Roadmap）

> 官网：[https://github.com/zorely/miyin](https://github.com/zorely/miyin) · 源码：[`zorely/miyin`](https://github.com/zorely/miyin) · 官方插件源：[`zorely/miyin（plugins 分支）`](https://github.com/zorely/miyin（plugins 分支）)

本文档记录 **迷音 Mein** 基于社区高价值建议收束而成的分期演进路线图与长期架构铁律。

---

## 核心设计铁律

1. **UI 100% 弥音原生统一（绝不引入外部杂乱 UI）**
   - 所有插件均严格遵守 `melune-ext` 声明式 Liquid Glass 规范，由宿主统一渲染。
   - 后续多音源扩展（`v2.8.0`）坚持 **无头纯数据（Headless Source）** 原则：插件仅提供曲目检索、播放直链与歌词元数据，全部搜索页、播放页与换源抽屉 100% 由弥音原生渲染，确保视觉语言与交互体验绝对一致。
2. **能做成插件的尽量做成插件（主程序极简克制）**
   - 主程序仅承载必须位于 Android 原生层的核心播放体验（Jetpack Media3、原生锁屏、原生桌面悬浮歌词、零闪屏横屏舞台、iPadOS 级大屏自适应等）；
   - 外部平台歌单迁移、本地曲库识曲、音乐下载与第三方无头数据源均以独立可热更新的 `melune-ext` 扩展形式提供，用户按需安装、零主程序膨胀。
3. **永久开源免费 · 纯端侧直连 · 合规边界清晰**
   - 坚持 GPL-3.0 开源协议，永久无广告、无后台数据采集、零云端中转服务器。

---

## 里程碑规划

### Milestone 1 — `v2.6.0`（已发布 · 社区高呼声第一波）

- **Beta / 稳定版双更新渠道**：GitHub Actions 自动区分正式 Tag 与 `v*-beta*` / `v*-rc*` 预发布 Tag，独立维护 `updates/latest.json` 与 `updates/beta.json`，支持完整 SemVer 2.0 预发布排序；设置页将更新渠道收纳进可折叠区，保持首屏清爽。
- **原生 Kotlin 旗舰桌面悬浮歌词**：零 WebView `TYPE_APPLICATION_OVERLAY` 原生悬浮窗直连 `EchoPlaybackService`；支持 **弥音前台自动隐藏、退至桌面自动浮现**、设置页 **5 秒原地预览**、单/双行与译文、3 档字号、4 档配色（含动态封面取色）、拖动记忆、Liquid Glass 迷你播控条及 `FLAG_NOT_TOUCHABLE` 触摸穿透锁定 + 通知栏一键解锁。
- **横屏 Folia「封面矩阵画廊」**：新增横屏第 3 模式（双栏沉浸台 ↔ 封面矩阵 ↔ 3D 封面墙），3 行暗调密铺专辑墙防误触拖动 + 中央发光动态彩边主卡片 2 行实时逐字同步歌词 + 贴底细进度条，并精简右上角为 2 枚极简胶囊。
- **宿主 `kugou.playlist` 插件底座 & 官方插件 #6「歌单导入（`melune-playlist-import`）」**：直击网易云 / QQ 音乐歌单迁入痛点，支持短链重定向、网易云 `trackIds` 二段全量补全（打破公开接口 10 首限制）、QQ 音乐双通道解析与纯文本兜底、3 路并发酷狗精准匹配（过滤 DJ/Remix/Live）、一键建单写入或直接送入队列播放。
- **歌单体验重构**：自建/编辑歌单全部重构为统一 iOS 26 底部液态玻璃抽屉 + `playlists.ts` 0ms 乐观建单/加歌/删单与 25s 防云端缓存滞后覆盖守卫。

---

### Milestone 2 — `v2.6.1`（已发布 · 横屏双舞台彻底重构、千首大歌单续传与「本地识曲」）

- **横屏 2D 自由平铺 Folia 封面矩阵 & 120Hz 3D 封面墙彻底重写**：
  - 封面矩阵升级为真 2D 上下左右惯性自由拖拽画布 + 2D 视口虚拟化（仅挂载 ~24–36 个可见砖块，千首歌单恒定内存零卡顿）+ 当前播放曲目严丝合缝嵌在网格内 `2×2` 发光格位（彻底消除浮在页面上方压盖砖块与切歌 42 图重挂闪烁），附「回到当前播放」一键回弹胶囊，并自动暂停被遮挡的底层流体背景省 GPU；
  - 3D 封面墙改用 `touch-action: none` + 原生触控隔离与 Direct-DOM 120Hz 逐槽变换，彻底根治斜滑卡死、顶部遮挡与底部裁切。
- **「歌单导入」`v1.1.0` 千首大歌单旗舰引擎**：突破 300 首上限至 **2,000 首**（网易云全量批量补全 + QQ `musicu.fcg` 自动分页），4 路并发 + 429 限流退避 + 每 25 首持久化断点续传 + 非阻塞秒停 + 每批 30 首实时进度条、失败批重试与超限自动分卷。
- **宿主只读 MediaStore 底座 & 官方插件 #7「本地识曲（`melune-local-music`）」**：
  - 最小只读音频权限（`READ_MEDIA_AUDIO` / `READ_EXTERNAL_STORAGE maxSdkVersion=32`），`EchoPlaybackService` 本地 `content://`/`file://` 绕过 `SimpleCache` 零拷贝 0ms 离线直放；
  - 开放 `media.local` 沙箱权限与通用 `progress` / `track-list` 声明式 UI 块；插件提供本机扫描、目录筛选、文件名清洗与 3 路联网词图补全（本机原文件播放 + 高清封面 + 120Hz KRC 逐字歌词），并在资料库提供按需零膨胀快捷入口。

---

### Milestone 3 — `v2.6.2`（已发布 · Folia 插件化单画布重构 · Folia 歌词 · 双插件旗舰升级）

- **Folia 完全插件化解耦与单 `<canvas>` 120Hz 零黑洞重写**：将 Folia 从主程序彻底剥离为官方扩展 **[`melune-folia`](https://github.com/zorely/miyin/tree/plugins/plugins/melune-folia)（「封面视界」）**，开放 `landscape.stage` 与 `lyric.style` 声明式沙箱权限；宿主新建单层 `<canvas>` 舞台引擎并移除阻塞性 `out-in` 过渡，彻底解决 Android WebView 实机黑洞、缺块、屏幕闪烁及右上角按钮切不动问题。
- **Folia 高对比排版歌词预设**：支持由插件解锁「Folia 排版」视觉预设，兼容竖屏/沉浸台/封面矩阵共用并支持卸载自动回退。
- **声明式 Liquid Glass UI 组件矩阵升级**：新增 `segmented`、`hero-banner`、`filter-chips`、`search-bar`、`media-grid`、`stepper` 及带勾选/行尾直达动作的 `track-list`。
- **「本地识曲 `v2.0.0`」与「歌单导入 `v2.0.0`」全面重塑**：前者升级「曲库（歌曲 / 歌手头像墙 / 专辑封面墙 / 目录）｜识曲（自动 + 单曲手动搜歌纠错）｜设置」三段式体验；后者打造三步极简导入向导与导入前千首曲目核对替换工作台，支持一键跳转新歌单。

---

### Milestone 3.1 — `v2.6.3`（已发布 · 单画布 3D CoverFlow 零掉卡重塑 & Folia 视界交互精修）

- **3D 封面墙全单 `<canvas>` 透视重塑**：彻底淘汰 WebView 易触发 Viz/Skia Culling 的 DOM `preserve-3d` + `rotateY` + `will-change` 层，重构 `CoverFlowStage.vue` 为单层 `<canvas>` 14 切片透视梯形渲染引擎，确保切歌与高频切换下中心专辑卡、底栏控制与右上角 HUD 100% 稳定可见。
- **Folia 视界高对比与实时联动精修**：补齐 `contrast` / `highlightGlow` / `autoRecenter` 在横向矩阵与 `Folia` 排版歌词中的实时响应，解耦「单次手动切换舞台」与「默认横屏舞台」设置，为全部开关增加防抖与 Toast 即时反馈，并新增一键横屏直达体验按钮与设置页显式「默认横屏舞台」选择器。

---

### Milestone 3.2 — `v2.6.4-beta.1` → `v2.6.4-beta.2`（测试通道 · Canvas 1:1 竖版三栏封面墙 · 真 Folia 动能歌词 & `v2.0.0` 面板 · 双轨交叉叠化与 ITU-R BS.1770 双向响度均衡）

- **3D 封面墙圆角透视与柔光倒影重塑**：统一单 `<canvas>` 真针孔 3D 透视算法，所有倾斜侧卡与居中主卡均支持随角度连续变形的 `~17px` 透视圆角裁剪，消除 `0.04` 阈值硬切与硬角方砖观感，并以轻柔渐变镜面微倒影与漫反射光斑取代硬黑椭圆投影；根治 `<canvas>` 默认 `300×150` DOM 属性拉伸花屏，实现歌单 `/playlist/:id`、专辑 `/album/:id`、歌手 `/artist/:id` 圆形头像三栏跳转与即时播放队列切歌。
- **真 Folia 动能歌词引擎与 [`melune-folia v2.0.0`](file:///c:/develop/EchoMusicplugin/melune-plugins/plugins/melune-folia/index.js) 极简重构**：参考 `EchoMusic-org/folia-style` 打造竖屏/横屏统一的「经典散落律动 / 诗集居中大字 / 聚焦杂志」三风格动能大字舞台；插件设置重构为 `Folia 歌词 | 竖版视界 | 横版矩阵` 三选项卡液态玻璃 UI。
- **EchoMusic 双 `ExoPlayer` Ping-Pong 交叉过渡 & 真 ITU-R BS.1770 双向 LUFS 响度均衡**：升级 `PureToneDspAudioProcessor` K-加权侧链与 `-15.9..+11 dB` 双向防炸响度控制、`22ms` 快压防突响、双解码器 5 档过渡（节奏融合/自然衔接/淡入淡出/无缝播放/关闭）与 `0.94..1.06×` 对齐节拍、开始淡入时长、睡眠定时 `-18 LUFS` 夜间护耳，并在竖屏播放页爱心旁新增「播放顺序」快速切换圆钮。

---

### Milestone 4 — `v2.6.5`（下一期专攻 · iPadOS 旗舰 Pad / 折叠屏适配）

- **`sw600dp` 智能方向与多窗口分流**：手机端保持默认竖屏锁定 + 按需横屏沉浸台；平板 / 折叠屏展开态自动启用 `SCREEN_ORIENTATION_FULL_USER` 全向自由旋转并完整支持 Android 分屏 / 自由窗口（`resizeableActivity="true"`）。
- **iPadOS 液态玻璃侧边导航栏**：大屏下自动由底部胶囊切换为左置悬浮液态玻璃侧边栏（含自建歌单快捷直达与当前账号卡），主内容区启用自适应多列网格（4–6 列）。
- **大屏弹窗居中限宽**：所有 Bottom Sheet 与详情抽屉在平板大屏下自动收敛为居中 `max-width: 560px` 悬浮圆角卡片，彻底消除整屏拉宽失衡。
- **平板横屏自动宽屏播放台**：平板横屏展开播放页时默认直达双栏沉浸台 / 2D 封面矩阵，并同步优化悬浮迷你播放器布局。

---

### Milestone 4 — `v2.7.0`（官方插件：「音乐下载」与标准目录导出）

- **官方插件：「音乐下载」**：支持将已获授权曲目离线导出至系统标准目录 `Music/MIYIN/` 并自动写入曲目元数据与高清封面标签。

---

### Milestone 5 — `v2.8.0`（`melune-ext/v2` 无头纯数据源扩展）

- **升级 `melune-ext/v2` 协议**：新增 `music.source` 无头纯数据能力声明（`searchTracks`、`resolvePlayUrl`、`getLyrics`、`parsePlaylist`）。
- **100% 弥音原生 Liquid Glass UI 渲染**：所有可选社区无头音源插件的数据全部经由弥音原生搜索页、歌曲行、播放页与换源抽屉统一呈现，零外部 UI 注入，彻底兼顾开放音源生态与旗舰审美统一性。
