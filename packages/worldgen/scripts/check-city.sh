#!/usr/bin/env bash
# Runs city and rural-site geometry synthesis with the native CLI on every world's finished state
# (`transport.jsb`) and compares each result with the TS reference (`cities.jsb`, `rural-sites.jsb`
# from harness/city-checkpoints.ts) using `compare-cli`. Prints a pass/fail table with the native
# time per world and per city / rural site.
#
#   packages/worldgen/scripts/check-city.sh [-s city|rural-sites|city,rural-sites] [ckptDir] [world ...]
#
# A cell is `ok` when compare-cli prints EQUAL with no key-order differences, `DIFF` when it does
# not, `ERR` when the CLI fails, `-` when the reference is missing. Exits non-zero unless every cell
# is `ok`.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$here/../crate"
compare="$here/../harness/dist/compare-cli.mjs"
kinds=(city rural-sites)
if [ "${1:-}" = "-s" ]; then IFS=, read -r -a kinds <<<"$2"; shift 2; fi
ckpt="${1:-/tmp/claude-1000/s/712175311989/scratchpad/ckpt}"
shift || true

[ -f "$compare" ] || node "$here/build-harness.mjs" || exit 2
lock="${FMG_BUILD_LOCK:-/tmp/claude-1000/s/712175311989/scratchpad/cargo.lock}"
if command -v flock >/dev/null && [ -d "$(dirname "$lock")" ]; then build=(flock "$lock" cargo); else build=(cargo); fi
"${build[@]}" build --release --offline --quiet --manifest-path "$crate/Cargo.toml" --bin fmg-cli || exit 2
cli="$crate/target/release/fmg-cli"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

if [ "$#" -gt 0 ]; then worlds=("$@"); else worlds=(); for d in "$ckpt"/*/; do [ -f "$d/transport.jsb" ] && worlds+=("$(basename "$d")"); done; fi

ref() { case "$1" in city) echo cities.jsb ;; rural-sites) echo rural-sites.jsb ;; esac; }

printf '%-34s' world
for k in "${kinds[@]}"; do printf ' %-34s' "$k"; done
printf '\n'
fails=0
details=()
for w in "${worlds[@]}"; do
  printf '%-34s' "$w"
  for k in "${kinds[@]}"; do
    expected="$ckpt/$w/$(ref "$k")"
    out="$tmp/out.jsb"
    if [ ! -f "$expected" ]; then
      cell="-"
    elif ! log="$("$cli" "$k" "$ckpt/$w/transport.jsb" "$out" 2>&1)"; then
      cell=ERR
      details+=("$w/$k: $(printf '%s' "$log" | tail -3)")
    else
      # "city: 123.4 ms (110 cities, 1.12 ms/city)"
      ms="$(printf '%s\n' "$log" | sed -n 's/^[a-z-]*: \([0-9.]*\) ms (.*$/\1/p' | tail -1)"
      per="$(printf '%s\n' "$log" | sed -n 's/^.*, \([0-9.]*\) ms\/[a-z]*)$/\1/p' | tail -1)"
      res="$(node "$compare" "$expected" "$out" 2>&1)"
      if printf '%s\n' "$res" | grep -q '^EQUAL' && ! printf '%s\n' "$res" | grep -qi 'key.order'; then
        cell="ok ${ms}ms (${per}/each)"
      else
        cell="DIFF ${ms}ms"
        details+=("$w/$k: $(printf '%s' "$res" | head -8)")
      fi
    fi
    case "$cell" in ok*) ;; *) fails=$((fails + 1)) ;; esac
    printf ' %-34s' "$cell"
    rm -f "$out"
  done
  printf '\n'
done
for d in "${details[@]+"${details[@]}"}"; do printf '\n%s\n' "$d"; done
echo
echo "check-city: $fails failing cell(s)"
[ "$fails" -eq 0 ]
