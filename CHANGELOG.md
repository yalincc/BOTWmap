# 更新日志

> 版本号语义 = **主.板块.迭代**，第三位每发布一批 +1（规则见 `docs/spec/DEV-HANDBOOK.md` §3.2）。
> **本文件只记录已发布内容**；未发布的计划与待办一律记在 `docs/backlog/BACKLOG.md`，不在此占位。
> ★ **本仓库含多个程序、版本号各自独立**（在线地图 `BOTWmap` / 导航程序 `xnavi`），
> 因此**每条版本标题一律带程序名**，格式固定 `## [程序名 VX.Y.Z] - YYYY-MM-DD 摘要`——网页版写 `BOTWmap`，导航程序写自己的名字，**禁止只写一个版本号**（规则见 `docs/spec/DEV-HANDBOOK.md` §3.1 命名表）。
> ★ **每个版本条目开头必须放「摘要块」**（`> **摘要（Release 正文用这几条）**` + 3~5 条要点，每条 ≤25 字、动词开头）——它是 GitHub Release 正文的**唯一数据源**，直接复制不改写；发布页只写更新与下载，写法见 `docs/spec/RELEASE-NOTES.md`。
> ★ **活文档滚动瘦身（§3.7）**：本文件仅保留近期活跃版本（≤350 行）；2026-09 至 2026-11 历史版本已无损切入 docs/changelog/CHANGELOG-2026-09至11.md。

## 仓库维护：2026-10-23 仓库收敛整理（不占任何程序版本号）

> **目标**：GitHub 仓库只放「成品 + 门面」，开发流水线、源数据、历史程序全部本地维护。双端 main 已推送 `649533d`，远端哈希核对一致。

- **移出 GitHub（本地保留，git 历史可查）**：
  - 5 个已并入 xnavi 的定位程序目录 → `归档\弃用\`：`live-go` / `live-eden` / `live-cemu` / `enavi` / `enavi-gui`（含 ENAVI-HANDBOOK 随程序归档）
  - 源数据与生成输入：顶层 `data/`（msbt_zh 等 38 个）、`docs/`（11 个）、`tasks/`（153 个任务 YAML 底表）
  - Wails 生成物与模板：`xnavi-gui/build/README.md`、`xnavi-gui/frontend/wailsjs/`
- **规则变更**：版本报告 `docs/releases/*.md` 改为**本地维护、不入库**（发布记录以 CHANGELOG 为门面；DEV-HANDBOOK §3.1.1 / §3.5 已同步）；`.gitignore` 整体重写收敛
- **结果**：GitHub 顶层仅剩 `app/` + `xnavi/` + `xnavi-gui/` + `README.md` / `CHANGELOG.md` / `.gitignore` / `edgeone.json`

---

## [xnavi v4.3.0] - 2026-12-30 修复更新备份叠加、空闲写盘与本地小地图缓存优化

> **摘要（Release 正文用这几条）**
> - 修复更新备份叠加bug，优化自动清理旧残留
> - 优化空闲挂机时不再反复写入 status.json
> - 优化本地小地图瓦片缓存与目录读取性能

- **更新备份上限与启动清理（Debug #76）**：`xnavi-rc/updater.go` 新增 `pruneUpdateBackups(a, 1)`，在 `applyPending` 成功写回状态后与 `applyPendingExe` 启动时调用，按 `nav` / `map` / `tiles` 各仅留最新 1 份，失败回滚路径不变；新增 `TestPruneUpdateBackups`。
- **空闲状态快照零写盘（Debug #77）**：`xnavi-rc/core/monitor.go` 的 `statusLoop()` 剔除 `time` / `ageSec` 后比对业务快照指纹，无变化跳过写盘。
- **本地 `/botw/` 静态缓存头与目录缓存（Debug #78）**：`xnavi-rc/core/server.go` 新增 `withStaticCacheHeaders`（`assets/tiles/` 设 `public, max-age=604800`，HTML/JS/CSS/JSON 走 `no-cache`）；`resolveBotwFS()` 加 `2s` TTL 缓存避免并发重复读 `map_dir.txt` 与 `os.Stat`；更新 `TestResolveBotwFSLightweightMount`。

---

## [BOTWmap v2.0.0] - 2026-12-30 优化自定义语音包导入，支持最多10个语音包

> **摘要（Release 正文用这几条）**
> - 优化自定义语音包导入，支持最多10个语音包

- **自定义语音包上限与体验优化（Debug #79）**：`app/voice/voice-custom.js` 新增 `MAX_PACKS = 10` 硬上限（超出时提示用户先删旧包，不自动删除）、同名包覆盖确认、`QuotaExceededError` 中文提示；`app/voice/voice-nav.js` 列表显示单包占用大小（`(X.X MB)`）。
- **版本与缓存**：`APP_VERSION = 2.0.0`；`ui.js?v=134&b=20261230`、`voice-custom.js?v=2&b=20261230`、`voice-nav.js?v=12&b=20261230`。

---

## [xnavi v4.2.2] - 2026-12-29 修复本地小地图模式下重复扫描导致硬盘占用过高的bug

> **摘要（Release 正文用这几条）**
> - 修复本地小地图模式下重复扫描导致硬盘占用过高的bug
> - 优化本地静态资源访问性能

- **移除 HTTP 热路径重型目录校验（对齐 TOTKnavi）**：`xnavi-rc/core/server.go` 的 `resolveBotwFS()` 移除每请求执行的 `hasLocalMapDir(c)`（此前散装 `.webp` 形态下每请求会 `os.ReadDir` 扫描 9,000+ 张瓦片），改为轻量的「目录 + `index.html` 存在」校验并复用已挂载 `botwFS`；完整瓦片校验仅保留在 GUI 低频入口。
- **回归测试**：`xnavi-rc/core/server_test.go` 新增 `TestResolveBotwFSLightweightMount`，覆盖轻量挂载、复用缓存与 `index.html` 移除卸载。

---

## [BOTWmap v1.9.11] - 2026-12-28 修复存在已完成装备时地图武器图标无法完整显示的bug

> **摘要（Release 正文用这几条）**
> - 修复存在已完成装备时地图武器图标无法完整显示的bug

- **修复装备图层渲染中断（Debug #75）**：[equip.js](app/js/equip.js) `paint()` 中绘制已完成角标时将循环变量 `px` 误写为未定义的 `p`，导致视口内遇到首个已完成装备点即抛出 `ReferenceError: p is not defined`、后续图标（含初始台地火焰剑等野外点位）全部停止绘制；改为 `px` 后恢复完整绘制。
- **版本与缓存**：`APP_VERSION = 1.9.11`（同步修正 `v1.9.10` 遗留的 `'1.9.9'`）；`equip.js?v=51&b=20261228`、`ui.js?v=133&b=20261228`。

---

## [xnavi v4.2.1] - 2026-12-27 修复及优化 Eden 的一些 bug

> **摘要（Release 正文用这几条）**
> - 修复及优化 Eden的一些bug

- **DRAM 就绪门禁与移除全进程盲扫（Debug #73）**：`xnavi-rc/core/platform_eden.go` 移除 `edenHeapBlocks` 在 `findEdenDram` 未命中时的全进程 `MEM_MAPPED` 盲扫兜底（避免启动期触碰 GPU/Vulkan/Qt 共享内存），`edenGameReady` 改为直接判定 DRAM 就绪；`edenPlatform.Blocks(minMB>=256)` 碎片化时兜底返回 DRAM 块本身以维持 `GameLoaded` 判定准确。
- **单遍扫描与即时中止**：`xnavi-rc/core/watch_eden.go` 的 `Acquire()` 新增 DRAM 就绪门禁（未就绪零 `ReadProcessMemory` 调用）；原 `120m → 400m → 3000m` 三遍重复读合并为单遍扫描 + 升序分桶（`selectEdenDistanceBucket`，读量降为 1/3）；`scanBss` / `scanNearMulti` 接入 `ctx` / `stopCh` 取消与 `!hLive(h)` 失活早退。
- **多实例择优**：`edenFindPid()` 抽纯函数 `selectEdenPid` 对齐 `findLiveCemu`，可打开且已分配 DRAM 的实例优先，其次最大 PID，并修正误导性跳过日志；新增 `TestSelectEdenPid` 与 `TestSelectEdenDistanceBucket` 单测。

---

## [BOTWmap v1.9.9] - 2026-12-25 新增导入自定义语音包与语音设置页精简

> **摘要（Release 正文用这几条）**
> - 新增导入自定义语音包（.zip），支持本地离线保存与删除
> - 支持自由切换任意角色语音包，缺失词条自动回退内置语音

- **自定义语音包导入（`app/voice/voice-custom.js` / `voice-nav.js`）**：纯前端零依赖解析 `.zip` 并持久化至 `IndexedDB`，支持根目录或子目录音频切片、一键删除及缺失词条自动回退内置语音。
- **界面精简（`app/voice/voice-nav.js`）**：移除语音导航设置弹窗底部与 FAQ 页重复的实时导航下载卡片。
- **缓存与版本**：`APP_VERSION = 1.9.9`；`voice-custom.js?v=1&b=20261225`、`voice-nav.js?v=11&b=20261225`。

---

## [BOTWmap v1.9.8] - 2026-12-22 修复英杰之诗 DLC 接取地点与神庙流程

> **摘要（Release 正文用这几条）**
> - 修复四个英杰之诗 DLC 误标大精灵蒂拉接取的问题
> - 补齐四处英杰石碑、16 座 DLC 神庙与关键试练坐标
> - 完善《Ex 英杰们的诗篇》全流程指引与幻影战位置

- **清除脏接取点（Debug #68）**：`main_13`～`main_16` 原在 `quests-flowpts-baseline.json` 中误绑 `GreatFairyBeforeRevival`（大精灵蒂拉，西南角格鲁德沙漠），导致任务卡显示错误位置并拉出跨图连线；已在 `build_quests_from_romfs.py` 定点覆写后清零。
- **补齐 16 座 DLC 神庙与试练关键点**：对照 `progress_points.json` 与 `map_locations.js` 补全 `main_12`～`main_16` 的四处英杰石碑（`FldObj_DLC_HeroMapRelief_A_01`）、4 座初始台地神庙、12 座四英杰试练神庙（误差 `≤ 0.57m`）、沙海之主/熔岩巨人/飞行训练场等关键点及幻影盖侬/导师战位置。

---

## [BOTWmap v1.9.7] - 2026-12-22 升级官方龙轨迹、488 个掉落落点与龙详情卡

> **摘要（Release 正文用这几条）**
> - 升级三条龙轨迹为官方精确航线
> - 新增 488 个龙掉落落点开关
> - 新增龙详情卡，可查看前置与推荐刷点

- **官方精确航线（RomFS）**：从 `TitleBG.pack` 提取 32 条日常 `Connectable` 贝塞尔轨道（排除 9 条任务限定轨），补齐自适应方向箭头、`leadIn` 虚线及 `乌拉伊特湖 — 花柔莉亚湖` 去/返程深浅色区分与图例。
- **488 个龙掉落落点开关**：新增 `settings.extra.dragonDrops` 图层（默认关闭），悬停与点击卡片显示精确坐标并支持一键定位。
- **龙详情卡与统一图标**：统一三条龙透明底头部图标并参与地名避让；详情卡支持整卡拖拽、`下一条 ›` 循环切换、起点坐标定位、官方中英文前置任务链接（`访问英帕` / `吉塔·萨米神庙`）、推荐刷点与注意事项。

---

## [xnavi v4.2.0] - 2026-12-22 修复端口冲突定位死锁、增强更新提醒与清单兼容性

> **摘要（Release 正文用这几条）**
> - 修复端口冲突导致无法启动定位的问题
> - 优化新版本提醒，明确区分导航与离线地图更新
> - 增强检查更新兼容性，避免清单格式异常报错

- **三级端口绑定与动态端口发现（Debug #65）**：`xnavi-core` 端口绑定升级为 L1 通配独占 → L2 本机回环 → L3 `127.0.0.1:0` 动态回环三级兜底，逐级打印真实绑定错误；前端 `discover()` 优先读取 `status.json` 中的真实端口，避免固定端口 `8766~8770` 全失败导致 GUI 无法发送 `locate start`。
- **更新提醒重构**：顶栏保持极简单胶囊（有更新显示角标点，含地图更新为暖金色），并在普通模式顶部留白区按需悬浮展示 `28px` 极细更新条（明确写出导航/离线地图版本号，点 `×` 零跳动收起；进入更新页自动隐藏）。
- **状态与兼容性加固**：待机未选中平台时 `status.json` 不再误报兜底 `Ryujinx`；`updater` 对 `notes` 字段同时兼容 `[]string` 与单字符串，防止异常清单锁死更新检查。

---

## [BOTWmap v1.9.6] - 2026-12-21 统一坐标格式与完成声之记忆全量校对

> **摘要（Release 正文用这几条）**
> - 统一全站坐标显示格式为 X · Z · Y，修复部分错误标点
> - 完成 125 条声之记忆坐标与高度校对，优化卡片体验

- **坐标格式统一与 Z 轴修复（Debug #65）**：全站坐标显示统一为 `X · Z · Y`，并修复声之记忆 Z 轴符号反转。
- **声之记忆全量校对（125 条）**：对照 RomFS `radar-snapshot`、`data.js` 与 `regions.js` 补齐 `Y` 至 `125/125`（`80~787`），修复 `No.077` 时之神殿（原混入 TOTK 空岛）、`No.041` 拉尔斯池塘、`No.092` 骷髅池塘、`No.044` 卓拉王座室及 `No.014`/`No.034`/`No.054` 水平偏离。
- **声之记忆卡片体验优化**：新增 `‹` / `›` 上一条/下一条切换（同步地图居中脉冲定位，不自动播放），修复打开声之记忆卡后无法点击其他标点的问题。

---

## [BOTWmap v1.9.5] - 2026-12-21 修复克洛格存档同步漏标串标与任务文案勘误

> **摘要（Release 正文用这几条）**
> - 修复 216 个克洛格存档同步漏标与相邻串标问题
> - 修正海拉鲁猜谜试练答案错误和武器迷任务翻译错误

- **克洛格存档同步修复（Debug #63）**：`app/js/live.js` 的 `applyProgress()` 改为 `p.t + ':' + p.en` ID 精确匹配优先，`korok`（900/900）严禁回落 8px 坐标兜底，彻底消除 `v1.9.4` 坐标校准后 216 个漏标及 `Seed356`/`Seed357`、`Seed558`/`Seed078` 串标问题；16 个空 `en` 的 DLC 神庙与 `memory` 保留 8px 兜底。
- **任务文案勘误（Debug #63）**：修正 `app/data/quests.js`（及 `source/build_quests_from_romfs.py`）中 `side_133`「海拉鲁猜谜试练」第 4 题答案（`鼓隆的调味粉` → `酥麻鳟鱼`）及 `side_73`「年轻的武器迷」两处武器名（`斩风羽刀` → `斩风刀`、`冰冻枪` → `冰雪枪`），与官方 MSBT / 英文版一致。
- **规范补全**：`docs/spec/DEV-HANDBOOK.md` §3.4.2 新增标点坐标与存档匹配表联动核查规则。

---

## [BOTWmap v1.9.4] - 2026-12-21 校准全部 900 个克洛格真实坐标与高度

> **摘要（Release 正文用这几条）**
> - 校准全部 900 个克洛格真实坐标，消除最多 17m 偏移
> - 同步修正 900 个克洛格海拔高度，修复城堡等处串层

- **克洛格全量校准（Debug #62）**：对照 `romfs`（`radar-snapshot`）全部 900 个 `Npc_HiddenKorokGround`（567）与 `Npc_HiddenKorokFly`（333）完成 900/900 一一对齐，更新 `app/js/data.js` 坐标（803 个单点 `korok_path` 同步，97 个多点轨迹保留）与 `app/data/marker_heights.js` 高度；平面误差由中位 2.50m / 最大 17.44m（`Seed113`）降至 **0.00m**，高度偏差由最大 84.12m（`Seed356`）降至 **≤0.50m**；全分类体检确认宝箱/守护者/锅子/巨人/西诺克斯/高塔/大精灵等均精确（~0.19m）。

---

## [BOTWmap v1.9.3] - 2026-12-20 重建 152 条任务数据、校准坐标并更新帮助 FAQ

> **摘要（Release 正文用这几条）**
> - 以 romfs 官方简中重建全部 152 条任务并校对
> - 修正 EX/寻宝宝箱与神庙挑战真实坐标
> - 任务卡优化，完善任务流程地点
> - 更新帮助 FAQ 页，加入 xnavi 下载地址

- **任务唯一数据源重建与精简校对**：新增 `source/build_quests_from_romfs.py`（跳过 MSBT `\u000e` 控制码完整解码）生成唯一数据源 `data/quests-master.json`，`source/build_quests_v2.py` 单向编译至 `app/data/quests.js`；全部 152 条任务标题与官方简中对齐（修正 `卡兹利奇湖`→`卡兹溜湖`、`珂拉湖`→`珊湖`、`皮冈`→`康吉思`、`卡西`→`卡西瓦`、`剌穿`→`刺穿` 等历史错译），`desc` 改为精简要点、`note` 改为一句话避坑/技巧提醒（官方原文留档 `msbtDesc`）。
- **坐标与流程地点校准**：EX/DLC 及寻宝支线宝箱改从 `chests.js` / `map_locations.js` 注入真实坐标并新增 `chest`（宝箱）徽章；修复 `#2 / #3 / #6 / #11 / #18 / #24 / #29 / #35 / #36` 等 9 座神庙真实坐标与顺序并新增 `shrine`（神庙）徽章；完整保留既有回忆点/观测点/中间解谜点；新增通用规范 `docs/spec/QUEST-FLOW-RULES.md`。
- **任务卡与交互优化**：流程地点改为两列（序号 + 短名 + 类型徽章）；删除冗余完成状态提示行，修复未完成任务误报「无存档标志」；精简神庙已通关但挑战未完成提示；非 NPC 不再拼「对话」前缀；修复点击地图空白处无法关闭 `#settingsBox` 设置面板。
- **帮助 FAQ 与 xnavi 下载入口**：侧栏 `?` 悬停气泡精简为「帮助 FAQ」；在 `#helpBox` 与 `#voiceBox` 新增 `xnavi` 下载卡片（`GitHub` / `百度网盘` / `夸克网盘` / `交流QQ群` 单行按钮 + `疋林@Bilibili`）；精简合并「存档与进度同步」并重写 4 条真实高频常见问题，修复列表内 `<code>` 块级换行问题。

---

## [BOTWmap v1.9.2] - 2026-12-19 独立大师/普通模式并修复世界等级与黄金怪位阶

> **摘要（Release 正文用这几条）**
> - 新增设置「游戏模式」单选，分离大师与普通模式
> - 修复大师模式世界等级与怪物位阶整体少算一档
> - 同步地图 4 族黄金怪与人马，拆分「天空八爪怪」独立分类

- **游戏模式统一单选（Debug #59）**：`app/index.html` 与 `app/js/ui.js` 将原「大师模式怪」开关升级为「游戏模式：普通模式 / 大师模式」单选（默认普通模式）；连接 `xnavi` 时由 `/progress` 的 `hardMode` 自动同步，离线手动上传 `game_data.sav` 时按当前所选模式判定。
- **独立普通/大师位阶规则与黄金怪同步**：`app/js/enemy-tiers.js` 将 `calcTier()` 拆分为 `calcTierNormal` / `calcTierMaster`（大师模式整体 +1 档，4 族封顶黄金、依盖队封顶干部，并修复 `MoriblinSeries` 索引归一化）；地图同步升级 4 族黄金怪与 18 只可缩放人马显示名（切回普通模式自动还原白银）；普通模式不再显示「大师模式」字样、大师宝箱与天空八爪怪。
- **天空八爪怪独立分类与汉化**：叠加 `hardmode.js` 时将 609 条 `Enemy_AirOctarock` 拆入 `airoctarock` 分类并登记到 `BOTW_DATA.categories`（统一中文「天空八爪怪」），左侧栏将八爪怪与天空八爪怪置于「普通怪物」末尾。

---

## [BOTWmap v1.9.1] - 2026-12-18 优化离线地图连接逻辑

> **摘要（Release 正文用这几条）**
> - 优化离线地图连接逻辑

- **离线页统一走同源连接**：`app/js/live.js` 将 `LIVE_MIRROR` 判定由「非 `127.0.0.1/localhost` 的 HTTP」改为 `location.pathname.indexOf('/botw/') === 0`（对齐 TOTKmap），凡由 xnavi 静态托管的 `/botw/` 离线页一律直接使用同源 `location.origin`，跳过 5 端口探测。

---

## [xnavi v4.1.5] - 2026-12-18 优化置顶小窗

> **摘要（Release 正文用这几条）**
> - 优化置顶小窗

- **消除浮窗定时置顶误触发（Low 帧卡顿修复）**：`overlay_windows.go` `ensureTopmostIfCovered()` 新增两道过滤——跳过同为 `WS_EX_TOPMOST` 的系统辅助窗（如 Win10/11 常驻 `1×1` 的 `ThumbnailDeviceHelperWnd`）及与浮窗矩形不相交的窗口，避免每 500ms 误触发 `SetWindowPos` 扰动 DWM 合成器，彻底消除无边框全屏下的规律性 1% Low 帧掉帧。

---

## [xnavi v4.1.4] - 2026-12-17 高海拔神庙锚定、大师档识别与浮窗置顶优化

> **摘要（Release 正文用这几条）**
> - 修复多层与高海拔神庙进出定位偏移到海拉鲁中心
> - 修复大师档模式识别与缺表时自动存档不同步问题
> - 优化小地图浮窗无边框全屏置顶，并在 FAQ 补充设置指南

- **高海拔神庙进出锚定修复（Debug #53）**：`tracker.go` 拆分 `isShrineBox`（`|X|<300 && |Z|<300`，不限海拔）专用于运行时进出神庙，原 `isShrineScale`（`Y<50`）仅留给无前值冷启动与 Cemu L0 杂块筛选；`locate_loop.go` 撤回 35m 冗余出庙补丁并同步排除原点盒内 DLC 传送标注器，`beacon.go` 同步改用 `isShrineBox`，彻底解决达科·塔瓦等立体多层神庙（实测 `Y=131.5m`）进出偏移至海拉鲁中心。
- **大师档识别与同口径选档修复（Debug #54）**：实机字节验证 `AoC_HardMode_Enabled`（`0xE51256E2`）位于 `caption.sav` 而非 `game_data.sav`，且 `SaveTime` 存本地墙钟秒（UTC+8 比文件 `mtime` 快 `+28800s`）；`savefile.go` 新增 `readCaptionMeta` 优先读取 `caption.sav` 官方大师标志，`game_botw.go` 改为仅双方均具备 `caption.sav` 时比较 `SaveTime`、任一方缺失则回落同口径文件 `mtime`，消除缺 `caption.sav` 时新自动存档被压死 8 小时。
- **浮窗无边框全屏置顶优化与 FAQ（Debug #55）**：`overlay_windows.go` 锁定态补充 `WS_EX_NOACTIVATE` 并新增 500ms 轻量 Z-order 置顶保活（仅被可见窗口压住时重顶，不闪屏、不抢焦点）；`xnavi-rc/docs/FAQ.txt` 补充 N 卡 Vulkan 无边框全屏置顶设置指南（NVIDIA 控制面板将「Vulkan/OpenGL 现行方法」设为「优先在 DXGI 交换链上分层」）。

---

## [BOTWmap v1.9.0] - 2026-12-16 声之记忆（125 条）独立模块上线

> **摘要（Release 正文用这几条）**
> - 新增声之记忆 125 条（塞尔达日配原声 + 官方简中台词）
> - 支持实机跑图接近自动共鸣播报、地图标点与一键导航
> - 底栏新增独立声之记忆设置浮窗，PC 与手机双端适配

- **125 条完整声之记忆数据与原声**：新增独立可插拔模块 `app/voice-memories-botw/`，收录 Switch 2 版 Zelda Notes 全部 125 条塞尔达公主声之记忆；全量校对官方简中标题、简中地名与台词（补全截断与 OCR 错别字，清理 Wiki 残留），校准全部错位并拆分重合标点（125 点互异），125 条日语原声均从源音轨裁剪片头静音（libopus 16k VOIP，5.54MB），点击播放即秒响。
- **地图标点、自动共鸣与一键导航**：接入 Canvas `_extDraw`/`extHits` 高对比金色圆标、悬停名称条与重叠点选择器（`声之记忆 · 标题`）；实机跑图通过 `live.js` 软钩子按 15/35/60m 自动触发共鸣提示音并弹卡播报，剧情卡支持「🧭 导航」一键发起实时指路；切换条目自动停播上一条，已听进度独立存入 `localStorage['botwmap.vm.done.v1']` 不污染存档。
- **独立悬浮设置面板与双端适配**：底栏移除冗余「标记」入口并新增「🎙 声之记忆」，点击弹出与语音导航风格一致的独立悬浮设置面板（开启/关闭文字双态按钮、触发范围、地图标点、隐藏已听、导出/重置），与设置/语音面板互斥；手机端剧情卡自动顶部悬浮避开操作区。

---

## [xnavi v4.1.3] - 2026-12-16 Eden 主模块持久槽、四平台官方选档与定位稳态优化

> **摘要（Release 正文用这几条）**
> - 升级 Eden 定位为主模块持久槽，彻底修复进出神庙卡死与静物区锁错
> - 统一四平台改用 `caption.sav` 官方保存时间选档，修复 Ryujinx 选错旧槽
> - 优化过图读空策略为死守提示与中心区神庙出庙判定，减少误丢锁

- **Eden 迁入统一主循环与 L0 主模块持久槽**：`watch_eden.go` 移除旧独立状态机与 15s/90s 冻结补丁，正式接入 `locate_loop.go`；`platform_eden.go` 新增 `edenMainBssBlocks` 与 `FindEdenBssSlots` 扫描 Switch 主模块 `.bss` 跨场景持久槽（~48MB / 43ms，大传送与进出神庙地址永不销毁，放行神庙中轴线 `x==0`），未命中时自动降级 L1 User Heap 扩大窗口并改为「高 Run 32 + 近锚点 32」混合仲裁池，根治初始台地等静物密集区持续 `verified=false`。
- **四平台统一改用 `caption.sav` 官方保存时间选档**：`savefile.go` 新增 `readCaptionSaveTime` 解析同目录 `caption.sav` 官方 `SaveTime`（`0x0BA7CF40`，自动适配大小端）；`game_botw.go` `SaveAnchors` 按官方保存时间降序选档（缺失时回落 `mtime`），彻底根治 Ryujinx 事务批量刷盘导致永远错选 5 号旧槽；`WorldCoordOK` 补齐精确零轴贴地静态表拦截，`watch_ryujinx.go` 仲裁池同步升级为混合 64 槽。
- **四平台定位稳态优化**：`locate_loop.go` 移除模拟器端 10s 读空自动丢锁重扫（改为过图持续 `[hold]` 死守、满 15s 打引导日志提示存档或手工校准，PC 版保留 `healthChecker` 结构失效自动重锁）；神庙出庙判据补充 `dist3(cur, shrineEntr) < 35.0` 覆盖海拉鲁中心带神庙；补齐 `TestFindEdenBssSlots` 与 `TestSaveAnchorsUsesCaptionSaveTime` 单测。

---

## [xnavi v4.1.2] - 2026-12-15 模拟器权限诊断、Eden 存档路径修复与 FAQ

> **摘要（Release 正文用这几条）**
> - 统一模拟器权限不足（错误 5）提示与进程列表权限校验
> - 修复停止定位后手动指定未复位及 Eden 自定义路径读档问题
> - 新增随包 `FAQ.txt` 常见问题排查指南（支持在线更新拉取）

- **模拟器权限不足统一诊断与进程校验**：`watch.go` 新增 `emuAccessDenied`，当 Cemu / Ryujinx / Eden 进程存在但全部因权限不足（`ERROR_ACCESS_DENIED (5)`）无法打开时，统一输出权限提示；`control.go` `GET /processes` 对宽松匹配进程校验可访问性，无权限进程在 `AdvancedView.vue` 下拉框标为 `无权限(请管理员运行xnavi)` 且禁用点选，已退出进程不再列入；`/control: locate stop` 时调用 `setForcedKey("", 0)` 防止误选后卡死。
- **Eden 存档探测与手工指定修复**：`platform_eden.go` `SaveRoots()` 补充解析 Eden/Yuzu `qt-config.ini` 的自定义 `nand_directory`；`savefile.go` 在用户已在 GUI 手工指定 Eden 存档目录时跳过 `01007EF00011E000` 路径过滤。
- **随包 `FAQ.txt` 常见问题文档**：新增 `xnavi-rc/docs/FAQ.txt` 并接入 `release.ps1` 白名单，通过在线 `update` 自动下发至用户程序目录。

---

## [xnavi v4.1.1] - 2026-12-14 反馈邮箱与 Savage Wind 权限诊断优化

> **摘要（Release 正文用这几条）**
> - 新增反馈弹窗可选联系邮箱，便于作者直接回复跟进
> - 优化 Savage Wind 内存探测提示，权限不足时明确引导
> - 补充 Savage Wind 进程探测错误码日志，提升排障效率

- **反馈弹窗可选联系邮箱**：`FeedbackModal.vue`、`useCore.js` 与 `diagnostics.go` 新增选填 `contact` 邮箱字段；云端 `node-functions/api/diag.js` 写入摘要元数据与正文，且合法邮箱自动设置为邮件 `replyTo`，在邮箱中可直接回复用户（兼容旧版不传该字段）。
- **Savage Wind 探测错误码与权限不足提示**：`savagewind_mem.go`、`keys_savagewind.go` 与 `key.go` 透传 `OpenProcess` / `ReadProcessMemory` 的 Win32 错误码；`watch.go` 在候选未就绪时输出各 PID 失败环节与错误码，遇到 `ERROR_ACCESS_DENIED (5)` 明确提示以管理员身份运行 xnavi 或改用普通权限启动游戏。

---

## [xnavi v4.1.0] - 2026-12-14 软件内一键安装完整离线地图与单包发布

> **摘要（Release 正文用这几条）**
> - 新增软件内一键下载安装完整离线地图（断网与手机镜像均可直接用）
> - 优化本地离线地图完整性检测，修复残缺目录导致地图黑屏bug
> - 兼容旧版散装离线地图包，优化更新页状态显示与下载进度提示

- **软件内一键安装真离线地图（`.pack` 63 文件零冗余方案）**：`gen_manifest.py` 新增 `tiles` 段（直指线上已托管的 6 个 `.pack` + `tiles_idx.js` + 56 张低倍 `.webp`，共 41.33 MB，零 `tiles.zip`、零仓库增重）；独立版未装离线地图时保持零打扰（`mapReady=false` 不亮红点），在「更新」页 `[未安装]` 旁新增暖金胶囊「下载安装」，一键串联下载瓦片与地图数据并重启自动原子落地；后续地图改版仅增量拉取改动文件，老整合包散装 `.webp` 用户同样只走 `map` 增量不重下 `.pack`。
- **三端目录强校验与防黑屏兜底**：`updater.go`、`overlay_types.go`、`core/server.go` 统一采用 `hasLocalMap()` 双形态强校验（同时核验 `index.html`/`js/map.js` 及 `.pack` 大小或老散装 `.webp` 数量 ≥9000），PC 浏览器、游戏内小窗遇残缺 `app/` 自动回退在线地图，手机局域网镜像遇残缺目录返回引导页不黑屏。
- **更新页体验与发布防呆门禁**：按 `nav`/`map` 隔离 `pendingRestart` 防止重启态串台；下载进度条带后端阶段前缀；进「更新」Tab 自动静默检查；新增 `check_manifest_sync.py` + `.git/hooks/pre-push` 门禁推送前 100% 校验 `HEAD:app/` 与 `manifest.json` 一致；`release.ps1` 切换为单导航包默认发布（保留 `-WithMap` 备用）。

---

## [xnavi v4.0.3] - 2026-12-13 Cemu/Eden 定位修复与连接页地图来源开关

> **摘要（Release 正文用这几条）**
> - 修复 Cemu 多内存块时杂块抢锁导致的无法定位
> - 修复 Eden 原地微小抖动误判走动导致的红点错位
> - 新增高级设置连接页「地图来源」在线与本地切换开关

- **Cemu 多块候选择优（Debug #1）**：`platform_cemu.go` `cemuRWBlocks` 按 `AllocationBase` 去重并按块大小降序；`watch_cemu.go` `Acquire()` 收集全部块的 L0 候选，经 `pickCemuL0Pool` 优先大世界坐标（淘汰杂块原点小浮点），多候选交 `PickOffset` 按存档距离裁决，修复杂块抢锁误入神庙态导致的「一直找不到」。
- **Eden 走动仲裁与冻结判定收严（Debug #2）**：`watch_eden.go` 移除无净位移下限的 `c.micro >= 2` 分支，走动仲裁统一要求相对初始点净位移 `≥0.5m`（`edenArbitrationConfirmed`），彻底封死 0.1m 网格内静态双副本原地乒乓假验证；`lastMoveAt` 改为相对 `moveAnchor` 真实位移 `≥0.5m` 才刷新，活槽检测阈值同步提至 `0.5m`，恢复 15s 冻结自愈。
- **连接页地图来源开关（Debug #3）**：`AdvancedView.vue` 在「高级 → 连接」页顶部新增「地图来源」（`优先本地` / `在线`）胶囊开关，与小地图浮窗弹窗绑定同一个 `core.overlay.config.source` 双向即时同步。

---

## [BOTWmap v1.8.9] - 2026-12-10 神庙任务已通关提示与已完成任务绘制修复

> **摘要（Release 正文用这几条）**
> - 新增神庙已通关但挑战未点亮时的卡片提示
> - 修复未隐藏已完成任务时画布渲染报错

- **神庙任务卡提示**：`quest-card.js` 保持存档唯一真理口径，当对应神庙已通关但任务完成标志尚未点亮（未找接取 NPC 对话）时，在卡片顶部增加中英文提示，引导回 NPC 对话或手动标记隐藏。
- **已完成任务绘制修复**：修复 `quest-canvas.js` 未定义变量 `QD` 导致的 `ReferenceError`（改为 `global.QuestDone.srcOf(q.key)`），并同步 bump `index.html` 静态资源 `?v=`。

---

## [xnavi v4.0.2] - 2026-12-10 普通与大师模式存档自动隔离与界面紧凑优化

> **摘要（Release 正文用这几条）**
> - 新增普通与大师模式存档自动识别与严格隔离
> - 新增存档页读取模式切换与当前模式标识
> - 优化存档与重新定位页排版消除右侧滚动条

- **普通/大师模式隔离选档**：`savefile.go` 新增 `AoC_HardMode_Enabled` 与 `option.sav` `IsLastPlayHardMode` 解析；`game_botw.go` 按当前模式严格隔离普通槽（0~5）与大师槽（6~7），杜绝刚开大师档未过神庙时回退读旧普通档；`progress.go` 2s 轮询同步感知 `option.sav` 切模式与手动模式切换，`control.go` / `server.go` / `app.go` 暴露 `hardMode` 与 `saveMode`。
- **界面排版精简**：`AdvancedView.vue` / `app.css` 将当前模式标识与读取模式下拉合并进「存档信息」同一行并去掉 `.save-dirs` 行间横线；「重新定位」常用地点按钮仅显示地名（坐标留悬停提示），两页均不再出现右侧滚动条。

---

## [BOTWmap v1.8.8] - 2026-12-09 手动标记多方案、蓝勾区分与多端同步

> **摘要（Release 正文用这几条）**
> - 新增手动标记完成的多端同步优化
> - 浮窗、网页及平板手机多端实时同步操作
> - 设置页优化弹窗，新增手动标记管理设置

- **双层手动标记与蓝色对勾区分**：`map.js` 新增独立纯手动层 `manualDone` + `dedupeManualDone()` 与 `_mkDoneSrc()`，`_mkDone` 改为 `manualDone ∪ liveDone` 增量并集（存档同步绝不覆盖手动层）；`card-layout.js` / `map.js` / `chest.js` / `equip.js` / `quest-canvas.js` 对齐 TOTKmap 区分完成对勾颜色（存档完成=🟢绿勾 `#2fbf71`、手动标记=🔵蓝勾 `#38bdf8`）。
- **多端实时同步与多方案管理**：`ui.js` 新增 `BOTW_MANUAL_PROFILES`（默认方案 + 新建/切换/改名/删除/清空，并实时刷新本端与远端计数）；`live.js` 将 `manualProfiles`、4 组手动完成集合与自定义图钉 `customMarkers` 全部纳入 `/ui-prefs` 双向同步，网页/浮窗/平板手机操作实时一致。
- **底部弹层定位优化**：`style.css` / `ui.js` / `voice-nav.js` 新增共用 `positionAboveButton`，设置与语音弹层改为从对应底部按钮正上方弹出并做视口边界夹取。

---

## [xnavi v4.0.1] - 2026-12-09 全平台统一选档与全量进度一次下发

> **摘要（Release 正文用这几条）**
> - 统一四平台最新存档选档策略并补齐版本号识别
> - 修复存档写盘瞬间读取失败后漏重试导致的同步延迟
> - 升级核心一次下发全量同步数据，大幅提速宝箱与呀哈哈同步

- **四平台统一选档与自动重试**：`game_botw.go` 将 Savage Wind 并入 `Cemu / Eden / Ryujinx` 统一的 `mtime` 降序 + 排除空档策略；`savefile.go` `validSaveVersions` 补入 `0x4730`；`progress.go` 改为仅在刷新成功后推进 `lastScanModT`（撞上游戏写盘失败时 2s 自动重试），并追加简洁 `[save] updated` 更新日志。
- **全量存档解析收口到核心**：`source/build_save_stats.py` 扩展派生 `xnavi-rc/core/data/save_stats.json`；`save_stats.go` 与 `progress.go` 在 `/progress` 一次下发宝箱/任务/武器图鉴/讨伐/世界档位计分载荷，消除网页端重复下载 1MB 存档与主线程解析开销。

---

## [BOTWmap v1.8.7] - 2026-12-09 可升级宝箱标注、浮窗弹卡与 iPad 适配修复

> **摘要（Release 正文用这几条）**
> - 加速宝箱与克洛格实时存档同步并新增可升级宝箱标注
> - 支持浮窗小地图与隐藏界面点击弹卡并精简卡片排版
> - 修复 iPad 底部裁切并清理锅子等已下线分类旧缓存

- **极简实时同步与可升级宝箱**：`live.js` 删除 20s 盲轮询，仅响应核心 `progressGen` 变化一次消费 `/progress` 全量载荷（保留老版导航 `/save` 降级兼容）；`save_upload.js` 新增 `applySync`；新增 `app/data/chest_scaling.js`（romfs LevelSensor + 82 份 `*_Dynamic.smubin` 核验，23 种武器 / 170 个宝箱，按面板隐藏分逐行展示并高亮当前档位实际掉落）。
- **浮窗弹卡、手机端与 iPad 适配**：`live.js` / `chest.js` / `equip.js` / `quest-card.js` 解除浮窗与隐藏界面 `👁` 卡片隐藏并屏蔽浮窗划过预览，浮窗内隐藏区域/塔域/坐标冗余行；任务卡隐藏空前置/解锁行；「标记为未完成」改为「取消标记」；`card-layout.js` / `ui.js` / `style.css` 统一 `‹ › ⤢ ×` 顺位、切卡保持 `86vh` 展开态；`#app` 与 `#mapArea` 改为 `100dvh` + `safe-area-inset-bottom` 解决 iPad 底部裁切。
- **默认状态与残留分类清理**：`ui.js` 探索度面板默认收起、无缓存默认全选「探索」大组；`map.js` 建立侧栏 `ACTIVE_CATS` 白名单并在渲染、搜索、缓存与 `/ui-prefs` 恢复全链路过滤，彻底清理 `pot / raft / dragon / treasure` 等旧分类幽灵复活。

---

## [BOTWmap v1.8.6] - 2026-12-09 浮窗双向同步、侧栏 7 大组重构与图标对齐

> **摘要（Release 正文用这几条）**
> - 升级网页与浮窗双向同步，改导航语音默认静音
> - 重构左侧栏 7 大组分类与默认勾选，支持折叠
> - 更换大精灵泉与女神像图标

- **跨端双向同步与浮窗体验**：`app/js/live.js` 废除单向主从与窄屏误判（严格按 `?mini=1` 区分浮窗），改为对等双向同步 + 启动「先拉后推」，移出 `if (L.online)` 限制并补齐任务/高级设置/地名样式/运行时字段与克洛格懒加载联动，解决在线↔本地切换丢失设置及启动 `cats=3→8` 抖动；小窗专属 `miniCleanMode` 跨源继承不影响主网页；浮窗侧栏隐藏标题/副标题/探索度/存档/页脚并屏蔽扩展卡片 hover 弹窗；`app/voice/voice-nav.js` 浮窗模式独立键且默认静音（可点底栏语音按需开启）。
- **左侧栏 7 大组重构与图标对齐**：`map.js` / `ui.js` / `chest.js` / `equip.js` / `camp.js` / `quest-data.js` / `quest-panel.js` 调整大组顺位为「探索 → 收集 → 任务 → 装备 → 设施地点 → 强敌·Boss → 普通怪物」，默认仅勾神庙/DLC神庙/希卡塔，支持大组折叠与 42 项真实计数，去掉锅子与 1416 全营地行，优化人马/岩石巨人/营地刷新点命名；`style.css` 统一侧栏图标为 16px 对齐文字；新增透明 PNG 图标 `fountain.png` / `statue.png`；`index.html` 对应 `?v=` 已 bump。

---

## [BOTWmap v1.8.5] - 2026-12-08 神庙卡片任务/试炼补全、回忆副标题精简与商店汉化

> **摘要（Release 正文用这几条）**
> - 优化神庙卡片任务行显示官方挑战名并补全 42 座互跳
> - 补齐 16 座 DLC 神庙与卡亚·米瓦神庙的试炼名
> - 汉化 40 余处商店与旅馆中文名称并修正两处错标

- **神庙卡片与数据**：`ui.js` 将神庙卡挑战行改为 2 字标签「任务」（`Quest`）并展示官方挑战名 `sq.msbtName`（英文 `sq.en`），防具奖励行改为「防具」（`Armor`）防折行；修复 `quests.js` 中 `shrine_29` 名称为 `希·达哥兹神庙`（42/42 互跳闭环）；按 romfs `Dungeon.msbt.json` 补齐 `卡亚·米瓦神庙` 与 16 座 DLC 神庙的中英文试炼名（`data.js` / `i18n.js`）。
- **卡片去重与设施汉化**：`ui.js` 移除回忆卡重复的英文行并隐藏与主标题一致的副标题，补齐自定义标记中英文词条；`data.js` 23 条回忆英文名移除 `Recovered ` 前缀，并汉化 40 处英文旅馆/杂货店/防具店/染坊/珠宝店（同步修正格鲁德 `Inn01` 与利特村 `Slippery Falcon` 两处误标）；`index.html` 对应静态资源 `?v=` 已 bump。

---

## [BOTWmap v1.8.4] - 2026-12-07 DLC 橙色与大师模式红色渐进配色、DLC 神庙独立开关与公告精简

> **摘要（Release 正文用这几条）**
> - 新增 DLC 神庙橙色图标与独立显示开关
> - 统一 DLC 橙色、大师模式红色与普通黄色渐进配色
> - 更新公告弹窗精简为仅展示最新 3 个版本

- **图标与渐进配色**：新增 `app/assets/icons/shrine_dlc.png`（亮橙），重调色 `chest_dlc.png` / `quest_dlc.png` 为亮橙（`#f97316`）、`chest_hard.png` 为绯红（`#ef4444`），与普通宝箱金黄（`#f4b942`）形成黄→橙→红难度渐进；`chest.js` / `quest-data.js` / `quest-card.js` / `style.css` / `ui.js` 全站徽章与装备卡大师芯片同步闭环，图标加 `?v=2` 破缓存。
- **DLC 神庙独立开关**：`map.js` 新增 `shrine_dlc` 图层配置与 `_layerKey()` 路由（零改动 `data.js` 原 `cat`）；`ui.js` 探索收集组拆出本篇神庙（120）与 DLC 神庙（16）两行，带老缓存一次性自动迁移（`botwmap.migr.shrineDlc.v1`）。
- **公告与发布门禁**：`ui.js` 公告弹窗限制 `.slice(0, 3)` 仅展示最新 3 版；`xnavi-rc/tools/gen_manifest.py` 新增 `lint_notes()` 摘要块字数与反引号提示；`index.html` 静态资源 `?v=` 已 bump。

---

## [BOTWmap v1.8.3] - 2026-12-07 存档修改器多端口发现、英文界面补齐与数据源对齐

> **摘要（Release 正文用这几条）**
> - 存档修改器支持自动发现导航端口，端口被占用时不再断连
> - 补齐更新公告、隐藏界面与小窗展开按钮的英文界面翻译
> - 存档上传指引补充大师模式 6/7 号槽位说明
> - 装备卡片定位营地刷点与当前世界档位保持同步

- **多端口发现与数据源**：`app/save-edit/botw-ui.js` 新增 `resolveNaviSaveUrl()` 并发探测 `8766~8770` `/pos?who=save-edit` 并校验 `app=="xnavi"`；`app/js/equip.js` `locateCampPt()` 优先查 `window.BOTW_TIER_CAMPS` 并回退 `CAMP_WEAPONS`。
- **双语与指引**：`app/data/i18n/zh.js` / `en.js`、`app/index.html`、`app/js/live.js` 补齐 `foot.changelog`、`cl.*`、`map.cleanMode` / `map.cleanRestore` / `map.unlocated`、`side.expand` 与 `save.tip.master`（闭环 `F-017`）；`index.html` 与 `save-edit/editor.html` 静态资源 `?v=` 已 bump。

---

## [xnavi v4.0.0] - 2026-12-07 四平台合并正式版：局域网镜像抗代理、纯版本号更新判定与定位/存档加固

> **摘要（Release 正文用这几条）**
> - 修复开代理时手机镜像连接异常的问题
> - 优化应用内更新提示与公告弹窗滚动体验
> - 修复 Ryujinx 大师模式存档识别与 PC 版定位防假锁
> - 新增一键打开存档目录，接通自动同步存档开关
> - 优化问题诊断与反馈提交体验

- **Core 与定位加固**：`core/main.go` / `core/server.go` 复刻 `isVirtualIfaceName` / `isUsableLanIPv4` / `pickBestLanIPv4` / `currentLanURL`（跳过 Clash TUN `198.18.0.0/15`、CGNAT `100.64.0.0/10` 与虚拟网卡，20s 懒刷新，新增 `core/lan_test.go`）；`core/game_botw.go` 将 Ryujinx 并入 `mtime` 降序 + 空档过滤选档；`core/chain.go` / `tracker_savagewind.go` / `locate_loop.go` 增加 `chainCache.Verified`（确认真实移动 ≥1.5m 后落盘）与 `OnLockDropped()` 失锁清缓存；`core/control.go` / `progress.go` 接通 `POST /control {"target":"save","action":"start|stop"}` 控制后台 2s 轮询。
- **GUI 与前端打磨**：`app.go` 新增 `OpenSaveDir` Wails 绑定（同步 `useCore.js` / `AdvancedView.vue`）；`diagnostics.go` 回环探测加 `Transport: &http.Transport{Proxy: nil}`、同步物理网卡过滤、上报补顶层 `game`/`edition`/`emulator`；`FeedbackModal.vue` 加 15s 冷却；`updater.go` 严格按 `compareVersion(remote, local) > 0` 触发更新并补 `appVersion > navLocal` 手动覆盖保护，`AdvancedView.vue` 移除 build 括号指纹；`app.css` 为 `.ver-ul` 补 `max-height: 170px; overflow-y: auto`；`overlay_types.go` `probeCorePort()` 绕代理并校验 `app == "xnavi"`；`App.vue` / `NormalView.vue` 清理死字段 `preferLocal` 并接通 `autoSave` 同步。
- **工程与发版门禁**：`release.ps1` / `gen_manifest.py` / `updater.go` 补齐 `overlay_config.json` / `ui_prefs.json` / `.shared_l1_hash` / `profiles/` / `known_` 排除与黑名单；`release.ps1` 补 `check-exe-icon.py` 图标校验、保留未更新 `map`/`tiles` 清单段、自动清理孤儿 blob；已清理 `app/update/files/` 历史 14 个孤儿 blob（释放 140.99 MB）。

---

## [xnavi v4.0.0-rc3] - 2026-12-03 Cemu 定位修复、L1 配置单自学习与原生小地图浮窗

> **摘要（Release 正文用这几条）**
> - 修复 Cemu `AllocationBase` 回退导致无法取锁定位的严重问题
> - 新增原生 WebView2 无边框小地图浮窗（方形/圆形、热键、鼠标穿透、全分类同步）
> - 新增 Cemu L0 配置单同步与 L1 扫描自学习，兼容更多游戏版本与 MOD
> - 统一「打开地图」与小窗地图来源（优先本地离线，无本地自动回退在线）
> - 修复更新器版本号防降级判断与更新卡片版本胶囊截断问题
> - 修复 PC 版（Savage Wind）鼓隆城非空链表与神庙小坐标误判丢锁问题

- **Core 修复与升级**：`platform_cemu.go` 恢复 `mbi.AllocationBase` 块基址，修复 Cemu 2.x 下固定偏移错位 32MB/256MB 无法取锁；新增 `profile_cemu.go` 与 `watch_cemu.go` L0→L1 降级扫描（走动 3 次确认后自动生成 `profiles/local-cemu-*.json`）；新增 `ui_prefs.go`（`/ui-prefs`）与 `/deep-scan`，并在 `server.go` 修复 `/pos` `state.mu.RLock` 潜在递归读锁并广播 `uiPrefsGen`；PC 版（Savage Wind）在 `chain.go` 支持 `+0x120` 非空双向链表头校验（修复鼓隆城高温等状态丢锁），在 `tracker_savagewind.go` 去掉 `<100` 原点盒子过滤并与 `staticPtrAt0` 对齐（修复神庙小坐标误判丢锁），并在 `locate_loop.go` 补齐神庙冷启动持锁处理。
- **GUI 与原生小窗**：移植 `overlay_types.go` / `overlay_windows.go` / `overlay_other.go` 实现原生 WebView2 置顶小地图浮窗（`F8/F9/ALT+M` 热键、方形/圆形、透明度、鼠标穿透、同步显示分类）；`profiles_l1.go` 支持云端配置单同步与 SHA-256 去重分享；`AdvancedView.vue` 移除置灰 mod 适配，替换为「L1 配置单」操作栏；`updater.go` 新增 `compareVersion` 禁止线上旧版触发降级提示；`app.css` 修复更新卡片版本胶囊截断与小窗设置浮层字号。

---

## [BOTWmap v1.8.2] - 2026-12-03 去顶栏改底栏、小窗纯净模式、全分类同步与箭头修复

> **摘要（Release 正文用这几条）**
> - 修复 80ms 轮询下走路/跑步箭头朝向卡死问题，并统一模拟器与 PC 视野扇形逻辑
> - 移除顶部通栏改为全屏地图 + 底部居中浮动工具栏（标记/语音/设置），全端统一左侧栏把手
> - 新增小地图浮窗纯净模式（`?mini=1`）与主浏览器全分类同步（含材料懒加载与宝箱/装备/营地子类）
> - 新增隐藏界面眼睛按钮（底部居中显示实时三维坐标胶囊），统一 `<= 720px` 隐藏手机镜像

- **定位与渲染**：`live.js` 将朝向计算改为独立 2.0px（1.0m）累积锚点，解决低速移动不转向；取消视野扇形平台分流，统一为真实相机角优先、无相机回退运动朝向。
- **界面与同步**：`index.html` / `style.css` / `main.js` 去掉 `#topbar`、标题移入侧栏、底栏保留 3 按钮居中悬浮、`#sideCollapse` 全端可用；`ui.js` / `chest.js` / `equip.js` / `camp.js` / `map.js` 接入 `/ui-prefs` 全分类同步。

---

## [xnavi v4.0.0-rc2] - 2026-12-02 稳定性与体验集中修复 + 离线地图自定义目录

> **摘要（Release 正文用这几条）**
> - 修复多项核心隐患：SW 共享读档防丢档、西半区负坐标兜底、150–300m 短距传送不再卡 hold
> - 优化资源占用：按 PID 缓存模拟器版本、消除非 SW 场景每 2 秒后台拉起 tasklist
> - 修复界面失效项：自定义配色展开、更新进度条、日志级别高亮、顶栏与普通模式排版防偏移
> - 新增自定义离线地图目录（连接页浏览保存）与启动静默检查更新、按需单拉存档同步
> - 坐标显示升级为 X/Y/Z 三维口径，对齐地图高度标注

- **Core P0/P1 修复**：`savefile.go` / `server.go` 接回 `readFileShared`（`FILE_SHARE_DELETE` 防撞锁）；`chain.go` L2 锚点改 `float32` 比较修好西半区（X < 0）必败；`locate_loop.go` 修 150–300m 短距传送永久卡 `hold` 与 10s 连续读失败自动重扫；`progress.go` 修多槽存档 2s 无限重解析；`keys_emu.go` / `platform_*.go` 只读探测与句柄加锁防竞态；`savagewind_mem.go` 仅沙箱才走 `tasklist` 兜底；`winapi.go` 按 PID 缓存版本并消除 `go vet` 告警；`CoreVersion` 同步为 `v4.0.0-rc2`。
- **GUI & 更新引擎**：`CleanupStaleCore` 验进程路径防 PID 复用误杀；`RestartApp` 统一走助手释放单实例锁；`UpdateCheck` 锁外算哈希、修锁外读竞态与多段备份/回滚边界；新增「连接 → 离线地图」自定义目录（`map_dir.txt`，更新器与 `/botw/` 共用）与本地 `index.html` 检测；`diagnostics.go` 默认路由取局域网 IPv4。
- **前端与发布工程**：修复 `app.css` 3 处类名不匹配（自定义配色 / 更新进度条 / 日志着色）；顶栏去冗余 `PC` 标签、普通模式收紧三行行距并常驻 `X, Y, Z` 坐标框；接入「启动时检查更新」（静默检查 + 版本号红点直达）与「读取/刷新」按需单拉存档；新增一键构建/白名单打包/清单自检脚本 `xnavi-rc/tools/release.ps1`。

---

## [BOTWmap v1.8.1] - 2026-12-02 移动端交互优化、装备宝箱联动与离线增量更新接入

> **摘要（Release 正文用这几条）**
> - 优化手机端上半屏浮卡与上 6 下 4 定位布局、新增重叠标点列表
> - 新增装备与宝箱单点联动、Y 高度标注与不可达 Bug 宝箱提示
> - 接入 xnavi v4.0 离线地图增量更新清单（直连站点按文件哈希增量同步）

- **地图与交互**：对应近期 `ab04be8` 等地图改动定稿，正式作为 `v1.8.1` 接入 `/update/manifest.json` 地图段（`urlMode=path`，排除 `tiles/` 与 `update/`，离线地图包支持按改动文件增量更新）。

---

---

> **历史版本归档**：BOTWmap v1.8.1 之前的所有完整版本记录已无损归档至 [docs/changelog/CHANGELOG-2026-09至11.md](docs/changelog/CHANGELOG-2026-09至11.md)。
