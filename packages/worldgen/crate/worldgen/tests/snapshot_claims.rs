//! Claims about the snapshot codec (issue #23): any value of the JSB model packs into columns and
//! comes back the same value, hostile bytes are refused, and a world's snapshot reopens as the
//! same world. (How small a snapshot is after compression is claimed where the compressor runs:
//! `packages/worldgen/test/world-snapshot.test.ts`.)
//!
//! One 2,000-cell world is generated once and shared.

use fmg_worldgen::jsb::{self, Value};
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use fmg_worldgen::snapshot::{pack, unpack, unpack_with, Limits, SnapshotError};
use std::sync::OnceLock;

fn num(x: f64) -> Value {
    Value::Number(x)
}
fn text(s: &str) -> Value {
    Value::String(s.to_owned())
}
fn list(items: Vec<Value>) -> Value {
    Value::Array(items)
}
fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Object(fields.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}
fn numbers(xs: &[f64]) -> Value {
    list(xs.iter().copied().map(num).collect())
}
fn f32s(xs: &[f32]) -> Value {
    Value::Typed(8, xs.iter().flat_map(|x| x.to_le_bytes()).collect())
}

/// Values equal bit for bit: numbers by bit pattern (so `-0` is not `0`, and a not-a-number
/// equals itself), everything else by structure and order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.to_bits() == y.to_bits(),
        (Value::Array(x), Value::Array(y)) | (Value::Set(x), Value::Set(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().zip(y).all(|((k, p), (l, q))| k == l && same(p, q)),
        (Value::Map(x), Value::Map(y)) => x.len() == y.len() && x.iter().zip(y).all(|((k, p), (l, q))| same(k, l) && same(p, q)),
        _ => a == b,
    }
}

fn round_trips(name: &str, value: &Value) {
    let back = unpack(&pack(value)).unwrap_or_else(|e| panic!("{name}: {e}"));
    assert!(same(&back, value), "{name}: came back as {back:?}");
}

#[test]
fn numbers_of_every_class_come_back_the_same() {
    let cases: [(&str, &[f64]); 8] = [
        ("small integers", &[0.0, 1.0, 2.0, -1.0, 7.0]),
        ("integers far apart", &[-9007199254740990.0, 9007199254740991.0, 0.0, 4294967295.0, 0.0]),
        ("negative zero among integers", &[0.0, -0.0, 1.0]),
        ("32-bit exact fractions", &[0.5, -0.25, 1024.125]),
        ("64-bit fractions", &[0.1, 1.0 / 3.0, -1e-300, 5e-324]),
        ("not-a-number and infinities", &[f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1.0]),
        ("a rising run", &[100.0, 102.0, 104.0, 106.0, 108.0, 110.0]),
        ("coordinates", &[12.345678901, 45.678901234, 12.345698901, 45.678921234, 12.345718901, 45.678941234]),
    ];
    for (name, xs) in cases {
        round_trips(name, &numbers(xs));
    }
}

#[test]
fn awkward_values_come_back_the_same() {
    let cases = vec![
        ("the bare kinds", list(vec![Value::Undefined, Value::Null, Value::Bool(true), Value::Bool(false), num(1.5), text("a")])),
        ("empty containers", list(vec![list(vec![]), object(vec![]), text(""), Value::Typed(2, vec![]), Value::Map(vec![]), Value::Set(vec![])])),
        ("arrays of unequal length", list(vec![numbers(&[1.0]), numbers(&[]), numbers(&[2.0, 3.0, 4.0])])),
        ("many coordinate pairs", list((0..40).map(|i| numbers(&[f64::from(i) * 0.37, 50.0 - f64::from(i) * 0.11])).collect())),
        ("eight records in one list", list(vec![list((0..8).map(|i| object(vec![("id", num(f64::from(i))), ("name", text("n"))])).collect())])),
        ("objects that differ in key order", list(vec![object(vec![("a", num(1.0)), ("b", num(2.0))]), object(vec![("b", num(2.0)), ("a", num(1.0))])])),
        ("an undefined field and an absent one", list(vec![object(vec![("a", Value::Undefined)]), object(vec![])])),
        ("records used as maps", list((0..60).map(|i| object(vec![(&*format!("k{i}"), num(0.5)), (&*format!("k{}", i + 1), num(0.5))])).collect())),
        ("repeated and distinct strings", list(["sea", "sea", "land", "sea", "", "Ærø 東国 🗺", "\u{feff}mark"].into_iter().map(text).collect())),
        ("typed arrays of several kinds", list(vec![f32s(&[1.5, -0.0, f32::NAN]), Value::Typed(7, vec![1, 0, 0, 0, 255, 255, 255, 255]), Value::Typed(3, vec![0, 255, 7]), f32s(&[])])),
        ("a not-a-number with a payload", Value::Typed(9, 0x7ff8_0000_dead_beef_u64.to_le_bytes().to_vec())),
        ("maps and sets", list(vec![Value::Map(vec![(num(1.0), text("a")), (text("k"), list(vec![]))]), Value::Set(vec![num(1.0), text("x")])])),
        ("nesting", object(vec![("a", list(vec![object(vec![("b", list(vec![list(vec![num(1.0)])]))])]))])),
    ];
    for (name, value) in &cases {
        round_trips(name, value);
    }
}

#[test]
fn long_runs_pack_into_a_few_bytes() {
    let cells = numbers(&(0..16_000).map(|i| f64::from(100 + i * 2)).collect::<Vec<_>>());
    assert!(pack(&cells).len() < 40, "{} bytes", pack(&cells).len());
    let flags = list(vec![Value::Bool(false); 50_000]);
    assert!(pack(&flags).len() < 40, "{} bytes", pack(&flags).len());
}

fn refused(name: &str, bytes: &[u8]) {
    assert!(unpack(bytes).is_err(), "{name} was accepted");
}

#[test]
fn damaged_bytes_are_refused() {
    let good = pack(&list(vec![numbers(&[0.1, 0.2, 0.3]), text("coast"), object(vec![("a", num(1.0))])]));
    refused("no bytes", &[]);
    for cut in [1, good.len() / 2, good.len() - 1] {
        refused("a truncated buffer", &good[..cut]);
    }
    let mut trailing = good.clone();
    trailing.push(0);
    refused("trailing bytes", &trailing);
    for (at, byte) in [(0usize, 0xffu8), (1, 0xee), (2, 0xff)] {
        let mut bad = good.clone();
        bad[at] = byte;
        refused("an unknown kind or layout", &bad);
    }
    refused("a number too long", &[[1, 0, 4, 0].as_slice(), [0xff; 12].as_slice()].concat());
    let mut bad_text = pack(&text("abcd"));
    let last = bad_text.len() - 1;
    bad_text[last] = 0xff;
    refused("text that is not UTF-8", &bad_text);
}

#[test]
fn a_few_bytes_cannot_ask_for_unbounded_values_or_depth() {
    let many = pack(&list(vec![Value::Null; 5_000]));
    let limits = Limits { max_values: 1_000, ..Limits::default() };
    assert!(unpack_with(&many, &limits).is_err(), "5,000 values decoded under a limit of 1,000");
    let mut deep = num(1.0);
    for _ in 0..200 {
        deep = list(vec![deep]);
    }
    assert!(unpack(&pack(&deep)).is_err(), "200 levels of nesting decoded");
}

fn base() -> &'static LoadedWorld {
    static WORLD: OnceLock<LoadedWorld> = OnceLock::new();
    WORLD.get_or_init(|| {
        let params = GenerateWorldParams { world_seed: 2301, target_cell_count: Some(2_000), ..Default::default() };
        LoadedWorld::from_state(generate_world(&params, &mut |_, _| {}))
    })
}

#[test]
fn a_world_packs_and_unpacks_to_the_same_bytes() {
    let jsb_bytes = base().to_jsb().expect("encode world");
    let value: Value = jsb::from_bytes(&jsb_bytes).expect("decode as a value");
    let back = unpack(&pack(&value)).expect("unpack");
    assert!(jsb::to_bytes(&back).expect("re-encode") == jsb_bytes, "the unpacked world is the world packed");
}

#[test]
fn a_world_snapshot_reopens_as_the_same_world() {
    let snapshot = base().to_snapshot().expect("snapshot");
    let reopened = LoadedWorld::from_snapshot(&snapshot).expect("reopen");
    assert!(reopened.to_jsb().expect("encode reopened") == base().to_jsb().expect("encode world"), "the reopened world is the world saved");
}

fn packed_len(world: &LoadedWorld, part: Option<&str>) -> usize {
    let value: Value = jsb::from_bytes(&world.to_jsb().expect("encode world")).expect("decode as a value");
    part.map_or_else(|| pack(&value).len(), |key| pack(value.get(key).expect("part")).len())
}

#[test]
fn a_world_snapshot_leaves_out_the_mesh_and_coastlines_it_can_rebuild() {
    let snapshot = base().to_snapshot().expect("snapshot");
    assert_eq!(snapshot[0], 3, "both parts are marked as left out");
    let rebuilt = packed_len(base(), Some("mesh")) + packed_len(base(), Some("landmassPolygons"));
    assert!(snapshot.len() + rebuilt * 9 / 10 < packed_len(base(), None), "snapshot {} bytes, rebuildable parts {rebuilt}", snapshot.len());
}

#[test]
fn a_world_whose_mesh_or_coastlines_differ_from_the_rebuilt_ones_is_stored_whole() {
    let mut moved_site = LoadedWorld::from_jsb(&base().to_jsb().expect("encode world")).expect("copy");
    moved_site.state.mesh.cell_lon[0] += 0.5;
    let mut moved_coast = LoadedWorld::from_jsb(&base().to_jsb().expect("encode world")).expect("copy");
    moved_coast.state.landmass_polygons[0][0][0] += 0.5;
    for (name, world) in [("a moved cell site", moved_site), ("a moved coastline point", moved_coast)] {
        let reopened = LoadedWorld::from_snapshot(&world.to_snapshot().expect("snapshot")).expect("reopen");
        assert!(reopened.to_jsb().expect("encode reopened") == world.to_jsb().expect("encode world"), "{name} was lost");
    }
}

/// `v` as the codec writes a count: seven bits to a byte, low bits first.
fn varuint(mut v: u64) -> Vec<u8> {
    let mut out = Vec::new();
    while v >= 128 {
        out.push((v % 128) as u8 | 128);
        v /= 128;
    }
    out.push(v as u8);
    out
}

/// The packed bytes of one array of `n` values, up to the point where the values' own bytes begin.
fn array_of(n: u64) -> Vec<u8> {
    [&[1, 0, 6, 0][..], &varuint(n * 2), &[0]].concat()
}

/// A number column of `count` copies of `value`, written as runs: one step up to it, then no change.
fn run_of(value: u64, count: u64) -> Vec<u8> {
    [&[1][..], &varuint(value * 2), &[1, 0], &varuint(count - 1)].concat()
}

fn refused_as_too_large(name: &str, result: Result<Value, SnapshotError>) {
    let error = result.err().unwrap_or_else(|| panic!("{name} was accepted"));
    assert!(error.0.contains("allowed"), "{name} was refused for another reason: {error}");
}

#[test]
fn a_few_bytes_that_describe_a_huge_value_are_refused_before_anything_is_built() {
    const MANY: u64 = 1 << 20;
    // A million objects of one shape with a million empty keys: a million million fields.
    let objects = [&array_of(MANY)[..], &[0, 7, 0, 1, 0], &varuint(MANY * 2), &[0], &run_of(0, MANY), &run_of(0, MANY)].concat();
    refused_as_too_large("a million objects of a million keys", unpack(&objects));
    // Four million arrays of sixteen values each, written by position, under an allowance of twelve million.
    let striped = [&array_of(1 << 22)[..], &[0, 6], &run_of(16, 1 << 22), &[1]].concat();
    refused_as_too_large("four million arrays of sixteen", unpack_with(&striped, &Limits { max_values: 3 << 22, ..Limits::default() }));
    // An array of sixty-seven million nulls in a dozen bytes, under the allowance its size earns.
    let nulls = [&array_of(1 << 26)[..], &[0, 1]].concat();
    refused_as_too_large("sixty-seven million nulls", unpack_with(&nulls, &Limits::for_input(nulls.len())));
}

/// The snapshot of the shared world with its packed world changed by `change`.
fn tampered(change: impl FnOnce(&mut Value)) -> Vec<u8> {
    let snapshot = base().to_snapshot().expect("snapshot");
    let header = 1 + 8 * snapshot[0].count_ones() as usize;
    let mut world = unpack(&snapshot[header..]).expect("unpack");
    change(&mut world);
    [&snapshot[..header], &pack(&world)].concat()
}

fn field<'a>(value: &'a mut Value, key: &str) -> &'a mut Value {
    let Value::Object(fields) = value else { panic!("not an object") };
    &mut fields.iter_mut().find(|(k, _)| k == key).unwrap_or_else(|| panic!("no {key}")).1
}

#[test]
fn a_snapshot_whose_parts_cannot_be_rebuilt_as_written_is_refused() {
    let good = base().to_snapshot().expect("snapshot");
    let mut other_mesh = good.clone();
    other_mesh[1] ^= 1;
    let mut other_coast = good.clone();
    other_coast[9] ^= 1;
    let cases = [
        ("a mesh that rebuilds differently from the one written", other_mesh),
        ("coastlines that rebuild differently from the ones written", other_coast),
        ("a world of four thousand million cells", tampered(|w| *field(field(field(w, "meta"), "params"), "targetCellCount") = num(4e9))),
        ("per-cell values for fewer cells than the mesh has", tampered(|w| *field(field(w, "cells"), "waterbodyId") = Value::Typed(6, vec![0; 8]))),
        ("a header cut short", good[..5].to_vec()),
    ];
    for (name, bytes) in cases {
        assert!(LoadedWorld::from_snapshot(&bytes).is_err(), "{name} was opened");
    }
}
