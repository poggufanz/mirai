#!/usr/bin/env bash
# Install as a GNOME archive in an empty profile without changing the existing extension.
set -euo pipefail
cd "$(dirname "$0")/.."
uuid=mirai@local
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
export HOME=$root XDG_DATA_HOME="$root/data" XDG_RUNTIME_DIR="$root/runtime"
export XDG_CACHE_HOME="$root/cache" XDG_CONFIG_HOME="$root/config"
export GIO_USE_VFS=local GSETTINGS_BACKEND=memory
unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS
mkdir -p "$XDG_DATA_HOME" "$XDG_RUNTIME_DIR" "$XDG_CACHE_HOME" "$XDG_CONFIG_HOME"
chmod 700 "$XDG_RUNTIME_DIR"
dbus-run-session -- gnome-extensions install --force "$PWD/$uuid.shell-extension.zip"
installed="$XDG_DATA_HOME/gnome-shell/extensions/$uuid"
for path in extension.js tray.js prefs.js calendar.js ocr.py stylesheet.css metadata.json paper-sky.svg THIRD_PARTY_NOTICES; do
  cmp "$installed/$path" "dist/$path"
done
test -s "$installed/schemas/gschemas.compiled"
test "$(gsettings --schemadir "$installed/schemas" get org.gnome.shell.extensions.mirai debug-state)" = "'live'"
echo 'Standalone zip installation and compiled settings passed.'

# A different ID with its own preferences. Exercise the importer in this
# throwaway profile, including old types, out-of-range values and retries.
export GSETTINGS_BACKEND=keyfile
schema=org.gnome.shell.extensions.mirai
prior="$XDG_DATA_HOME/gnome-shell/extensions/mirai-preview@local"
mkdir -p "$prior/schemas"
printf '{"uuid":"mirai-preview@local","settings-schema":"%s.preview"}\n' "$schema" >"$prior/metadata.json"
sed -e 's/org\.gnome\.shell\.extensions\.mirai"/org.gnome.shell.extensions.mirai.preview"/' \
    -e 's|/extensions/mirai/|/extensions/mirai-preview/|' \
    -e 's/max="420"/max="800"/' \
    -e 's/name="water-goal" type="i"/name="water-goal" type="u"/' \
    "$installed/schemas/$schema.gschema.xml" >"$prior/schemas/$schema.preview.gschema.xml"
glib-compile-schemas --strict "$prior/schemas"
previous_settings() { gsettings --schemadir "$prior/schemas" "$1" "$schema.preview" "${@:2}"; }
current_settings() { gsettings --schemadir "$installed/schemas" "$1" "$schema" "${@:2}"; }
previous_settings set note 'Pack the charger'
previous_settings set tasks '[{"id":"task","title":"Review"}]'
previous_settings set daily-log '{"2026-12-16":{"water":750}}'
previous_settings set enable-media false
previous_settings set notch-width 650
previous_settings set notch-scale 1.15
previous_settings set water-goal 3500
previous_settings set debug-state shelf
previous_settings set hover-delay 420
current_settings set hover-delay 240
before=$(previous_settings list-recursively)
gjs -m scripts/migrate.js mirai-preview@local
for key in note tasks daily-log enable-media notch-scale; do
  [[ $(previous_settings get "$key") == "$(current_settings get "$key")" ]]
done
[[ $(current_settings get hover-delay) == 240 && $(current_settings get debug-state) == "'live'" ]]
[[ $(current_settings get notch-width) == 112 && $(current_settings get water-goal) == 2000 ]]
current_settings set note 'Keep this change'
gjs -m scripts/migrate.js mirai-preview@local
[[ $(current_settings get note) == "'Keep this change'" && $before == "$(previous_settings list-recursively)" ]]
if gjs -m scripts/migrate.js "$uuid" 2>/dev/null; then exit 1; fi
echo 'Settings import, source preservation, type and range checks and repeated import passed.'
