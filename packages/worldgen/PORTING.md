# Porting the generator to Rust: the rules

`packages/worldgen` is a **pure refactor** of `@fantasy-maps/core` + `@fantasy-maps/generator` into
Rust compiled to WASM. The one requirement: for every input, the Rust port produces **exactly the
same output as the TypeScript reference running in Node 26 (V8 14.6)** — same numbers to the bit,
same strings, same arrays in the same order, same keys in the same order, same typed-array kinds.
"Close" is wrong. "Better" is wrong. Bugs in the TS logic are reproduced, not fixed.

The second requirement is speed: a default world in well under one second as WASM. Speed comes from
Rust itself and from data structures that compute *the same answers* faster (indexes, caches,
avoiding allocation) — never from changing what is computed.

## Definition of done for a stage

The harness writes the TS state at every stage boundary for 13 worlds (`harness/worlds.ts`):

```
node packages/worldgen/scripts/build-harness.mjs
node packages/worldgen/harness/dist/checkpoints.mjs <ckptDir> [world...]      # TS reference states
node packages/worldgen/harness/dist/city-checkpoints.mjs <ckptDir> [world...] # TS city/rural geometry
```

Checkpoints (`<ckptDir>/<world>/<name>.jsb`), in pipeline order:
`params, mesh, topology, climate-hydrology, biomes, settlements-polities, routes, cultures-spread,
religions, languages-spread, settlement-ontologies, rural-economy, transport, op-<world-op>`,
plus `cities.jsb` / `rural-sites.jsb`. Stage `X` takes the checkpoint before it and must produce
checkpoint `X`. The reference set lives at `$FMG_CKPT` (default `~/.cache/fmg-worldgen/ckpt`; it survives reboots)
(regenerate with the commands above if it is missing).

Run a Rust stage with the native CLI and compare:

```
cargo run --release --manifest-path packages/worldgen/crate/Cargo.toml --bin fmg-cli -- \
    stage <stage> <ckptDir>/<world>/<previous>.jsb /tmp/out.jsb
node packages/worldgen/harness/dist/compare-cli.mjs <ckptDir>/<world>/<stage>.jsb /tmp/out.jsb
```

A stage is done when `compare-cli` prints `EQUAL` with **no key-order differences** for **all 13
worlds**. `--at <path>` narrows a comparison (`--at cells.elevationMeters`). When something differs,
find the first point of divergence (instrument both sides: add temporary `console.log` in a *copy* of
the bundled TS — never edit `packages/generator` or `packages/core` — and `eprintln!` in Rust) and fix
the port. Never weaken the comparison or special-case a world.

## Layout

* `crate/js` (`fmg-js`): JS semantics. Every JS behaviour the port needs comes from here.
* `crate/worldgen` (`fmg-worldgen`): the port. **It mirrors the TS tree file by file**:
  `packages/core/src/<path>.ts` → `src/core/<path>.rs`, `packages/generator/src/<path>.ts` →
  `src/gen/<path>.rs`; `-` becomes `_`, and a name that is a Rust keyword or starts with a digit gets
  a trailing/leading `_`/`m_`. A directory `foo/` is module `foo` (`foo/mod.rs`); a TS barrel file
  `foo.ts` next to it becomes `pub use` lines in `foo/mod.rs` (or `foo.rs` when there is no
  directory). Every declaration lives in the file mirroring its TS file and keeps its name
  (`snake_case` functions, `CamelCase` types, `SCREAMING_CASE` constants). Start every Rust file with
  `//! Port of packages/<pkg>/src/<path>.ts.` A reviewer must be able to put a TS file and its Rust
  file side by side and follow them line by line.
* The CLI (`src/bin/fmg-cli.rs`) maps stage names to Rust entry points.

## Numbers

A JS `number` is an `f64`. Port it as `f64` unless *all* of these hold, in which case an integer type
is fine (and faster): it only ever holds integers, it is never divided with `/` (JS `/` is float
division), never negative-zero, never NaN/Infinity, and never exceeds the integer type. Ids, counts
and indexes usually qualify. When unsure, use `f64`.

| JS | Rust |
| --- | --- |
| `a / b`, `a * b`, `a + b`, `a - b` | the same `f64` ops (IEEE-exact, identical) — keep the **same operation order and grouping**: `a + b + c` is `(a + b) + c`; never reassociate, never fuse into `mul_add`, never "simplify" `x * 0.5` vs `x / 2` |
| `a % b` | `a % b` on `f64` (same as JS) |
| `x \| 0`, `x >> 0`, `~~x`, `Int32Array` store | `js::to_int32(x)` (wraps; Rust `as i32` saturates — wrong) |
| `x >>> 0`, `Uint32Array` store | `js::to_uint32(x)` |
| `Uint8Array` / `Uint16Array` / `Int16Array` store | `js::to_uint8` / `to_uint16` / `to_int16` (modulo, not saturating) |
| `Uint8ClampedArray` store | `js::to_uint8_clamp` |
| `Float32Array` store, `Math.fround` | `x as f32` / `js::fround(x)` (round-to-nearest-even, same as JS) |
| `Math.imul` | `js::imul` |
| `a << b`, `a >> b`, `a >>> b`, `a & b`, `a ^ b` | on `to_int32(a)` / `to_uint32` with shift count `& 31`, result back to `f64` if it flows into float code |
| `Math.round` | `js::round` (halves go up; `-0` for -0.5..0) — **not** `f64::round` |
| `Math.max`, `Math.min` | `js::max`, `js::min`, `js::max_n`, `js::min_n` — **not** `f64::max/min` (they drop NaN and ignore -0) |
| `Math.floor/ceil/trunc/abs/sqrt` | `f64::floor/ceil/trunc/abs/sqrt` (exact) |
| `Math.sign` | `js::sign` |
| `Math.sin/cos/tan/asin/acos/atan/atan2/exp/log/log10/log2/log1p/expm1/cbrt/sinh/cosh/tanh/pow/hypot`, `**` | `js::math::*` — **never** the `f64` methods (they call the platform libm, which differs from V8 and between native and wasm). `Math.hypot(a, b)` → `js::math::hypot2(a, b)`; three args → `hypot3`; more → `hypot(&[..])` |
| `Math.PI`, `Math.E`, `Math.SQRT2`, ... | `std::f64::consts::*` (same bits) |
| `Number.EPSILON`, `Number.MAX_SAFE_INTEGER`, `Infinity`, `NaN` | `js::EPSILON`, `js::MAX_SAFE_INTEGER`, `f64::INFINITY`, `f64::NAN` |
| `Number.isInteger(x)` | `js::is_integer(x)` |
| `Number.isFinite(x)` / `isNaN(x)` | `x.is_finite()` / `x.is_nan()` |
| `String(n)`, `` `${n}` ``, `n.toString()` | `js::num::number_to_string(n)` (Rust's `{}` formats differently) |
| `n.toFixed(d)` / `toPrecision` / `parseInt` / `parseFloat` / `Number(s)` | `js::num::*` |

Comparisons: `a < b` with NaN is false in both languages; keep the exact comparison the TS uses
(`!(a < b)` is not `a >= b` when NaN is possible). `===` on numbers is `==` on `f64` (`-0 === 0`
is true, NaN !== NaN). `Object.is` → compare bits with NaN canonicalised.

## Truthiness and undefined

* `if (x)`, `x || y`, `x && y`, `!x`, `cond ? :` on a number: `js::truthy(x)` (0, -0, NaN are falsy).
  On a string: falsy iff empty. On an object/array: always truthy (`[]` is truthy!).
* `x ?? y` only replaces `null`/`undefined` (0 and NaN stay). `x || y` also replaces 0/NaN/"".
* Optional property `foo?: T` → `Option<T>`. Optional chaining `a?.b` → `.as_ref().map(..)`.
* Reading past the end of an array gives `undefined`, and `undefined` in arithmetic gives `NaN`;
  `arr[i] ?? d` gives `d`. If TS code relies on that (it does in places: look for `?? `, `|| 0` and
  `!` assertions near loop ends), reproduce it with `.get(i)`. A TS `!` assertion that would be
  violated is a TS crash; in Rust index directly and let it panic.
* A `Map.get` miss is `undefined`, a `Record` miss is `undefined`; `(m.get(k) ?? 0) + 1` etc.

## Collections and iteration order

Iteration order is part of the output. Reproduce it exactly.

* `Array` → `Vec`. `push/pop/shift/unshift/splice/slice/concat/reverse/indexOf/includes/find/
  findIndex/filter/map/some/every/reduce/flat/flatMap/fill/join` → the obvious iterator/`Vec`
  equivalents with the same order. `reduce` without an initial value starts from element 0.
  `arr.length = n` truncates. `Array.from({length: n}, f)` → `(0..n).map(f)`.
* `Map<K, V>` → `js::JsMap<K, V>` (insertion-ordered `IndexMap`). `map.delete(k)` →
  `shift_remove` (**never** `swap_remove`). `map.set(k, v)` on an existing key keeps its position.
  Iterating a JS Map while inserting visits the new entries; if the TS does that, use an index loop
  over `0..map.len()` re-reading `len()`. Same for `Set` → `js::JsSet`.
* Number keys of Maps/Sets: if always integers, use an integer key type; otherwise `js::NumKey`.
  String keys: `String` (or `&'static str` for literals). Object-identity keys (`Map<Settlement, ..>`,
  `WeakMap<object, ..>`, `Set<Route>`): use indexes/ids; if TS identity semantics matter (two
  distinct objects with equal fields), keep them distinct.
* Plain objects used as dictionaries (`Record<string, T>`, `Record<number, T>`, `{}` filled with
  computed keys, `Object.keys/values/entries`, `for...in`) → `js::JsObject<T>`: JS property order
  (array-index keys ascending first, then insertion order). Number keys go through `insert_num` /
  `get_num` (the key is `String(n)`).
* `structuredClone(x)` → `.clone()` (derive `Clone`).

## Sorting

`arr.sort(cmp)` → `js::sort::sort_by(&mut v, |a, b| cmp)` where the closure returns the comparator's
**`f64`** exactly as TS computes it (`a.x - b.x`, not `partial_cmp`). It is V8's TimSort, so equal
elements, inconsistent comparators and NaN results all come out exactly as in Node. For `Copy`
elements (numbers, indexes) `js::sort::v8_sort_copy(&mut v, |a, b| ..)` is the same algorithm,
faster. A comparator returning a JS boolean returns `1.0`/`0.0`. **Never use
`slice::sort*`, `sort_unstable*`, `BinaryHeap` ordering or `select_nth`** in place of a JS sort.
`arr.sort()` with no comparator sorts by *string* value: `js::sort::sort_default_f64` /
`sort_default_str`. `a.localeCompare(b)` does not occur. String `<`/`>` compare UTF-16 code units:
`js::sort::cmp_str_js`.

The generator's own priority queues (`min-heap.ts` etc.) are ported as written: same sift order,
same tie behaviour.

## Strings

`String` in Rust. JS `.length`, `charAt`, `charCodeAt`, `slice`, `substring`, indexes count UTF-16
code units: when a string may be non-ASCII (names, namebases are full of diacritics), index by UTF-16
(`s.encode_utf16()`) or by `char` when every char is in the BMP (check `namebases` data). `toLowerCase
/toUpperCase` → `to_lowercase/to_uppercase` (same Unicode default mapping; verify on non-ASCII
data). Template literals → `format!` with `js::num::number_to_string` for numbers. `split`, `replace`
with string patterns are straightforward; regexes: port to explicit code with identical semantics.

## Typed arrays

`Float32Array` → `js::jsb::Float32Array` (= `Typed<f32>`, derefs to `Vec<f32>`), likewise `Uint8Array`
→ `Uint8Array` (`Typed<u8>`), `Int32Array`, `Uint16Array`, `Uint32Array`, `Float64Array`. Reading an
element of a `Float32Array` gives an `f64` (`v[i] as f64`). `new Float32Array(n)` → `Typed::zeros(n)`.
`subarray` → slices (shared memory!); `slice` → copies. `set(src, off)` → `copy_from_slice`.
Typed-array stores convert per the table above.

## The world state types

`src/core/**` holds the Rust structs for every type of the world state, mirroring the TS interfaces,
with `#[derive(Serialize, Deserialize, Clone, Debug)]` so they go through the JSB codec. Field order is
the **key order the objects really have in the TS output** (`harness/schema-survey.ts` shows it),
which is the order the generator builds them in — not the interface's order. Optional (`?:`) fields
use `#[serde(default, skip_serializing_if = "Option::is_none")]`; `T | null` fields are plain
`Option<T>` (serialized as `null`). String unions are `enum`s with `#[serde(rename = "...")]`.

When you create one of these objects, the output key order comes from the struct, so it is right as
long as the TS creates the object with all its keys (optional ones absent or present). If the TS
adds a key later (`obj.foo = 1` on an object created without it) the key goes at the end — the
struct's field order already reflects that.

## Ownership

TS aliases objects freely (the same route object in two arrays, mutated through either). In Rust,
hold the object in one place and refer to it by index or id elsewhere; mutate through the owner.
Closures that capture and mutate shared state become structs with methods or explicit `&mut`
parameters. Module-level caches (`WeakMap<WorldState, ..>`, `let lastX`) become fields of an explicit
context passed along, created per world; the harness has verified that no stage's result depends on
cache contents left over from earlier stages, so a fresh context per stage is correct.

## Performance

* No `clone()` of big vectors in loops; no `String` building in hot paths unless the TS output needs
  the string (string keys like `` `${a},${b}` `` for Maps become tuple/integer keys — same iteration
  order since insertion order is unchanged).
* `FxHashMap`/`FxHashSet` (`rustc_hash`) are fine **only** where iteration order is never observed
  (pure lookups). Otherwise `JsMap`/`JsSet`.
* Preallocate (`Vec::with_capacity`), reuse scratch buffers across calls.
* Algorithmic speedups (spatial grids, memoisation, early exits) are welcome **only** when they
  provably return the identical result, including ties and iteration order; say so in a comment.

## Process

* Never edit `packages/core`, `packages/generator`, or other packages' TS. The TS is the spec.
* Port every function your stage reaches; reuse what other ported modules already provide (check
  `src/` before writing a file — a file is ported once, in its mirror location).
* `cargo build` warnings-clean; `cargo clippy` not required. Keep `unsafe` out.
* Test with `--release` builds of the CLI (debug is too slow for whole worlds).
* Commit in small steps on your branch with messages `feat(worldgen): port <area>`.

## Deliberate fixes

The port is a pure refactor except for the fixes listed in `crate/worldgen/src/compat.rs`, each
behind the TS-compatibility switch. With it on, the output is byte-identical to the TS; with it off
(the default in WASM, so what the app ships) the fixes apply. The native CLI is the differential
tool, so it runs TS-compatible unless `FMG_FIXES=1`; the WASM package exposes `setTsCompat`, which
`harness/app-path.ts` turns on. Every `check-*.sh` comparing against TS therefore keeps passing.
Each fix has its own check of the property it restores (`scripts/check-junctions.sh` for road
junctions). Mark every fixed line with `crate::compat::ts_compat()` and a `Fix (crate::compat)`
comment, so a reviewer can find each departure from the TS.

## Machine load

This machine froze once with every core busy and a load average near 133. Keep the load low:
* Do not start helper agents.
* Build only through the shared lock (`flock $FMG_BUILD_LOCK cargo ...`; the scripts already use it).
* Run at most one TS harness/reference run (`node harness/dist/...`) at a time, and compare one
  world at a time.
