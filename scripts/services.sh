#!/usr/bin/env bash
# Tests always create a new home, runtime directory and bus even when invoked
# from a logged-in GNOME desktop. No test connects to the user's Secret Service.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(mktemp -d /tmp/mirai-test-XXXXXXXX)
trap 'rm -rf -- "$root"' EXIT
if [[ -x node_modules/.bin/esbuild ]]; then
  node_modules/.bin/esbuild tests/services.js --bundle --platform=neutral --target=es2022 --format=esm \
    --external:'gi://*' --outfile="$root/check.js" --log-level=warning
else
  cp .verification/services.js "$root/check.js"
fi
mkdir -p "$root"/{runtime,config,data,cache,bin}
chmod 700 "$root/runtime"
export HOME=$root XDG_RUNTIME_DIR="$root/runtime" XDG_CONFIG_HOME="$root/config"
export GIO_USE_VFS=local MIRAI_SERVICE_TEST=$root XDG_CACHE_HOME="$root/cache" XDG_DATA_HOME="$root/data"
unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS GNOME_KEYRING_CONTROL SSH_AUTH_SOCK
# Exercise the exact command and parser without accessing a GitHub account.
cat >"$root/bin/gh" <<'STUB'
#!/usr/bin/env bash
[[ $* == 'release view --repo github.com/poggufanz/mirai --json tagName --jq .tagName' ]] || exit 1
echo 'v999.5.0'
STUB
chmod +x "$root/bin/gh"
export PATH="$root/bin:$PATH"
timeout 35s dbus-run-session -- bash -euc '
  cd "$HOME"
  if [[ -x /usr/libexec/oo7-daemon ]]; then
    printf fixture | /usr/libexec/oo7-daemon --login >daemon.log 2>&1 &
    pid=$!
    trap "kill $pid 2>/dev/null || true" EXIT
  elif command -v gnome-keyring-daemon >/dev/null; then
    printf fixture | gnome-keyring-daemon --unlock --components=secrets >daemon.log 2>&1
  else
    echo "Missing oo7 or gnome-keyring-daemon" >&2
    exit 1
  fi
  gdbus wait --session --timeout=8 org.freedesktop.secrets
  gjs -m "$HOME/check.js"
' || { cat "$root/daemon.log" >&2; exit 1; }
