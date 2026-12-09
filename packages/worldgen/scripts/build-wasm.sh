#!/usr/bin/env bash
# Builds the shipped WASM: `crate/wasm` (fmg-wasm) for wasm32 with the `dist` profile (LTO), then
# `wasm-bindgen --target web` into `packages/worldgen/wasm/` (fmg_wasm.js + fmg_wasm_bg.wasm), which
# `src/index.ts` imports.
#
#   packages/worldgen/scripts/build-wasm.sh [--profile release|dist]   (default dist)
set -eu
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$here/../crate"
profile=dist
if [ "${1:-}" = "--profile" ]; then profile="$2"; fi
lock="${FMG_BUILD_LOCK:-$HOME/.cache/fmg-worldgen/cargo.lock}"
mkdir -p "$(dirname "$lock")"
flock "$lock" cargo build --profile "$profile" --offline --quiet --manifest-path "$crate/Cargo.toml" \
  -p fmg-wasm --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir "$here/../wasm" \
  "$crate/target/wasm32-unknown-unknown/$profile/fmg_wasm.wasm"
ls -la "$here/../wasm/fmg_wasm_bg.wasm"
