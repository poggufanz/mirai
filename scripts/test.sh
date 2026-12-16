#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node_modules/.bin/tsc --noEmit -p tsconfig.tests.json
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
node_modules/.bin/esbuild tests/logic.test.ts --bundle --platform=node --format=esm --outfile="$temp/tests.mjs"
node "$temp/tests.mjs"
