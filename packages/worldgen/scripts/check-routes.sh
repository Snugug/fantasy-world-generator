#!/usr/bin/env bash
# Runs the routes-and-economies stages (routes, cultures-spread, religions, languages-spread,
# settlement-ontologies, rural-economy) with the native CLI on every world's previous checkpoint and
# compares each result with the TS checkpoint (`compare-cli`). Prints a pass/fail table and the
# native stage times.
#
#   packages/worldgen/scripts/check-routes.sh [-s stage[,stage...]] [ckptDir] [world ...]
#
# A cell is `ok` when compare-cli prints EQUAL with no key-order differences, `DIFF` when it does
# not, `ERR` when the CLI fails. Exits non-zero unless every cell is `ok`.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$here/../crate"
compare="$here/../harness/dist/compare-cli.mjs"
all_stages=(routes cultures-spread religions languages-spread settlement-ontologies rural-economy)
stages=("${all_stages[@]}")
if [ "${1:-}" = "-s" ]; then IFS=, read -r -a stages <<<"$2"; shift 2; fi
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

previous() {
  case "$1" in
    routes) echo settlements-polities ;;
    cultures-spread) echo routes ;;
    religions) echo cultures-spread ;;
    languages-spread) echo religions ;;
    settlement-ontologies) echo languages-spread ;;
    rural-economy) echo settlement-ontologies ;;
  esac
}

printf '%-34s' world
for s in "${stages[@]}"; do printf ' %-22s' "$s"; done
printf '\n'
fails=0
details=()
for w in "${worlds[@]}"; do
  printf '%-34s' "$w"
  for s in "${stages[@]}"; do
    out="$tmp/out.jsb"
    if ! log="$("$cli" stage "$s" "$ckpt/$w/$(previous "$s").jsb" "$out" 2>&1)"; then
      cell=ERR
      details+=("$w/$s: $(printf '%s' "$log" | tail -3)")
    else
      ms="$(printf '%s\n' "$log" | sed -n 's/^stage .*: \([0-9.]*\) ms$/\1/p' | tail -1)"
      res="$(node "$compare" "$ckpt/$w/$s.jsb" "$out" 2>&1)"
      if printf '%s\n' "$res" | grep -q '^EQUAL' && ! printf '%s\n' "$res" | grep -qi 'key.order'; then
        cell="ok ${ms}ms"
      else
        cell="DIFF ${ms}ms"
        details+=("$w/$s: $(printf '%s' "$res" | head -5)")
      fi
    fi
    case "$cell" in ok*) ;; *) fails=$((fails + 1)) ;; esac
    printf ' %-22s' "$cell"
    rm -f "$out"
  done
  printf '\n'
done
for d in "${details[@]+"${details[@]}"}"; do printf '\n%s\n' "$d"; done
echo
echo "check-routes: $fails failing cell(s)"
[ "$fails" -eq 0 ]
