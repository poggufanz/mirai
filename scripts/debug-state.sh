#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
schema=org.gnome.shell.extensions.mirai
state=${1:-live}
case "$state" in
  live|idle|media|expanded|volume|brightness|battery|notification|shelf) ;;
  *) echo "usage: $0 live|idle|media|expanded|volume|brightness|battery|notification|shelf" >&2; exit 2 ;;
esac
export GSETTINGS_SCHEMA_DIR="$PWD/dist/schemas"
gsettings set "$schema" debug-state "$state"
[[ $(gsettings get "$schema" debug-state) == "'$state'" ]] || { echo "GSettings write failed" >&2; exit 1; }
echo "Debug state $state"
