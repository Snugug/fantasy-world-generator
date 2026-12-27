//! Claims about the snapshot codec (issue #23): any value of the JSB model packs into columns and
//! comes back the same value, hostile bytes are refused, and a world's snapshot reopens as the
//! same world. (How small a snapshot is after compression is claimed where the compressor runs:
//! `packages/worldgen/test/world-snapshot.test.ts`.)
//!
//! One 2,000-cell world is generated once and shared.

use fmg_worldgen::jsb::{self, Value};
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use fmg_worldgen::snapshot::{pack, unpack, unpack_with, Limits};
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

/// Values equal as JavaScript sees them: numbers by bit pattern (so `-0` is not `0`, and a
/// not-a-number equals itself), everything else by structure and order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.to_bits() == y.to_bits() || (x.is_nan() && y.is_nan()),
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
    refused("a number too long", &[0xff; 12]);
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
