#!/bin/zsh
set -eu
cd -- "${0:A:h:h}"
export PATH="/opt/homebrew/bin:/usr/local/go/bin:$PATH"
if [[ ! -x ./build/xnavi-mac ]]; then
    ./scripts/build.sh
fi
exec ./build/xnavi-mac -map-dir ../app -overlay "$@"
