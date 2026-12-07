#!/usr/bin/env bash
# Runs the Rust `completeTransportNetworks` (`fmg-cli stage transport`) on every world's
# `rural-economy.jsb` checkpoint and compares the result with the TS `transport.jsb` checkpoint
# (`harness/dist/compare-cli.mjs`: EQUAL with no key-order differences means identical).
#
#   packages/worldgen/scripts/check-transport.sh [ckptDir] [world ...]
#
# Builds the CLI with --release first. Prints a pass/fail table with the stage time and exits
# non-zero on any failure.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$here/../crate"
compare="$here/../harness/dist/compare-cli.mjs"
ckpt="${1:-/tmp/claude-1000/s/712175311989/scratchpad/ckpt}"
shift || true

[ -f "$compare" ] || node "$here/build-harness.mjs" || exit 2
# Builds take a machine-wide lock (FMG_BUILD_LOCK) when flock is present, so parallel porters'
# release builds run one at a time.
lock="${FMG_BUILD_LOCK:-/tmp/claude-1000/s/712175311989/scratchpad/cargo.lock}"
if command -v flock >/dev/null && [ -d "$(dirname "$lock")" ]; then build=(flock "$lock" cargo); else build=(cargo); fi
"${build[@]}" build --release --offline --quiet --manifest-path "$crate/Cargo.toml" --bin fmg-cli || exit 2
cli="$crate/target/release/fmg-cli"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

if [ "$#" -gt 0 ]; then worlds=("$@"); else worlds=(); for d in "$ckpt"/*/; do worlds+=("$(basename "$d")"); done; fi

printf '%-34s %-6s %10s  %s\n' world result stage-ms detail
total=0
passed=0
details=()
for w in "${worlds[@]}"; do
  input="$ckpt/$w/rural-economy.jsb"
  expected="$ckpt/$w/transport.jsb"
  [ -f "$input" ] && [ -f "$expected" ] || continue
  total=$((total + 1))
  out="$tmp/out.jsb"
  if ! log="$(FMG_CLI_TIMING=1 "$cli" stage transport "$input" "$out" 2>&1)"; then
    printf '%-34s %-6s %10s  %s\n' "$w" ERR - "$(printf '%s' "$log" | tail -1)"
    details+=("$w: $(printf '%s' "$log" | tail -3)")
    continue
  fi
  ms="$(printf '%s\n' "$log" | sed -n 's/^stage .*: \([0-9.]*\) ms$/\1/p' | tail -1)"
  res="$(node "$compare" "$expected" "$out" 2>&1)"
  if printf '%s\n' "$res" | grep -q '^EQUAL' && ! printf '%s\n' "$res" | grep -qi 'key.order'; then
    passed=$((passed + 1))
    printf '%-34s %-6s %10s\n' "$w" PASS "$ms"
  else
    printf '%-34s %-6s %10s  %s\n' "$w" FAIL "$ms" "$(printf '%s' "$res" | head -1)"
    details+=("$w: $(printf '%s' "$res" | head -5)")
  fi
  rm -f "$out"
done
for d in "${details[@]+"${details[@]}"}"; do printf '\n%s\n' "$d"; done
echo
echo "transport: $passed / $total worlds equal"
[ "$total" -gt 0 ] && [ "$passed" -eq "$total" ]
