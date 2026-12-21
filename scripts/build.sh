#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node_modules/.bin/tsc --noEmit
tmp=$(mktemp -d ./.build-XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
node_modules/.bin/esbuild src/extension.ts src/prefs.ts src/calendar.ts src/ui/tray.ts \
  --format=esm --platform=neutral --target=es2022 --bundle --external:'gi://*' --external:'resource://*' \
  --outdir="$tmp" --entry-names='[name]' --log-level=warning
cp metadata.json stylesheet.css assets/paper-sky.svg assets/art-*.png src/ocr.py src/spectrum.py src/mirror.py "$tmp"
{
  echo 'Adhan JS 4.4.6 · https://github.com/batoulapps/adhan-js'
  cat node_modules/adhan/LICENSE
  echo
  echo 'ical.js 2.2.1 · https://github.com/kewisch/ical.js'
  echo 'Source is available from https://registry.npmjs.org/ical.js/-/ical.js-2.2.1.tgz'
  cat node_modules/ical.js/LICENSE
} >"$tmp/THIRD_PARTY_NOTICES"
mkdir "$tmp/schemas"
cp schemas/*.xml "$tmp/schemas/"
glib-compile-schemas --strict "$tmp/schemas"
for file in "$tmp"/*.js; do node --check "$file"; done
gnome-extensions pack --force --extra-source=tray.js --extra-source=calendar.js --extra-source=ocr.py --extra-source=spectrum.py --extra-source=mirror.py --extra-source=THIRD_PARTY_NOTICES --extra-source=paper-sky.svg --extra-source=art-planet.png --extra-source=art-sky.png --extra-source=art-space.png --extra-source=art-aurora.png --extra-source=art-sunset.png --extra-source=art-sakura.png --out-dir="$tmp" "$tmp"
mv "$tmp/mirai@local.shell-extension.zip" .
rm -rf dist
mv "$tmp" dist
echo 'Built dist and mirai@local.shell-extension.zip'
