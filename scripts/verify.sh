#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if (( $# > 1 )) || [[ -n ${1:-} && $1 != --static ]]; then
  echo "usage: $0 [--static]" >&2
  exit 2
fi
./scripts/build.sh  # Includes strict no-emit typecheck and schema compilation
./scripts/test.sh
python3 scripts/audit.py
./scripts/verify-zip.sh
if [[ ${1:-} == --static ]]; then
  echo 'Static checks and temporary ZIP install passed. Desktop runtime checks skipped.'
  exit 0
fi
./scripts/install.sh --built
./scripts/services.sh
target="$HOME/.local/share/gnome-shell/extensions/mirai@local"
[[ -L "$target" && "$target" -ef dist ]]
./scripts/nested.sh
echo 'Verified local install, isolated GNOME Shell runtime and screenshots.'
