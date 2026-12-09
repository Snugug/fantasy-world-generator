#!/usr/bin/env bash
# The shipped-artifact check: the WASM `generateWorld` (wasm/, built by scripts/build-wasm.sh) equals
# the TypeScript one-go `world.jsb` for every world, values and key order, and how long it takes in
# Node (best of N runs in one instance).
#
#   packages/worldgen/scripts/check-wasm.sh [--runs N] [ckptDir] [world ...]
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dist="$here/../harness/dist"
runs=3
if [ "${1:-}" = "--runs" ]; then runs="$2"; shift 2; fi
ckpt="${1:-${FMG_CKPT:-$HOME/.cache/fmg-worldgen/ckpt}}"
shift || true
[ -f "$dist/compare-cli.mjs" ] || node "$here/build-harness.mjs" || exit 2
[ -f "$here/../wasm/fmg_wasm_bg.wasm" ] || "$here/build-wasm.sh" || exit 2
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
if [ "$#" -gt 0 ]; then worlds=("$@"); else worlds=(); for d in "$ckpt"/*/; do [ -f "$d/world.jsb" ] && worlds+=("$(basename "$d")"); done; fi

printf '%-34s %-6s %10s\n' world result wasm-ms
fail=0
for w in "${worlds[@]}"; do
  ms=$(node "$here/wasm-generate.mjs" "$ckpt/$w/params.jsb" "$tmp/out.jsb" --runs "$runs" 2>&1 | sed -n 's/^wasm-generate: \([0-9.]*\) ms.*/\1/p')
  out=$(node "$dist/compare-cli.mjs" "$ckpt/$w/world.jsb" "$tmp/out.jsb" --limit 3 2>&1)
  if [ "$(printf '%s\n' "$out" | head -1)" = EQUAL ] && ! printf '%s\n' "$out" | grep -q 'key-order differences'; then
    printf '%-34s %-6s %10s\n' "$w" PASS "$ms"
  else
    printf '%-34s %-6s %10s\n' "$w" FAIL "${ms:--}"; printf '%s\n' "$out" | head -4 | sed 's/^/    /'
    fail=$((fail + 1))
  fi
  rm -f "$tmp/out.jsb"
done
echo "wasm: $(( ${#worlds[@]} - fail )) / ${#worlds[@]} worlds equal"
[ "$fail" -eq 0 ]
