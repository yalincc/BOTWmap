#!/usr/bin/env python3
"""gen_manifest.py — 生成更新清单（manifest.json）并收集文件。

给 xnavi 的增量更新用：把「程序本体」和「离线地图」各扫一遍，按内容哈希命名
文件并输出清单。客户端只下载本地缺的/哈希不一致的文件，所以**没变的文件不用
重新上传**——内容寻址（files/<sha256>）天然去重。

用法：
  python gen_manifest.py \
      --nav-dir  ../../RELEASE/xnavi-v4.0.1 --nav-version v4.0.1 \
      --map-dir  ../../RELEASE/botwmap-v1.8.1 --map-version v1.8.1 \
      --out      ./out/update \
      --base-url https://botw.yalin.site/update/files/

产物（上传 --out 整个目录即可）：
  out/update/manifest.json
  out/update/files/<sha256>         内容寻址的二进制/CSS/JS…

只生成，不发布；发布仍按铁律「版本号发布那刻才定」。
"""

import argparse
import hashlib
import io
import json
import os
import shutil
import sys
import time

# 运行期产物：绝不能进清单，否则每次启动都"有更新"
NAV_SKIP_FILES = {
    "status.json", "map_config.json", "xnavi-core-out.log",
    "xnavi.exe.new", "xnavi.exe.old", "update-source.txt",
    "map_dir.txt", "overlay_config.json", "ui_prefs.json",
    ".shared_l1_hash",
}
NAV_SKIP_DIRS = {"app", ".update", "diagnostics", "backup", "profiles"}
NAV_SKIP_PREFIX = ("known_", "chain_cache", "xnavi-diag-")
NAV_SKIP_SUFFIX = (".log", ".err", ".tmp")

MAP_SKIP_FILES = {".DS_Store", "Thumbs.db", ".gitattributes"}
MAP_SKIP_SUFFIX = (".tmp",)
# 瓦片单独走 tiles 段（63 个 .pack + tiles_idx.js + z1~z3 低倍 webp），update/ 是站点更新目录，均不进 map 段
MAP_SKIP_DIRS = {"tiles", "update"}


def is_pack_tile_file(fn):
    """线上 .pack 瓦片形态白名单：tiles_idx.js + 6 个 *.pack + z1~z3 低倍 *.webp（共 63 个文件）。"""
    low = fn.lower()
    if low.endswith(".pack") or fn == "tiles_idx.js":
        return True
    return low.endswith(".webp") and len(low) >= 2 and low[0] in ("1", "2", "3") and low[1] == "_"


def collect_pack_tiles(app_root):
    """从 app_root/assets/tiles 枚举线上 .pack 瓦片形态（相对 app_root 路径：assets/tiles/...）。"""
    tiles_dir = os.path.join(os.path.abspath(app_root), "assets", "tiles")
    if not os.path.isdir(tiles_dir):
        raise SystemExit(f"找不到瓦片目录：{tiles_dir}")
    out = []
    for fn in sorted(os.listdir(tiles_dir)):
        if not is_pack_tile_file(fn):
            continue
        full = os.path.join(tiles_dir, fn)
        if not os.path.isfile(full):
            continue
        out.append((f"assets/tiles/{fn}", full, os.path.getsize(full)))
    pack_count = sum(1 for rel, _, _ in out if rel.endswith(".pack"))
    has_idx = any(rel == "assets/tiles/tiles_idx.js" for rel, _, _ in out)
    if pack_count < 6 or not has_idx:
        raise SystemExit(f"瓦片目录不完整（pack={pack_count}, idx={has_idx}）：{tiles_dir}")
    out.sort(key=lambda x: x[0])
    return out


def build_tiles_pack_section(app_root, version, files_url):
    entries = []
    for rel, full, size in collect_pack_tiles(app_root):
        entries.append({"p": rel, "h": sha256_of(full), "s": size})
    total = sum(e["s"] for e in entries)
    digest = hashlib.sha256("".join(sorted(e["h"] for e in entries)).encode()).hexdigest()[:8]
    base = files_url if files_url.endswith("/") else files_url + "/"
    return {
        "version": version,
        "build": digest,
        "filesUrl": base,
        "urlMode": "path",
        "files": entries,
        "count": len(entries),
        "bytes": total,
    }


def notes_from_changelog(path, program, version):
    """从 CHANGELOG 抽某个版本的「摘要」块——它就是更新公告的正文，
    发布时不用再手写一份（避免两处维护、两边对不上）。"""
    if not path or not program or not version:
        return []
    ver = version.strip()
    ver_bare = ver[1:] if ver.lower().startswith("v") else ver
    lines = io.open(path, encoding="utf-8").read().splitlines()
    start = None
    for i, ln in enumerate(lines):
        if not ln.startswith("## ["):
            continue
        if program in ln and (("v" + ver_bare) in ln or ver_bare in ln):
            start = i
            break
    if start is None:
        return []
    out = []
    for ln in lines[start + 1:]:
        if ln.startswith("## "):
            break
        t = ln.strip()
        if t.startswith(">"):
            body = t.lstrip(">").strip()
            if body.startswith("- "):
                out.append(body[2:].strip())
            continue
        if out:
            break  # 摘要块结束（空行后紧跟正文）
    return out


def lint_notes(notes, label, quiet=False):
    """门禁提示：防止面向玩家的更新公告写得又长又塞满代码术语（规范见 docs/spec/RELEASE-NOTES.md）。"""
    if quiet or not notes:
        return
    if len(notes) > 5:
        print(f"提示[{label}]：摘要共 {len(notes)} 条，建议精简到 ≤5 条", file=sys.stderr)
    for i, line in enumerate(notes, 1):
        if len(line) > 30:
            print(f"提示[{label}]：第 {i} 条共 {len(line)} 字（建议 ≤25 字）：{line}", file=sys.stderr)
        if "`" in line:
            print(f"提示[{label}]：第 {i} 条包含代码反引号，面向玩家请改成人话：{line}", file=sys.stderr)


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def skip_nav(name, is_dir):
    if is_dir:
        return name in NAV_SKIP_DIRS
    if name in NAV_SKIP_FILES:
        return True
    if name.startswith(NAV_SKIP_PREFIX):
        return True
    return name.endswith(NAV_SKIP_SUFFIX)


def skip_map(name, is_dir):
    if is_dir:
        return name in MAP_SKIP_DIRS
    if name in MAP_SKIP_FILES:
        return True
    return name.endswith(MAP_SKIP_SUFFIX)


def collect(root, skip):
    """返回 [(相对路径 posix, 绝对路径, 大小)]，按路径排序保证清单稳定。"""
    out = []
    root = os.path.abspath(root)
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not skip(d, True))
        for fn in sorted(filenames):
            if skip(fn, False):
                continue
            full = os.path.join(dirpath, fn)
            if not os.path.isfile(full):
                continue
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            out.append((rel, full, os.path.getsize(full)))
    out.sort(key=lambda x: x[0])
    return out


def build_section(root, version, skip, files_dir, notes, copy_blobs=True):
    entries, copied = [], 0
    for rel, full, size in collect(root, skip):
        h = sha256_of(full)
        if copy_blobs:
            dst = os.path.join(files_dir, h)
            if not os.path.exists(dst):
                shutil.copy2(full, dst)
                copied += 1
        entries.append({"p": rel, "h": h, "s": size})
    total = sum(e["s"] for e in entries)
    # build = 内容指纹：所有文件哈希排序后拼起来再 sha256，取前 8 位。
    # 版本号给人看（发布那刻才定），build 给机器比对——同版本内容变了也能识别，
    # 界面显示 v4.0.0-rc1 (build a1b2c3d4 → e5f6a7b8)，不再是 rc1 → rc1。
    digest = hashlib.sha256("".join(sorted(e["h"] for e in entries)).encode()).hexdigest()[:8]
    return {
        "version": version,
        "build": digest,
        "notes": notes,
        "files": entries,
        "count": len(entries),
        "bytes": total,
    }, copied


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--nav-dir")
    ap.add_argument("--nav-version")
    ap.add_argument("--nav-notes-file")
    ap.add_argument("--nav-notes-from-changelog", help="从 CHANGELOG 抽该版本摘要当公告")
    ap.add_argument("--nav-program", default="xnavi", help="CHANGELOG 里的程序名")
    ap.add_argument("--map-dir")
    ap.add_argument("--map-version")
    ap.add_argument("--map-notes-file")
    ap.add_argument("--map-notes-from-changelog")
    ap.add_argument("--map-program", default="BOTWmap")
    ap.add_argument("--tiles-dir", help="app 目录（自动扫描 assets/tiles/ 下的 .pack + tiles_idx.js + z1~z3 低倍 webp）")
    ap.add_argument("--tiles-zip", help="瓦片整包 zip（兼容旧模式）")
    ap.add_argument("--tiles-version", default="v1")
    ap.add_argument("--tiles-url", help="zip 的下载地址（仅 --tiles-zip 模式）")
    ap.add_argument("--out", required=True)
    ap.add_argument("--base-url", default="https://botw.yalin.site/update/files/", help="导航 blob 基址（内容寻址）")
    ap.add_argument("--map-files-url", default="https://botw.yalin.site/", help="地图文件基址（在线地图站点根，app/ 已部署于此）")
    ap.add_argument("--map-url-mode", default="path", choices=["path", "hash"], help="path=用相对路径直接取站点文件；hash=内容寻址到 files/<sha>")
    ap.add_argument("--quiet", action="store_true")
    a = ap.parse_args()

    if not a.nav_dir and not a.map_dir and not a.tiles_dir and not a.tiles_zip:
        print("至少要给 --nav-dir / --map-dir / --tiles-dir / --tiles-zip 之一", file=sys.stderr)
        return 2

    out = os.path.abspath(a.out)
    files_dir = os.path.join(out, "files")
    os.makedirs(files_dir, exist_ok=True)
    dst = os.path.join(out, "manifest.json")

    def read_notes(p):
        if not p:
            return []
        with io.open(p, encoding="utf-8") as f:
            return [ln.strip() for ln in f if ln.strip()]

    old_man = {}
    if os.path.isfile(dst):
        try:
            with io.open(dst, encoding="utf-8") as f:
                old_man = json.load(f)
        except Exception:
            old_man = {}

    man = {
        "schema": 1,
        "generated": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "filesUrl": a.base_url if a.base_url.endswith("/") else a.base_url + "/",
    }
    for sec in ("nav", "map", "tiles"):
        if sec in old_man:
            man[sec] = old_man[sec]

    nav_notes = read_notes(a.nav_notes_file)
    if not nav_notes and a.nav_notes_from_changelog:
        nav_notes = notes_from_changelog(a.nav_notes_from_changelog, a.nav_program, a.nav_version)
        if not a.quiet and not nav_notes:
            print(f"警告：CHANGELOG 里没找到 {a.nav_program} {a.nav_version} 的摘要块", file=sys.stderr)
    lint_notes(nav_notes, f"{a.nav_program} {a.nav_version}", a.quiet)
    map_notes = read_notes(a.map_notes_file)
    if not map_notes and a.map_notes_from_changelog:
        map_notes = notes_from_changelog(a.map_notes_from_changelog, a.map_program, a.map_version)
    lint_notes(map_notes, f"{a.map_program} {a.map_version}", a.quiet)

    if a.nav_dir:
        man["nav"], n = build_section(a.nav_dir, a.nav_version or "unknown",
                                      skip_nav, files_dir, nav_notes)
        if not a.quiet:
            print(f"nav  {man['nav']['version']}: {man['nav']['count']} 个文件 / "
                  f"{man['nav']['bytes']/1048576:.2f} MB，新增 {n} 个 blob")
    if a.map_dir:
        # 地图走在线站点原始路径（urlMode=path）时不往 /update/files/ 复制 blob，避免污染仓库与站点
        man["map"], n = build_section(a.map_dir, a.map_version or "unknown",
                                      skip_map, files_dir, map_notes,
                                      copy_blobs=(a.map_url_mode == "hash"))
        man["map"]["filesUrl"] = a.map_files_url if a.map_files_url.endswith("/") else a.map_files_url + "/"
        man["map"]["urlMode"] = a.map_url_mode
        if not a.quiet:
            print(f"map  {man['map']['version']}: {man['map']['count']} 个文件 / "
                  f"{man['map']['bytes']/1048576:.2f} MB，新增 {n} 个 blob")

    if a.tiles_dir:
        man["tiles"] = build_tiles_pack_section(a.tiles_dir, a.tiles_version or "v1", a.map_files_url)
        if not a.quiet:
            print(f"tiles {man['tiles']['version']}: {man['tiles']['count']} 个文件 / "
                  f"{man['tiles']['bytes']/1048576:.2f} MB (pack 模式)")
    elif a.tiles_zip:
        if not a.tiles_url:
            print("警告：没给 --tiles-url，客户端不知道去哪下瓦片", file=sys.stderr)
        zp = os.path.abspath(a.tiles_zip)
        man["tiles"] = {
            "version": a.tiles_version or "unknown",
            "url": a.tiles_url or "",
            "sha256": sha256_of(zp),
            "size": os.path.getsize(zp),
        }
        if not a.quiet:
            print(f"tiles {man['tiles']['version']}: "
                  f"{man['tiles']['size']/1048576:.1f} MB，sha {man['tiles']['sha256'][:12]}…")

    with io.open(dst, "w", encoding="utf-8", newline="\n") as f:
        json.dump(man, f, ensure_ascii=False, indent=2)
        f.write("\n")
    if not a.quiet:
        print("manifest ->", dst)
    return 0


if __name__ == "__main__":
    sys.exit(main())
