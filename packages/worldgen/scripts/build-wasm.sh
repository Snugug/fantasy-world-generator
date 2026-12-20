#!/usr/bin/env bash
# Builds the shipped WASM (`crate/wasm` = `fmg-wasm`) into `packages/worldgen/wasm/`: multi-threaded
# with Rayon (`+atomics`, shared memory, threads started by wasm-bindgen-rayon) and SIMD128. Needs a
# nightly with `rust-src` (`-Z build-std` rebuilds std with atomics) and `wasm-bindgen-cli`.
#
# The shipped `dist` build also aborts on panic without formatting a message (`-C
# panic=immediate-abort`, which drops std's panic formatting and source paths) and is optimised
# again after linking by Binaryen's `wasm-opt -O3`, which also strips the function-name section.
# Binaryen is pinned and checksummed; it is fetched into ~/.cache/fmg-worldgen on first use.
#
#   packages/worldgen/scripts/build-wasm.sh [--profile release|dist]  (default dist)
set -eu
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$here/../crate"
out="$here/../wasm"
profile=dist
while [ "$#" -gt 0 ]; do
  case "$1" in
    --profile) profile="$2"; shift 2 ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

lock="${FMG_BUILD_LOCK:-$HOME/.cache/fmg-worldgen/cargo.lock}"
# CI pins the nightly (FMG_NIGHTLY=nightly-YYYY-MM-DD) and lets cargo fetch crates (FMG_CARGO_ONLINE=1).
nightly="${FMG_NIGHTLY:-nightly}"
net=--offline
if [ "${FMG_CARGO_ONLINE:-}" = 1 ]; then net=--locked; fi
mkdir -p "$(dirname "$lock")"
panic_flags=""
if [ "$profile" = dist ]; then panic_flags="-Z unstable-options -C panic=immediate-abort"; fi

binaryen_version=version_134.a
binaryen_sha256=1d36402f83ccef82f7d53ed5cc4a1f55b73b4e9e141e469397cdcdc33d46f6dd
wasm_opt() {
  local dir="$HOME/.cache/fmg-worldgen/binaryen"
  local bin="$dir/binaryen-$binaryen_version/bin/wasm-opt"
  if [ ! -x "$bin" ]; then
    local tgz="binaryen-$binaryen_version-x86_64-linux.tar.gz"
    mkdir -p "$dir"
    curl -sSfL -o "$dir/$tgz" "https://github.com/WebAssembly/binaryen/releases/download/$binaryen_version/$tgz"
    echo "$binaryen_sha256  $dir/$tgz" | sha256sum -c --quiet
    tar xzf "$dir/$tgz" -C "$dir"
  fi
  "$bin" "$@"
}

# Its own target dir, so switching between this nightly build and the native test builds in
# `target/` rebuilds neither.
RUSTFLAGS="${RUSTFLAGS:-} --cfg=web_sys_unstable_apis $panic_flags -C target-feature=+atomics,+bulk-memory,+mutable-globals,+simd128,+nontrapping-fptoint,+sign-ext -C link-arg=--shared-memory -C link-arg=--import-memory -C link-arg=--export-memory -C link-arg=--max-memory=1073741824 -C link-arg=--export=__wasm_init_tls -C link-arg=--export=__tls_size -C link-arg=--export=__tls_align -C link-arg=--export=__tls_base" \
  flock "$lock" cargo "+$nightly" build --profile "$profile" "$net" --quiet --manifest-path "$crate/Cargo.toml" \
    --target-dir "$crate/target-wasm" -p fmg-wasm --target wasm32-unknown-unknown \
    -Z build-std=panic_abort,std
rm -rf "$out/snippets"
wasm-bindgen --target web --out-dir "$out" \
  "$crate/target-wasm/wasm32-unknown-unknown/$profile/fmg_wasm.wasm"
if [ "$profile" = dist ]; then
  wasm_opt -O3 --strip-debug --strip-producers "$out/fmg_wasm_bg.wasm" -o "$out/fmg_wasm_bg.wasm"
fi
# wasm-bindgen-rayon's thread workers import this directory (`../../..`) to start the module.
cat > "$out/index.js" <<'EOF'
export { default } from './fmg_wasm.js';
export * from './fmg_wasm.js';
EOF
cat > "$out/package.json" <<'EOF'
{
  "type": "module",
  "main": "./fmg_wasm.js"
}
EOF
ls -la "$out/fmg_wasm_bg.wasm"
