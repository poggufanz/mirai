#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
target="$HOME/.local/share/gnome-shell/extensions/mirai@local"
if [[ ! -L "$target" || $(readlink "$target") != "$PWD/dist" ]]; then
  echo "No installation from this checkout at $target" >&2
  exit 1
fi
if gnome-extensions list --enabled | grep -Fxq 'mirai@local'; then
  gnome-extensions disable mirai@local
fi
unlink "$target"
echo "Removed $target"
