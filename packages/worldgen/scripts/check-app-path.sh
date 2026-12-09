#!/usr/bin/env bash
# The definition of done for what ships: worlds built the way the app's workers build them
# (WorldStages + transport worker, through the WASM package `src/index.ts`) equal the TypeScript
# generator's, and so does every settlement's and rural site's geometry synthesized through the
# same calls the tile and world workers make. Covers the base route and the Width, Latitude/Regime
# and rotation routes. Needs `scripts/build-wasm.sh` first.
#
#   packages/worldgen/scripts/check-app-path.sh
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
node "$here/build-harness.mjs" || exit 2
[ -f "$here/../wasm/fmg_wasm_bg.wasm" ] || "$here/build-wasm.sh" || exit 2
app="$here/../harness/dist/app-path.mjs"
fail=0
run() { echo "== $*"; node "$app" "$@" || fail=$((fail + 1)); }
run 101015
run 2026
run 424242 '{"template":"archipelago"}'
run 101015 '{"mapWidthKm":6000}' --no-geometry
run 101015 '{"climateBand":"subarctic","temperatureOffsetC":-5}' --no-geometry
run 101015 '{"rotationQuarterTurns":1}' --no-geometry
echo "app-path: $fail failing run(s)"
[ "$fail" -eq 0 ]
