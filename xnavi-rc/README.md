# xnavi-rc 工程说明

新版线（合并模拟器与 PC 移植版）的源码工程。老的 `xnavi/`、`xnavi-pc/`、`xnavi-gui/` 冻结不动，出问题随时能编回旧版。

```
xnavi-rc/
  core/        Go：四把钥匙 + 定位主干 + 存档 + HTTP 服务（xnavi-core.exe）
  frontend/    Vue3 + Vite：界面（构建产物内嵌进 GUI）
  app.go       外壳：拉起/停止 core、转日志、更新引擎（updater.go）
  main.go      入口：窗口参数；--update-check 等无界面自检
  tools/       发布辅助脚本（gen_manifest.py）
  build/       图标与 Wails 资源
```

## 构建

```bash
# core（关掉控制台窗口的正式构建）
cd core && go build -trimpath -ldflags "-s -w" -o xnavi-core.exe .

# 界面外壳（必须用 wails，不能用 go build，否则丢图标与 manifest）
cd .. && wails.exe build -skipbindings

# 图标自检：必须看到 MATCH
python ../tools/check-exe-icon.py build/bin/xnavi.exe build/windows/icon.ico
```

## 运行参数的两种风格

`core` 只认位置参数传端口：`xnavi-core.exe --no-open 8770`。
`xnavi.exe`（GUI）另有自检参数，跑完即退、不进界面：

```bash
xnavi.exe --update-check             # 打印更新状态 JSON
xnavi.exe --update-download=nav      # 只下载到待应用区，不动现有文件
xnavi.exe --update-apply=nav         # 下载并立即应用（map 同理）
xnavi.exe --apply-update --pid=N --workdir=DIR   # 助手模式（内部用）
```

## 增量更新怎么发

更新源固定 `https://botw.yalin.site/update/`。开发调试可用 `update-source.txt`
（放在 GUI 同目录，写一行地址）或环境变量 `XNAVI_UPDATE_BASE` 覆盖。

**发布四步**（版本号按铁律，发布那刻才定）：

1. 准备两个目录：程序包内容（`xnavi.exe` + `xnavi-core.exe` + `data/` + `certs/` …）、
   离线地图包内容（即 `app/` 里的文件）。
2. **瓦片单独打整包**（本地 1 万张 webp，EdgeOne 存不下，只能整包 zip）：
   ```bash
   python tools/pack_tiles.py --tiles-dir ../app/assets/tiles \
     --version vA.B.C --out out/tiles-vA.B.C.zip            # 默认 mode=webp
   ```
   ⚠️ 瓦片目录里同一批瓦片有**两种形态**：`*.webp`（散装 10096 个 / 41MB，离线用）
   和 `*.pack` + `tiles_idx.js`（6 个 / 41MB，部署用，省文件数）。两者内容重合，
   一起打包就是双倍体积。脚本默认只打 webp（离线包要能双击 index.html）；
   要出部署用的包加 `--mode pack`。
   把 zip 传到 GitHub Release（或网盘手动下载），拿到下载直链。
3. 生成清单（文件按 sha256 内容寻址，没变的文件不会重复产出）。
   **公告正文直接从 CHANGELOG 该版本的「摘要」块抽**，不另写一份：
   ```bash
   python tools/gen_manifest.py \
     --nav-dir <程序包目录> --nav-version vX.Y.Z \
     --nav-notes-from-changelog ../CHANGELOG.md --nav-program xnavi \
     --map-dir <地图目录>   --map-version vA.B.C \
     --map-notes-from-changelog ../CHANGELOG.md --map-program BOTWmap \
     --tiles-zip out/tiles-vA.B.C.zip --tiles-version vA.B.C \
     --tiles-url https://github.com/<owner>/<repo>/releases/download/<tag>/tiles-vA.B.C.zip \
     --out out/update --base-url https://botw.yalin.site/update/files/
   ```
   注意：`--map-dir` 里的 `assets/tiles` 会被自动排除，瓦片只走上面的 zip。
   想临时改文案也可以 `--nav-notes-file notes.txt`（优先级高于 CHANGELOG）。
4. 把 `out/update/` 整个目录传到站点的 `/update/` 下（`manifest.json` + `files/*`）。
   已存在的 blob 可以跳过，新版本只需要传新增的。
5. 用旧版本点一次「检查更新 → 立即更新」验证；确认无误再发公告。

**三层各自怎么更新**：

| 层 | 清单字段 | 走哪里 | 流量 |
|---|---|---|---|
| 程序本体 | `nav.files` | 自站 `/update/files/` | 只下变化的文件（几 MB） |
| 地图代码层（js/css/data/voice/icons/korok…） | `map.files` | 自站 `/update/files/` | 日常几十~几百 KB |
| 瓦片 | `tiles`（单个 zip） | GitHub Release / 网盘 | 版本变了才下（~100MB） |

**清单格式**（`manifest.json`，schema=1）：

```json
{"schema":1,"filesUrl":"https://…/update/files/",
 "nav":{"version":"vX.Y.Z","notes":["…"],"files":[{"p":"xnavi.exe","h":"<sha256>","s":123}]},
 "map":{"version":"vA.B.C","notes":["…"],"files":[…]},
 "tiles":{"version":"vA.B.C","url":"https://…/tiles-vA.B.C.zip","sha256":"…","size":123}}
```

**更新分两阶段（和常见软件一致）**：

1. **下载**：全部落到 `.update/pending/<kind>/`，一个正在用的文件都不动；落到 `plan.json`。
2. **应用**：退出后再换。点「立即重启」→ 复制自身为 `.update/upd.exe` 作助手 → 本进程退出
   → 助手等旧进程结束 → 备份 + 替换（失败回滚）→ 拉起新版界面 → 自己退出。
   用户如果直接关窗口不点重启，**下次启动时会自动交给助手应用**，所以「关掉再开就是新版」。
   连续 3 次应用失败则放弃并写日志，避免无限重启。

为什么不在运行中替换：`xnavi.exe` 自身被占用，改名绕过虽然可行，但杀软/占用一旦拦下就会
出现半更新状态。退出后替换没有这个问题。地图包更新不需要重启，刷新页面即可。

**客户端行为**：逐个文件比 sha256，只下不一致的；全部校验通过才动磁盘；动之前把
旧文件复制进 `.update/backup-<时间>/`，替换中途失败按备份回滚。程序自身正在运行，
替换 `xnavi.exe` 时先改名成 `xnavi.exe.old` 再落新文件，界面提示「重启生效」，
启动时清掉 `.old`。

**不会进清单的文件**（否则每次启动都"有更新"）：`status.json`、`map_config.json`、
`xnavi-core-out.log`、`known_*.json`、`chain_cache*.json`、`xnavi-diag-*.txt`、
`.update/`、`app/`（程序包与地图包分开算）。

## 界面深链

`#advanced/logs`、`#advanced/relocate`、`#advanced/conn`、`#advanced/updates`
可直接打开高级模式对应页（截图核对与排查用）。
