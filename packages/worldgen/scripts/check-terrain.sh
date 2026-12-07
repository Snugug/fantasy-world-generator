#!/usr/bin/env bash
# Runs the Rust terrain pipeline on every world's TS checkpoints and compares each result with the
# next TS checkpoint (`harness/dist/compare-cli.mjs`: EQUAL means identical values and key order):
#
#   init               params.jsb             -> mesh.jsb
#   topology           mesh.jsb               -> topology.jsb
#   climate-hydrology  topology.jsb           -> climate-hydrology.jsb
#   biomes             climate-hydrology.jsb  -> biomes.jsb
#
# and the world ops on `transport.jsb` where their expected checkpoint exists:
#
#   op rescale 6000          -> op-rescale-2026-6000km.jsb
#   op climate subarctic -5  -> op-climate-2026-subarctic-minus5.jsb
#   op rotate 1              -> op-rotate-2026-1.jsb
#   op rescale 1500          -> op-rescale-isthmus-1500km.jsb
#
#   packages/worldgen/scripts/check-terrain.sh [ckptDir] [world ...]
#
# Builds the CLI with --release first (build the harness with scripts/build-harness.mjs). Prints a
# pass/fail table with the step time (FMG_TIME) and exits non-zero on any failure.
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

total=0
passed=0
printf '%-34s %-46s %-6s %10s  %s\n' world step result ms detail

# check <world> <label> <inputFile> <expectedFile> <cli args...>
check() {
  local w="$1" label="$2" input="$3" expected="$4"
  shift 4
  [ -f "$input" ] && [ -f "$expected" ] || return 0
  total=$((total + 1))
  local out="$tmp/out.jsb" err ms verdict
  if ! err="$(FMG_TIME=1 "$cli" "$@" "$input" "$out" 2>&1)"; then
    printf '%-34s %-46s %-6s %10s  %s\n' "$w" "$label" FAIL - "$(echo "$err" | grep -v '^note:' | tail -1)"
    return 0
  fi
  # The last timing line: `stage <name>: N ms` for a stage, the op's / init's own line otherwise.
  ms="$(echo "$err" | sed -n 's/^[^:]*: \([0-9.]*\) ms$/\1/p' | tail -1)"
  verdict="$(node "$compare" "$expected" "$out" 2>&1)"
  if [ "$verdict" = "EQUAL" ]; then
    passed=$((passed + 1))
    printf '%-34s %-46s %-6s %10s\n' "$w" "$label" PASS "$ms"
  else
    printf '%-34s %-46s %-6s %10s  %s\n' "$w" "$label" FAIL "$ms" "$(echo "$verdict" | head -1)"
  fi
  rm -f "$out"
}

for w in "${worlds[@]}"; do
  d="$ckpt/$w"
  check "$w" "init" "$d/params.jsb" "$d/mesh.jsb" init
  check "$w" "stage topology" "$d/mesh.jsb" "$d/topology.jsb" stage topology
  check "$w" "stage climate-hydrology" "$d/topology.jsb" "$d/climate-hydrology.jsb" stage climate-hydrology
  check "$w" "stage biomes" "$d/climate-hydrology.jsb" "$d/biomes.jsb" stage biomes
  check "$w" "op rescale 6000" "$d/transport.jsb" "$d/op-rescale-2026-6000km.jsb" op rescale 6000
  check "$w" "op climate subarctic -5" "$d/transport.jsb" "$d/op-climate-2026-subarctic-minus5.jsb" op climate subarctic -5
  check "$w" "op rotate 1" "$d/transport.jsb" "$d/op-rotate-2026-1.jsb" op rotate 1
  check "$w" "op rescale 1500" "$d/transport.jsb" "$d/op-rescale-isthmus-1500km.jsb" op rescale 1500
done
echo "terrain: $passed / $total checks equal"
[ "$total" -gt 0 ] && [ "$passed" -eq "$total" ]
