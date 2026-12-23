#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if ! command -v go >/dev/null 2>&1; then
    echo "请先安装 Go 1.21 或更高版本。" >&2
    exit 1
fi
mkdir -p build
GOWORK=off go build -buildvcs=false -trimpath -o build/xnavi-mac .
echo "编译完成，双击 scripts/xnavi-mac.command 即可启动。"
