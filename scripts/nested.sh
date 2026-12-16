#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
uuid=mirai@local
probe=mirai-audit@local
version=$(gnome-shell --version | awk '{print $3}')
major=${version%%.*}

if [[ ${1:-} != --session ]]; then
  unset MIRAI_TEST_X11 MIRAI_TEST_HIDPI
  if [[ ${1:-} == --x11 ]]; then
    [[ $major == 46 ]] || { echo 'Xorg tests target GNOME 46' >&2; exit 2; }
    export MIRAI_TEST_X11=1
  elif [[ ${1:-} == --hidpi ]]; then
    export MIRAI_TEST_HIDPI=1
  elif (( $# )); then
    echo "usage: $0 [--x11|--hidpi]" >&2
    exit 2
  fi
  root=$(mktemp -d)
  cleanup() {
    for ((i=0;i<40;i++)); do
      if ! mountpoint -q "$root/runtime/doc"; then rm -rf --one-file-system "$root"; return; fi
      sleep .1
    done
    echo "Temporary session still mounted at $root" >&2
    return 1
  }
  trap cleanup EXIT
  export MIRAI_TEST_OUTPUT="$PWD/.verification/session${MIRAI_TEST_HIDPI:+-hidpi}"
  rm -rf "$MIRAI_TEST_OUTPUT"
  mkdir -p "$MIRAI_TEST_OUTPUT"
  export HOME="$root" XDG_RUNTIME_DIR="$root/runtime" XDG_DATA_HOME="$root/.local/share" XDG_CONFIG_HOME="$root/config" XDG_CACHE_HOME="$root/cache"
  export GSETTINGS_BACKEND=keyfile LC_ALL=C.UTF-8 GTK_A11Y=none
  unset DISPLAY WAYLAND_DISPLAY SESSION_MANAGER DBUS_SESSION_BUS_ADDRESS
  mkdir -p "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
  chmod 700 "$XDG_RUNTIME_DIR"
  base="$XDG_DATA_HOME/gnome-shell/extensions"
  mkdir -p "$base/$probe"
  # Include a favourite as on a regular desktop. A bare dash in GNOME 50
  # otherwise attempts to measure an uninitialized window-only icon.
  mkdir -p "$XDG_DATA_HOME/applications"
  printf '[Desktop Entry]\nType=Application\nName=Mirai test\nExec=true\nIcon=folder\n' >"$XDG_DATA_HOME/applications/mirai-test.desktop"
  ./scripts/install.sh --built
  cp scripts/probe.js "$base/$probe/extension.js"
  printf '{"uuid":"%s","name":"Mirai audit","description":"Isolated verification","shell-version":["%s"]}\n' "$probe" "$major" > "$base/$probe/metadata.json"
  bus="$MIRAI_TEST_OUTPUT-bus.log"
  runner=()
  if [[ ${MIRAI_TEST_X11:-} == 1 ]]; then
    runner=(xvfb-run -a -s '-screen 0 1440x900x24 -nolisten tcp')
    export GDK_BACKEND=x11 XDG_SESSION_TYPE=x11
  fi
  # xvfb-run merges stderr into stdout. Audit both streams on every backend.
  timeout --kill-after=5 200 "${runner[@]}" dbus-run-session -- "$0" --session >"$bus" 2>&1 || {
    tail -60 "$bus" >&2
    exit 1
  }
  grep -E '^Installed |^Debug state |^GTK |^Removed |^Volume: |MIRAI ' "$bus" || true
  if grep -Ei 'JS (ERROR|WARNING)|(Gjs|Clutter|Gtk)-(WARNING|CRITICAL|ERROR)' "$bus"; then
    exit 1
  fi
  if [[ -f $MIRAI_TEST_OUTPUT/timings.json ]]; then cat "$MIRAI_TEST_OUTPUT/timings.json"; echo; fi
  python3 scripts/screenshots.py
  exit
fi
out=$MIRAI_TEST_OUTPUT
log="$out/shell.log"
gsettings set org.gnome.shell enabled-extensions "['$probe']"
gsettings set org.gnome.shell favorite-apps "['mirai-test.desktop']"
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell welcome-dialog-last-shown-version "'$version'"
if [[ ${MIRAI_TEST_X11:-} == 1 ]]; then
  args=(--x11)
else
  resolution=1440x900@60
  if [[ ${MIRAI_TEST_HIDPI:-} == 1 ]]; then
    resolution=2880x1800@60
    gsettings set org.gnome.desktop.interface scaling-factor 2
    gsettings set org.gnome.desktop.interface text-scaling-factor 1.25
  fi
  args=(--headless --virtual-monitor "$resolution" --no-x11)
  if gnome-shell --help-all | grep -q -- '--devkit'; then args+=(--devkit); fi
fi
if [[ ${MIRAI_TEST_YARU:-} == 1 ]]; then
  args+=(--mode=ubuntu)
  gsettings set org.gnome.desktop.interface gtk-theme 'Yaru'
  gsettings set org.gnome.desktop.interface icon-theme 'Yaru'
  gsettings set org.gnome.desktop.interface font-name 'Ubuntu Sans 11'
  export LC_ALL=${MIRAI_TEST_LOCALE:-id_ID.UTF-8} XDG_CURRENT_DESKTOP=ubuntu:GNOME
fi
if [[ ${MIRAI_TEST_AUDIO:-} == 1 ]]; then
  # A null sink in the throwaway runtime directory. Never use a desktop sink.
  export PULSE_SERVER="unix:$XDG_RUNTIME_DIR/test-audio"
  pulseaudio -n --daemonize=no --use-pid-file=no --exit-idle-time=-1 \
    --load="module-native-protocol-unix socket=$XDG_RUNTIME_DIR/test-audio" \
    --load="module-null-sink sink_name=miraitest" >"$out/pulse.txt" 2>&1 &
  pulse=$!
  for ((i=0;i<60;i++)); do
    [[ -S $XDG_RUNTIME_DIR/test-audio ]] && break
    sleep .1
  done
  [[ $(pactl get-default-sink) == miraitest ]] || { cat "$out/pulse.txt"; exit 1; }
fi
gnome-shell "${args[@]}" --force-animations >"$log" 2>&1 &
shell=$!
stop_shell() {
  for pid in "${player:-}" "${player2:-}" "${transfer:-}"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || :; wait "$pid" || :; fi
  done
  kill -TERM "$shell" 2>/dev/null || :
  wait "$shell" || :
  if [[ -n ${pulse:-} ]]; then kill "$pulse" 2>/dev/null || :; wait "$pulse" || :; fi
}
trap stop_shell EXIT
wait_for() {
  for ((i=0;i<250;i++)); do
    if [[ -s "$out/$1" ]]; then return; fi
    if [[ -e "$out/failed" ]] || ! kill -0 "$shell" 2>/dev/null; then break; fi
    sleep .1
  done
  echo "Nested verification failed waiting for $1" >&2
  if [[ -f "$out/failed" ]]; then cat "$out/failed"; fi
  tail -45 "$log"
  exit 1
}
seq=0
inspect() {
  printf '%s' "$1" > "$out/request-$seq"
  wait_for "done-$seq"
  [[ $(cat "$out/done-$seq") == "$1" ]]
  seq=$((seq+1))
}
wait_for ready
inspect baseline
if [[ ${MIRAI_TEST_X11:-} != 1 ]]; then export WAYLAND_DISPLAY=wayland-0 GDK_BACKEND=wayland; fi
gnome-extensions enable "$uuid"
sleep 1
for state in idle media expanded volume brightness battery notification shelf; do
  ./scripts/debug-state.sh "$state"
  if [[ $state == shelf ]]; then sleep 1.5; else sleep .6; fi
  inspect "$state"
  test -s "$out/$state.png"
  if [[ $state == expanded ]]; then inspect navigation; fi
done
gnome-extensions disable "$uuid"
sleep 1.2
inspect off
if [[ ${MIRAI_TEST_HIDPI:-} != 1 ]]; then
  ./scripts/debug-state.sh idle
  gnome-extensions enable "$uuid"
  sleep .8
  inspect idle
  inspect benchmark
  ./scripts/debug-state.sh live
  python3 tests/player.py >"$out/player.log" 2>&1 &
  player=$!
  python3 tests/player.py --second >"$out/player2.log" 2>&1 &
  player2=$!
  sleep 1
  inspect player
  if [[ ${MIRAI_TEST_AUDIO:-} == 1 ]]; then
    LC_ALL=C pactl get-sink-volume miraitest | grep '38%'
    pactl set-sink-mute miraitest true
    inspect audio-muted
    pactl set-sink-volume miraitest 64%
    pactl set-sink-mute miraitest false
    inspect audio-restored
  fi
  kill "$player2"
  wait "$player2" || :
  unset player2
  kill "$player"
  wait "$player" || :
  unset player
  sleep .6
  inspect system
  inspect pages
  inspect limits
  inspect bounds
  inspect reminders
  inspect assistant
  inspect ocr
  sleep 1
  shell_lib=/usr/lib64/gnome-shell
  [[ -d $shell_lib ]] || shell_lib=/usr/lib/gnome-shell
  GI_TYPELIB_PATH=$shell_lib/girepository-1.0 LD_LIBRARY_PATH=$shell_lib gjs -m tests/prefs.js >"$out/prefs.log" 2>&1 || { cat "$out/prefs.log"; exit 1; }
  cat "$out/prefs.log"
  gjs -m tests/wayland.js >"$out/wayland.log" 2>&1 &
  transfer=$!
  sleep 1
  inspect transfer
  inspect clipboard
  kill "$transfer"
  wait "$transfer" || :
  unset transfer
  grep -q 'PlayPause' "$out/commands"
  grep -q '^Pause' "$out/commands"
  grep -q 'Previous' "$out/commands"
  grep -q 'Next' "$out/commands"
  grep -q 'SetPosition.*90000000' "$out/commands"
  gnome-extensions disable "$uuid"
  sleep 1.2
  inspect off
fi
./scripts/uninstall.sh
[[ ! -L "$XDG_DATA_HOME/gnome-shell/extensions/$uuid" ]]
stop_shell
trap - EXIT
# Rootless containers lack realtime scheduling. Xvfb has no colord profile.
expected="libmutter-WARNING .*Failed to make thread 'KMS thread' realtime scheduled:"
if [[ ${MIRAI_TEST_X11:-} == 1 ]]; then
  expected+="|libmutter-WARNING .*Failed to create colord device for 'xrandr-screen': failed to obtain org.freedesktop.color-manager.create-device auth"
  expected+="|libmutter-WARNING .*Failed to find colord device xrandr-screen: device id 'xrandr-screen' does not exist"
fi
if grep -Ei 'JS (WARNING|ERROR)|: (CRITICAL|ERROR) \*\*|-(WARNING|CRITICAL|ERROR)|Error loading extension|Extension .*: (Error|TypeError)|SyntaxError|ReferenceError|TypeError|Traceback|Unhandled promise' "$out"/*.log | grep -vE "$expected"; then
  exit 1
fi
grep 'MIRAI ' "$log"
