#!/usr/bin/env bash
# Decodes every checkpoint into its Rust type and encodes it again (`fmg-cli roundtrip`), and checks
# the result is byte-for-byte the input: proof that the Rust world-state types hold every value,
# number type, optional/null/undefined key and key order exactly.
#
#   packages/worldgen/scripts/roundtrip-all.sh [ckptDir] [world ...]
#
# Builds the CLI with --release first. Prints one line per failure and a summary; exits non-zero on
# any failure.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$here/../crate"
ckpt="${1:-/tmp/claude-1000/s/712175311989/scratchpad/ckpt}"
shift || true

cargo build --release --offline --quiet --manifest-path "$crate/Cargo.toml" --bin fmg-cli || exit 2
cli="$crate/target/release/fmg-cli"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

if [ "$#" -gt 0 ]; then worlds=("$@"); else worlds=(); for d in "$ckpt"/*/; do worlds+=("$(basename "$d")"); done; fi

total=0
same=0
for w in "${worlds[@]}"; do
  for f in "$ckpt/$w"/*.jsb; do
    [ -e "$f" ] || continue
    name="$(basename "$f" .jsb)"
    case "$name" in
      params) kind=params ;;
      cities) kind=cities ;;
      rural-sites) kind=rural-sites ;;
      *) kind=world ;;
    esac
    total=$((total + 1))
    out="$tmp/out.jsb"
    if ! err="$("$cli" roundtrip "$f" "$out" "$kind" 2>&1)"; then
      echo "FAIL  $w/$name ($kind): $err"
    elif cmp -s "$f" "$out"; then
      same=$((same + 1))
    else
      echo "DIFF  $w/$name ($kind): $(cmp "$f" "$out" 2>&1 | head -1)"
    fi
    rm -f "$out"
  done
done
echo "roundtrip: $same / $total files byte-identical across ${#worlds[@]} world(s)"
[ "$same" -eq "$total" ]
