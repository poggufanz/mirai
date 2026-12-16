#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ${1:-} != --built ]]; then ./scripts/build.sh; fi
target="$HOME/.local/share/gnome-shell/extensions/mirai@local"
mkdir -p "$(dirname "$target")"
if [[ ! -e "$target" && ! -L "$target" ]]; then
  ln -s "$PWD/dist" "$target"
elif [[ ! -L "$target" || $(readlink "$target") != "$PWD/dist" ]]; then
  echo "Refusing to overwrite an unrelated installation at $target" >&2
  exit 1
fi
test -s "$target/schemas/gschemas.compiled"
test -s "$target/extension.js"
echo "Installed $target -> $PWD/dist"
