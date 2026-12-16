#!/usr/bin/env bash
# Builds the shipped WASM binaries (`crate/wasm` = `fmg-wasm`):
#   1. `packages/worldgen/wasm/`    — stable single-threaded SIMD128 fallback (Node & non-COOP/COEP)
#   2. `packages/worldgen/wasm-mt/` — nightly multi-threaded Rayon + SIMD128 (`+atomics`)
#
#   packages/worldgen/scripts/build-wasm.sh [--profile release|dist] [--only st|mt]  (default dist, both)
set -eu
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$here/../crate"
profile=dist
only=both
while [ "$#" -gt 0 ]; do
  case "$1" in
    --profile) profile="$2"; shift 2 ;;
    --only) only="$2"; shift 2 ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

lock="${FMG_BUILD_LOCK:-$HOME/.cache/fmg-worldgen/cargo.lock}"
# CI pins the nightly (FMG_NIGHTLY=nightly-YYYY-MM-DD) and lets cargo fetch crates (FMG_CARGO_ONLINE=1).
nightly="${FMG_NIGHTLY:-nightly}"
net=--offline
if [ "${FMG_CARGO_ONLINE:-}" = 1 ]; then net=--locked; fi
mkdir -p "$(dirname "$lock")"

if [ "$only" = "both" ] || [ "$only" = "st" ]; then
  RUSTFLAGS="${RUSTFLAGS:-} -C target-feature=+simd128,+bulk-memory,+nontrapping-fptoint,+sign-ext" \
    flock "$lock" cargo build --profile "$profile" "$net" --quiet --manifest-path "$crate/Cargo.toml" \
      -p fmg-wasm --target wasm32-unknown-unknown
  wasm-bindgen --target web --out-dir "$here/../wasm" \
    "$crate/target/wasm32-unknown-unknown/$profile/fmg_wasm.wasm"
  ls -la "$here/../wasm/fmg_wasm_bg.wasm"
fi

if [ "$only" = "both" ] || [ "$only" = "mt" ]; then
  RUSTFLAGS="${RUSTFLAGS:-} -C target-feature=+atomics,+bulk-memory,+mutable-globals,+simd128,+nontrapping-fptoint,+sign-ext -C link-arg=--shared-memory -C link-arg=--import-memory -C link-arg=--export-memory -C link-arg=--max-memory=1073741824 -C link-arg=--export=__wasm_init_tls -C link-arg=--export=__tls_size -C link-arg=--export=__tls_align -C link-arg=--export=__tls_base" \
    flock "$lock" cargo "+$nightly" build --profile "$profile" "$net" --quiet --manifest-path "$crate/Cargo.toml" \
      --target-dir "$crate/target-mt" -p fmg-wasm --features parallel --target wasm32-unknown-unknown \
      -Z build-std=panic_abort,std
  rm -rf "$here/../wasm-mt/snippets"
  wasm-bindgen --target web --out-dir "$here/../wasm-mt" \
    "$crate/target-mt/wasm32-unknown-unknown/$profile/fmg_wasm.wasm"
  cat > "$here/../wasm-mt/index.js" <<'EOF'
export { default } from './fmg_wasm.js';
export * from './fmg_wasm.js';
EOF
  cat > "$here/../wasm-mt/package.json" <<'EOF'
{
  "type": "module",
  "main": "./fmg_wasm.js"
}
EOF
  ls -la "$here/../wasm-mt/fmg_wasm_bg.wasm"
fi
