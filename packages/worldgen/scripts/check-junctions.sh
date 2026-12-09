#!/usr/bin/env bash
# The road-junction fix (crate/worldgen/src/compat.rs): generates every reference world with the
# fixes on (what the app ships) and checks that every land route ending away from a settlement or
# rural site ends on another route (harness/junctions.ts).
#
#   packages/worldgen/scripts/check-junctions.sh [ckptDir] [world ...]
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$here/../crate"
ckpt="${1:-${FMG_CKPT:-$HOME/.cache/fmg-worldgen/ckpt}}"
shift || true
node "$here/build-harness.mjs" || exit 2
lock="${FMG_BUILD_LOCK:-$HOME/.cache/fmg-worldgen/cargo.lock}"
mkdir -p "$(dirname "$lock")"
flock "$lock" cargo build --release --offline --quiet --manifest-path "$crate/Cargo.toml" --bin fmg-cli || exit 2
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
if [ "$#" -gt 0 ]; then worlds=("$@"); else worlds=(); for d in "$ckpt"/*/; do [ -f "$d/params.jsb" ] && worlds+=("$(basename "$d")"); done; fi
for w in "${worlds[@]}"; do
  FMG_FIXES=1 "$crate/target/release/fmg-cli" generate "$ckpt/$w/params.jsb" "$tmp/$w.jsb" 2>/dev/null || { echo "$w: generate failed"; exit 1; }
done
node "$here/../harness/dist/junctions.mjs" "$tmp"/*.jsb
