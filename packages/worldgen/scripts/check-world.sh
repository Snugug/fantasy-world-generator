#!/usr/bin/env bash
# The definition of done for the whole port: the Rust `generateWorld` (`fmg-cli generate`) equals
# the TypeScript `generateWorld` (`harness/dist/one-go.mjs`, written as `<world>/world.jsb`) for every
# world, values and key order.
#
#   packages/worldgen/scripts/check-world.sh [ckptDir] [world ...]
#
# Missing `world.jsb` references are generated first (slow: the TS generator, one world at a time).
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$here/../crate"
dist="$here/../harness/dist"
ckpt="${1:-/tmp/claude-1000/s/712175311989/scratchpad/ckpt}"
shift || true

[ -f "$dist/one-go.mjs" ] || node "$here/build-harness.mjs" || exit 2
lock="${FMG_BUILD_LOCK:-/tmp/claude-1000/s/712175311989/scratchpad/cargo.lock}"
if command -v flock >/dev/null && [ -d "$(dirname "$lock")" ]; then build=(flock "$lock" cargo); else build=(cargo); fi
"${build[@]}" build --release --offline --quiet --manifest-path "$crate/Cargo.toml" --bin fmg-cli || exit 2
cli="$crate/target/release/fmg-cli"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

if [ "$#" -gt 0 ]; then worlds=("$@"); else worlds=(); for d in "$ckpt"/*/; do worlds+=("$(basename "$d")"); done; fi

printf '%-34s %-6s %10s\n' world result total-ms
fail=0
for w in "${worlds[@]}"; do
  [ -f "$ckpt/$w/world.jsb" ] || node "$dist/one-go.mjs" "$ckpt" "$w" >/dev/null || { echo "$w: TS reference failed"; fail=$((fail + 1)); continue; }
  ms=$("$cli" generate "$ckpt/$w/params.jsb" "$tmp/out.jsb" 2>&1 | sed -n 's/^generate: \([0-9.]*\) ms.*/\1/p')
  out=$(node "$dist/compare-cli.mjs" "$ckpt/$w/world.jsb" "$tmp/out.jsb" --limit 3)
  if [ "$(printf '%s\n' "$out" | head -1)" = EQUAL ] && ! printf '%s\n' "$out" | grep -q 'key-order differences'; then
    printf '%-34s %-6s %10s\n' "$w" PASS "$ms"
  else
    printf '%-34s %-6s %10s\n' "$w" FAIL "$ms"; printf '%s\n' "$out" | head -4 | sed 's/^/    /'
    fail=$((fail + 1))
  fi
done
echo "world: $(( ${#worlds[@]} - fail )) / ${#worlds[@]} worlds equal"
[ "$fail" -eq 0 ]
