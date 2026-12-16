#!/usr/bin/env bash
# Exercise the packaged files with the real Ubuntu GNOME stack, without mounting the host home.
set -euo pipefail
cd "$(dirname "$0")/.."
release=${1:-24.04}
backend=()
case "$*" in
  ''|24.04|26.04) ;;
  '24.04 --x11') backend=(--x11) ;;
  *) echo "usage: $0 [24.04 [--x11]|26.04]" >&2; exit 2 ;;
esac
./scripts/build.sh
out="$PWD/.verification/ubuntu-$release${2:+-x11}"
mkdir -p "$out"
node_modules/.bin/esbuild tests/services.js --bundle --platform=neutral --target=es2022 --format=esm \
  --external:'gi://*' --outfile=.verification/services.js --log-level=warning
rm -rf "$out/session"
container=$(podman run --init -d --shm-size=512m "docker.io/library/ubuntu:$release" sleep infinity)
trap 'podman rm -f "$container" >/dev/null' EXIT
podman exec -e DEBIAN_FRONTEND=noninteractive "$container" bash -ec '
  apt-get -o Acquire::Retries=3 update
  . /etc/os-release
  if [[ $VERSION_ID == 24.04 ]]; then
    apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
      yaru-theme-gnome-shell yaru-theme-gtk yaru-theme-icon fonts-ubuntu locales tesseract-ocr-ind \
      pulseaudio pulseaudio-utils
    localedef -i id_ID -f UTF-8 id_ID.UTF-8
  fi
  if [[ ${1:-} == --x11 ]]; then
    apt-get -o Acquire::Retries=3 install -y --no-install-recommends xvfb xauth x11-xserver-utils
  fi
  apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
    gnome-shell gnome-shell-common gnome-shell-extension-prefs dbus-x11 dbus-daemon gjs \
    python3-gi python3-pil gir1.2-secret-1 gir1.2-soup-3.0 libgl1-mesa-dri libegl-mesa0 \
    gsettings-desktop-schemas fonts-cantarell fonts-noto-core fonts-noto-cjk libglib2.0-bin \
    gnome-settings-daemon-common tesseract-ocr tesseract-ocr-eng ca-certificates \
    librsvg2-common rtkit accountsservice colord evolution-data-server ibus gnome-control-center gnome-keyring
  mkdir -p /run/dbus /workspace
  dbus-uuidgen --ensure
  dbus-daemon --system --fork
  # The container has no logind. An empty seats directory would make Shell try to contact it.
  if [[ -d /run/systemd/seats ]]; then rmdir /run/systemd/seats; fi
  gnome-shell --version
  gjs --version
' bash "${backend[@]}" >"$out/install.log" 2>&1 || { tail -n 25 "$out/install.log"; exit 1; }
tail -n 2 "$out/install.log"
tar cf - dist scripts tests .verification/services.js mirai@local.shell-extension.zip | podman exec -i "$container" tar xf - -C /workspace
podman exec "$container" chown -R ubuntu:ubuntu /workspace
status=0
podman exec -u ubuntu -w /workspace "$container" scripts/verify-zip.sh
podman exec -u ubuntu -w /workspace "$container" scripts/services.sh
theme=()
if [[ $release == 24.04 ]]; then
  theme=(-e MIRAI_TEST_YARU=1 -e MIRAI_TEST_AUDIO=1 -e "MIRAI_TEST_LOCALE=${MIRAI_TEST_LOCALE:-id_ID.UTF-8}")
  podman exec -u ubuntu -w /workspace "$container" python3 tests/ocr.py
fi
podman exec -u ubuntu -w /workspace -e NO_AT_BRIDGE=1 -e LIBGL_ALWAYS_SOFTWARE=1 "${theme[@]}" \
  "$container" scripts/nested.sh "${backend[@]}" || status=$?
podman cp "$container:/workspace/.verification/." "$out"
exit "$status"
