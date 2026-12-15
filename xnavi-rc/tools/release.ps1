<#
.SYNOPSIS
    xnavi-rc 一键构建 → 白名单打包 → 生成更新清单 → 哈希自检脚本。

.DESCRIPTION
    从架构上消灭三类常见发版踩坑：
      1. 改了 exe 忘了重生成更新清单（manifest.json / files/<sha256> / build 指纹）
      2. cp * 全拷把 status.json / log / chain_cache / .update 混进发布包
      3. 手动核对哈希遗漏或 GUI 误用 go build 丢图标

.EXAMPLE
    # 仅构建纯导航包 + 生成本地清单（不动 app/update/）
    .\release.ps1 -Version v4.0.0-rc1

    # 构建纯导航包 + 离线地图整合包 + 同步到 app/update/
    .\release.ps1 -Version v4.0.0-rc1 -WithMap -SyncSite

    # 跳过重新编译，仅用当前构建产物重新打包与生成清单
    .\release.ps1 -Version v4.0.0-rc1 -SkipBuild
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [string]$MapVersion = "",
    [switch]$WithMap,
    [switch]$SyncSite,
    [switch]$SkipBuild,
    [string]$DocsFrom = ""
)

$ErrorActionPreference = "Stop"

$rcDir   = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$repoDir = (Resolve-Path (Join-Path $rcDir "..")).Path
$relDir  = Join-Path $repoDir "RELEASE"
$coreDir = Join-Path $rcDir "core"

Write-Host "=== [1/6] 校验版本号一致性 ($Version) ===" -ForegroundColor Cyan
$appGo  = Get-Content (Join-Path $rcDir "app.go") -Raw -Encoding UTF8
$verGo  = Get-Content (Join-Path $coreDir "version.go") -Raw -Encoding UTF8
if ($appGo -notmatch "const appVersion = `"$([regex]::Escape($Version))`"") {
    throw "xnavi-rc/app.go 中的 appVersion 与 -Version ($Version) 不一致，请先同步！"
}
if ($verGo -notmatch "const CoreVersion = `"$([regex]::Escape($Version))`"") {
    throw "xnavi-rc/core/version.go 中的 CoreVersion 与 -Version ($Version) 不一致，请先同步！"
}

if (-not $SkipBuild) {
    Write-Host "=== [2/6] 编译 xnavi-core.exe 与 xnavi.exe ===" -ForegroundColor Cyan
    Push-Location $coreDir
    try {
        & go test ./...
        if ($LASTEXITCODE -ne 0) { throw "core 单测失败" }
        & go build -trimpath -ldflags "-s -w" -o (Join-Path $coreDir "xnavi-core.exe") .
        if ($LASTEXITCODE -ne 0) { throw "core 编译失败" }
    } finally { Pop-Location }

    Push-Location $rcDir
    try {
        & go test ./...
        if ($LASTEXITCODE -ne 0) { throw "gui 单测失败" }
        & wails build -skipbindings
        if ($LASTEXITCODE -ne 0) { throw "wails build 失败（禁止用 go build 替代）" }
        $iconCheck = Join-Path $repoDir "tools\check-exe-icon.py"
        $icoFile   = Join-Path $rcDir "build\windows\icon.ico"
        if ((Test-Path $iconCheck) -and (Test-Path $icoFile)) {
            & python $iconCheck (Join-Path $rcDir "build\bin\xnavi.exe") $icoFile
            if ($LASTEXITCODE -ne 0) { throw "xnavi.exe 图标校验失败！" }
        }
    } finally { Pop-Location }
} else {
    Write-Host "=== [2/6] 跳过编译（-SkipBuild） ===" -ForegroundColor Yellow
}

$coreExe = Join-Path $coreDir "xnavi-core.exe"
$guiExe  = Join-Path $rcDir "build\bin\xnavi.exe"
if (-not (Test-Path $coreExe)) { throw "找不到 $coreExe" }
if (-not (Test-Path $guiExe))  { throw "找不到 $guiExe" }

Write-Host "=== [3/6] 白名单组装干净发布目录（禁止 cp *） ===" -ForegroundColor Cyan
$stageDir = Join-Path $relDir "xnavi-$Version-stage"
if (Test-Path $stageDir) { Remove-Item -Recurse -Force $stageDir }
New-Item -ItemType Directory -Path (Join-Path $stageDir "data") -Force | Out-Null

Copy-Item $guiExe  (Join-Path $stageDir "xnavi.exe")
Copy-Item $coreExe (Join-Path $stageDir "xnavi-core.exe")
Copy-Item (Join-Path $coreDir "data\progress_points.json") (Join-Path $stageDir "data\progress_points.json")
Copy-Item (Join-Path $coreDir "data\save_stats.json")      (Join-Path $stageDir "data\save_stats.json")
Get-ChildItem -Path $coreDir -Filter "xnavi-mirror*.apk" -File -ErrorAction SilentlyContinue | ForEach-Object {
    Copy-Item $_.FullName (Join-Path $stageDir $_.Name)
}

# 文档模板目录：优先 -DocsFrom，否则从同版本或最近已有发布目录取白名单 3 文件
if (-not $DocsFrom) {
    $cand = Join-Path $relDir "xnavi-$Version"
    if (Test-Path $cand) { $DocsFrom = $cand }
}
$docWhitelist = @("README.txt", "START-CORE.bat", "TROUBLESHOOTING.md", "FAQ.txt")
foreach ($doc in $docWhitelist) {
    $repoDoc = Join-Path $rcDir "docs\$doc"
    $src = if (Test-Path $repoDoc) { $repoDoc } elseif ($DocsFrom) { Join-Path $DocsFrom $doc } else { "" }
    if ($src -and (Test-Path $src)) {
        Copy-Item $src (Join-Path $stageDir $doc)
    } else {
        Write-Warning "未找到文档模板 $doc（可用 -DocsFrom 指定来源目录）"
    }
}

Write-Host "=== [4/6] 打包 ZIP ===" -ForegroundColor Cyan
$navZip = Join-Path $relDir "xnavi-$Version.zip"
$pkgZip = Join-Path $relDir "xnavi-$Version-BOTWmap-package.zip"

$packScript = @"
import os, sys, zipfile

stage, nav_zip, pkg_zip, app_dir, with_map = sys.argv[1:6]
with_map = (with_map == "1")
STORED = (".webp", ".png", ".jpg", ".jpeg", ".zip")

def add_dir(z, root, prefix=""):
    count = 0
    for dp, dns, fns in os.walk(root):
        dns.sort()
        for fn in sorted(fns):
            full = os.path.join(dp, fn)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            arc = (prefix + "/" + rel) if prefix else rel
            ext = os.path.splitext(fn)[1].lower()
            ct = zipfile.ZIP_STORED if ext in STORED else zipfile.ZIP_DEFLATED
            z.write(full, arc, compress_type=ct)
            count += 1
    return count

with zipfile.ZipFile(nav_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    n = add_dir(z, stage)
print(f"nav zip -> {nav_zip} ({n} files, {os.path.getsize(nav_zip)/1048576:.2f} MB)")

if with_map:
    n2 = 0
    with zipfile.ZipFile(pkg_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        n2 += add_dir(z, stage)
        for dp, dns, fns in os.walk(app_dir):
            rel_dir = os.path.relpath(dp, app_dir).replace(os.sep, "/")
            # 跳过站点更新目录 app/update/
            if rel_dir == ".":
                dns[:] = sorted(d for d in dns if d not in ("update", ".git"))
            else:
                dns.sort()
            in_tiles = rel_dir.endswith("tiles") or "/tiles/" in ("/" + rel_dir + "/")
            for fn in sorted(fns):
                low = fn.lower()
                if fn in (".DS_Store", "Thumbs.db", ".gitattributes"):
                    continue
                if in_tiles and (low.endswith(".pack") or fn == "tiles_idx.js"):
                    continue
                full = os.path.join(dp, fn)
                rel = os.path.relpath(full, app_dir).replace(os.sep, "/")
                ext = os.path.splitext(fn)[1].lower()
                ct = zipfile.ZIP_STORED if ext in STORED else zipfile.ZIP_DEFLATED
                z.write(full, "app/" + rel, compress_type=ct)
                n2 += 1
    print(f"pkg zip -> {pkg_zip} ({n2} files, {os.path.getsize(pkg_zip)/1048576:.2f} MB)")
"@

$withMapFlag = if ($WithMap) { "1" } else { "0" }
$packScript | & python - $stageDir $navZip $pkgZip (Join-Path $repoDir "app") $withMapFlag
if ($LASTEXITCODE -ne 0) { throw "打包 ZIP 失败" }

Write-Host "=== [5/6] 生成更新清单（自动提取 CHANGELOG 摘要 + build 指纹） ===" -ForegroundColor Cyan
$updOut = Join-Path $relDir "update"
$genArgs = @(
    (Join-Path $PSScriptRoot "gen_manifest.py"),
    "--nav-dir", $stageDir,
    "--nav-version", $Version,
    "--nav-notes-from-changelog", (Join-Path $repoDir "CHANGELOG.md"),
    "--nav-program", "xnavi",
    "--tiles-dir", (Join-Path $repoDir "app"),
    "--tiles-version", "v1",
    "--out", $updOut
)
if ($MapVersion) {
    $genArgs += @(
        "--map-dir", (Join-Path $repoDir "app"),
        "--map-version", $MapVersion,
        "--map-notes-from-changelog", (Join-Path $repoDir "CHANGELOG.md"),
        "--map-program", "BOTWmap",
        "--map-url-mode", "path"
    )
}
& python @genArgs
if ($LASTEXITCODE -ne 0) { throw "生成清单失败" }

if ($SyncSite) {
    Write-Host "=== 同步清单与 blob 到 app/update/（保留未更新段 + 清理孤儿 blob） ===" -ForegroundColor Cyan
    $siteUpd   = Join-Path $repoDir "app\update"
    $siteFiles = Join-Path $siteUpd "files"
    New-Item -ItemType Directory -Path $siteFiles -Force | Out-Null
    $syncScript = @"
import json, os, shutil, sys

upd_out, site_upd = sys.argv[1:3]
src_man = os.path.join(upd_out, "manifest.json")
dst_man = os.path.join(site_upd, "manifest.json")
src_files = os.path.join(upd_out, "files")
dst_files = os.path.join(site_upd, "files")

new_man = json.load(open(src_man, encoding="utf-8"))
if os.path.isfile(dst_man):
    old_man = json.load(open(dst_man, encoding="utf-8"))
    for sec in ("map", "tiles"):
        if sec not in new_man and sec in old_man:
            new_man[sec] = old_man[sec]
            print(f"[preserve] kept existing '{sec}' section from site manifest")

with open(dst_man, "w", encoding="utf-8", newline="\n") as f:
    json.dump(new_man, f, ensure_ascii=False, indent=2)
    f.write("\n")

if os.path.isdir(src_files):
    for fn in os.listdir(src_files):
        sp = os.path.join(src_files, fn)
        if os.path.isfile(sp):
            shutil.copy2(sp, os.path.join(dst_files, fn))

keep = {e["h"] for sec in ("nav", "map") if sec in new_man for e in new_man[sec].get("files", []) if "h" in e}
keep.add(".gitattributes")
removed = 0
removed_bytes = 0
for fn in os.listdir(dst_files):
    fp = os.path.join(dst_files, fn)
    if os.path.isfile(fp) and fn not in keep:
        removed_bytes += os.path.getsize(fp)
        os.remove(fp)
        removed += 1
if removed:
    print(f"[cleanup] removed {removed} orphan blob(s) ({removed_bytes/1048576:.2f} MB)")
"@
    $syncScript | & python - $updOut $siteUpd
    if ($LASTEXITCODE -ne 0) { throw "同步站点清单失败" }
}

Write-Host "=== [6/6] 自动自检（ZIP 完整性 + 禁止运行期垃圾 + 清单/blob/exe 哈希一致） ===" -ForegroundColor Cyan
$verifyScript = @"
import hashlib, json, os, sys, zipfile

upd_dir, stage_dir, nav_zip, pkg_zip, with_map = sys.argv[1:6]
with_map = (with_map == "1")
FORBIDDEN = ("status.json", "chain_cache", "known_", "overlay_config.json", "ui_prefs.json", ".shared_l1_hash", ".log", ".update/", "app/update/")
FORBIDDEN_PREFIX = ("profiles/",)

def check_zip(zp):
    with zipfile.ZipFile(zp, "r") as z:
        bad = z.testzip()
        if bad is not None:
            raise SystemExit(f"ZIP 损坏: {zp} -> {bad}")
        for name in z.namelist():
            low = name.lower()
            for pat in FORBIDDEN:
                if pat in low:
                    raise SystemExit(f"ZIP 混入禁止文件: {zp} -> {name}")
            for pre in FORBIDDEN_PREFIX:
                if low.startswith(pre):
                    raise SystemExit(f"ZIP 混入禁止目录: {zp} -> {name}")
    print(f"ZIP OK: {os.path.basename(zp)}")

check_zip(nav_zip)
if with_map:
    check_zip(pkg_zip)

man = json.load(open(os.path.join(upd_dir, "manifest.json"), encoding="utf-8"))
for e in man["nav"]["files"]:
    bp = os.path.join(upd_dir, "files", e["h"])
    sp = os.path.join(stage_dir, *e["p"].split("/"))
    for tag, p in (("blob", bp), ("stage", sp)):
        if not os.path.isfile(p):
            raise SystemExit(f"缺失 {tag}: {p}")
        h = hashlib.sha256(open(p, "rb").read()).hexdigest()
        s = os.path.getsize(p)
        if h != e["h"] or s != e["s"]:
            raise SystemExit(f"哈希/大小不一致 ({tag}): {e['p']} got={h[:8]}/{s} want={e['h'][:8]}/{e['s']}")
print(f"MANIFEST OK: nav={man['nav']['version']} build={man['nav'].get('build')} files={man['nav']['count']} notes={len(man['nav'].get('notes', []))}")
"@

$verifyScript | & python - $updOut $stageDir $navZip $pkgZip $withMapFlag
if ($LASTEXITCODE -ne 0) { throw "发布产物自检未通过！" }

# 若本地存在调试测试目录（RELEASE/xnavi-Debug 或 RELEASE/xnavi-v4.0.0-Debug），顺手同步最新 exe 便于真机测试
foreach ($dbgName in @("xnavi-Debug", "xnavi-v4.0.0-Debug")) {
    $debugDir = Join-Path $relDir $dbgName
    if (Test-Path $debugDir) {
        Copy-Item $guiExe  (Join-Path $debugDir "xnavi.exe") -Force
        Copy-Item $coreExe (Join-Path $debugDir "xnavi-core.exe") -Force
        Write-Host "已同步最新 exe 到 $debugDir" -ForegroundColor DarkCyan
    }
}

Write-Host "`n全部完成！产物位于 $relDir，清单位于 $updOut" -ForegroundColor Green
