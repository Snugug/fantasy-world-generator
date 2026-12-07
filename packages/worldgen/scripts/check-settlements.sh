#!/usr/bin/env bash
# Runs the Rust `generateSettlementsAndPolities` (`fmg-cli stage settlements-polities`) on every
# world's `biomes.jsb` checkpoint and compares the result with the TS `settlements-polities.jsb`
# checkpoint (`harness/dist/compare-cli.mjs`: EQUAL means identical values and key order).
#
#   packages/worldgen/scripts/check-settlements.sh [ckptDir] [world ...]
#
# Builds the CLI with --release first (build the harness with scripts/build-harness.mjs). Prints a
# pass/fail table with the stage time and exits non-zero on any failure.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$here/../crate"
compare="$here/../harness/dist/compare-cli.mjs"
ckpt="${1:-/tmp/claude-1000/s/712175311989/scratchpad/ckpt}"
shift || true

cargo build --release --offline --quiet --manifest-path "$crate/Cargo.toml" --bin fmg-cli || exit 2
[ -f "$compare" ] || { echo "missing $compare (run: node packages/worldgen/scripts/build-harness.mjs)"; exit 2; }
cli="$crate/target/release/fmg-cli"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

if [ "$#" -gt 0 ]; then worlds=("$@"); else worlds=(); for d in "$ckpt"/*/; do worlds+=("$(basename "$d")"); done; fi

printf '%-34s %-6s %10s  %s\n' world result stage-ms detail
total=0
passed=0
for w in "${worlds[@]}"; do
  input="$ckpt/$w/biomes.jsb"
  expected="$ckpt/$w/settlements-polities.jsb"
  [ -f "$input" ] && [ -f "$expected" ] || continue
  total=$((total + 1))
  out="$tmp/out.jsb"
  if ! err="$(FMG_CLI_TIMING=1 "$cli" stage settlements-polities "$input" "$out" 2>&1)"; then
    printf '%-34s %-6s %10s  %s\n' "$w" FAIL - "$(echo "$err" | tail -1)"
    continue
  fi
  ms="$(echo "$err" | sed -n 's/.*: \([0-9.]*\) ms$/\1/p' | tail -1)"
  verdict="$(node "$compare" "$expected" "$out" 2>&1)"
  if [ "$verdict" = "EQUAL" ]; then
    passed=$((passed + 1))
    printf '%-34s %-6s %10s\n' "$w" PASS "$ms"
  else
    printf '%-34s %-6s %10s  %s\n' "$w" FAIL "$ms" "$(echo "$verdict" | head -1)"
  fi
  rm -f "$out"
done
echo "settlements-polities: $passed / $total worlds equal"
[ "$total" -gt 0 ] && [ "$passed" -eq "$total" ]
