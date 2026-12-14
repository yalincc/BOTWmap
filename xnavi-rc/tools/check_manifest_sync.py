#!/usr/bin/env python3
"""check_manifest_sync.py — Git pre-push 门禁：核对 HEAD:app/ 与 app/update/manifest.json 100% 一致。

同时校验两段：
  1. map 段：HEAD:app/ 除 update/ 与 assets/tiles/ 外的全部已入库文件；
  2. tiles 段：HEAD:app/assets/tiles/ 全部已入库文件（63 个 .pack + tiles_idx.js + z1~z3 低倍 webp）。

用法：
  python xnavi-rc/tools/check_manifest_sync.py          # 校验 HEAD（pre-push 默认）
  python xnavi-rc/tools/check_manifest_sync.py <ref>    # 校验指定提交/分支

退出码：0 = 一致放行；1 = 发现不一致拦截推送。
"""

import hashlib
import io
import json
import subprocess
import sys

MAP_SKIP_FILES = {".DS_Store", "Thumbs.db", ".gitattributes"}
MAP_SKIP_DIRS = {"tiles", "update"}
MAP_SKIP_SUFFIX = (".tmp",)


def should_skip_map(rel_posix):
    parts = rel_posix.split("/")
    for d in parts[:-1]:
        if d in MAP_SKIP_DIRS or d.startswith("_bak"):
            return True
    fn = parts[-1]
    if fn in MAP_SKIP_FILES or ".bak" in fn or fn.endswith(MAP_SKIP_SUFFIX):
        return True
    return False


def git_read_blobs(repo_root, ref, paths):
    """用单个 `git cat-file --batch` 进程 + communicate 并发读写，防管道死锁，1000+ 文件 <0.5s。"""
    if not paths:
        return {}
    proc = subprocess.Popen(
        ["git", "-C", repo_root, "cat-file", "--batch"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    )
    query = "".join(f"{ref}:{p}\n" for p in paths).encode("utf-8")
    raw_out, _ = proc.communicate(query)

    out = {}
    stream = io.BytesIO(raw_out)
    for p in paths:
        header = stream.readline()
        if not header:
            break
        line = header.decode("utf-8", errors="replace").strip()
        if line.endswith(" missing"):
            out[p] = None
            continue
        parts = line.split()
        size = int(parts[2])
        data = stream.read(size)
        stream.read(1)  # trailing LF
        out[p] = data
    return out


def verify_section(repo_root, ref, label, head_rel_paths, man_entries):
    man_files = {e["p"]: (e["h"], e["s"]) for e in man_entries}
    head_set = set(head_rel_paths)
    man_set = set(man_files.keys())

    missing_in_man = sorted(head_set - man_set)
    extra_in_man = sorted(man_set - head_set)
    common = sorted(head_set & man_set)

    blobs = git_read_blobs(repo_root, ref, ["app/" + p for p in common])
    mismatched = []
    for rel in common:
        data = blobs.get("app/" + rel)
        exp_h, exp_s = man_files[rel]
        if data is None:
            mismatched.append((rel, exp_s, -1, "missing"))
            continue
        act_s = len(data)
        act_h = hashlib.sha256(data).hexdigest()
        if act_s != exp_s or act_h != exp_h:
            mismatched.append((rel, exp_s, act_s, f"{exp_h[:8]}->{act_h[:8]}"))
    return len(common), missing_in_man, extra_in_man, mismatched


def main():
    ref = sys.argv[1] if len(sys.argv) > 1 else "HEAD"
    repo_root = subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"], text=True, encoding="utf-8"
    ).strip()

    man_blobs = git_read_blobs(repo_root, ref, ["app/update/manifest.json"])
    man_raw = man_blobs.get("app/update/manifest.json")
    if not man_raw:
        print("[pre-push] 警告：未找到 app/update/manifest.json，跳过校验。")
        return 0

    man = json.loads(man_raw.decode("utf-8"))
    map_sec = man.get("map")
    if not map_sec or not map_sec.get("files"):
        print("[pre-push] 警告：manifest.json 缺少 map.files 段，拦截推送！", file=sys.stderr)
        return 1

    ls_out = subprocess.check_output(
        ["git", "-C", repo_root, "ls-tree", "-r", "--name-only", ref, "app"],
        text=True,
        encoding="utf-8",
    )
    map_paths = []
    tile_paths = []
    for line in ls_out.splitlines():
        line = line.strip()
        if not line.startswith("app/"):
            continue
        rel = line[4:]
        if rel.startswith("assets/tiles/"):
            fn = rel.split("/")[-1]
            if fn not in MAP_SKIP_FILES and not fn.endswith(MAP_SKIP_SUFFIX):
                tile_paths.append(rel)
            continue
        if should_skip_map(rel):
            continue
        map_paths.append(rel)

    failed = False
    n_map, miss_m, extra_m, mis_m = verify_section(repo_root, ref, "map", map_paths, map_sec["files"])
    if miss_m or extra_m or mis_m:
        failed = True
        print("=" * 64, file=sys.stderr)
        print("[pre-push 拦截] app/ 与 manifest.json [map] 段不一致！", file=sys.stderr)
        if miss_m:
            print(f"  - 清单漏收 ({len(miss_m)}): {', '.join(miss_m[:10])}", file=sys.stderr)
        if extra_m:
            print(f"  - 清单多出/已删 ({len(extra_m)}): {', '.join(extra_m[:10])}", file=sys.stderr)
        if mis_m:
            print(f"  - 大小/哈希不符 ({len(mis_m)}):", file=sys.stderr)
            for rel, es, asz, diff in mis_m[:15]:
                print(f"      {rel} (清单={es}B, HEAD={asz}B, {diff})", file=sys.stderr)

    tiles_sec = man.get("tiles")
    n_tiles = 0
    if tiles_sec and tiles_sec.get("files"):
        n_tiles, miss_t, extra_t, mis_t = verify_section(repo_root, ref, "tiles", tile_paths, tiles_sec["files"])
        if miss_t or extra_t or mis_t:
            failed = True
            print("=" * 64, file=sys.stderr)
            print("[pre-push 拦截] app/assets/tiles/ 与 manifest.json [tiles] 段不一致！", file=sys.stderr)
            if miss_t:
                print(f"  - 清单漏收 ({len(miss_t)}): {', '.join(miss_t[:10])}", file=sys.stderr)
            if extra_t:
                print(f"  - 清单多出/已删 ({len(extra_t)}): {', '.join(extra_t[:10])}", file=sys.stderr)
            if mis_t:
                print(f"  - 大小/哈希不符 ({len(mis_t)}):", file=sys.stderr)
                for rel, es, asz, diff in mis_t[:15]:
                    print(f"      {rel} (清单={es}B, HEAD={asz}B, {diff})", file=sys.stderr)
    elif tile_paths:
        failed = True
        print("=" * 64, file=sys.stderr)
        print("[pre-push 拦截] manifest.json 缺少 tiles.files 段（软件内安装离线地图需要）！", file=sys.stderr)

    if failed:
        print("请先重跑 gen_manifest.py 刷新 app/update/manifest.json 并 commit 后再 push。", file=sys.stderr)
        print("=" * 64, file=sys.stderr)
        return 1

    print(
        f"[pre-push OK] manifest.json map={map_sec.get('version')} ({n_map} files) + "
        f"tiles={tiles_sec.get('version') if tiles_sec else '-'} ({n_tiles} files) 与 {ref}:app/ 100% 一致"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
