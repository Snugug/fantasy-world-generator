//! Packing: a list of values written column by column. Values of one kind sit together, objects
//! with the same keys share one column per key, and coordinate pairs become a column per axis, so
//! like sits beside like and a compressor finds the regularity.

use super::bytes::W;
use super::numbers::write_numbers;
use super::words::write_words;
use crate::jsb::Value;
use std::collections::HashMap;

/// More distinct key lists than this, and more than one for every four objects, means the objects
/// are records used as maps: their keys are written as data rather than as shapes.
pub(super) const MAX_SHAPES: usize = 16;
/// Arrays of one small length (coordinate pairs, triples) are written one column per position
/// when there are at least this many of them.
pub(super) const MIN_STRIPED: usize = 8;
pub(super) const MAX_STRIPE: usize = 16;
/// A string column is written as a dictionary when it has at least this many strings and fewer
/// than half are distinct.
pub(super) const MIN_DICTIONARY: usize = 8;

/// The kind codes of a list's kind column.
pub(super) mod kind {
    pub const UNDEFINED: u8 = 0;
    pub const NULL: u8 = 1;
    pub const FALSE: u8 = 2;
    pub const TRUE: u8 = 3;
    pub const NUMBER: u8 = 4;
    pub const STRING: u8 = 5;
    pub const ARRAY: u8 = 6;
    pub const OBJECT: u8 = 7;
    pub const TYPED: u8 = 8;
    pub const MAP: u8 = 9;
    pub const SET: u8 = 10;
}

/// Bytes per element of each typed-array kind (index = kind; 0 for kinds that do not exist).
pub(super) const TYPED_WIDTH: [usize; 10] = [0, 1, 1, 1, 2, 2, 4, 4, 4, 8];
/// Typed-array kinds from here up hold floating-point numbers.
pub(super) const FIRST_FLOAT_KIND: usize = 8;

fn kind_of(v: &Value) -> u8 {
    match v {
        Value::Undefined => kind::UNDEFINED,
        Value::Null => kind::NULL,
        Value::Bool(false) => kind::FALSE,
        Value::Bool(true) => kind::TRUE,
        Value::Number(_) => kind::NUMBER,
        Value::String(_) => kind::STRING,
        Value::Array(_) => kind::ARRAY,
        Value::Object(_) => kind::OBJECT,
        Value::Typed(..) => kind::TYPED,
        Value::Map(_) => kind::MAP,
        Value::Set(_) => kind::SET,
    }
}

fn write_counts(w: &mut W, counts: impl Iterator<Item = usize>) {
    write_numbers(w, &counts.map(|n| n as f64).collect::<Vec<_>>());
}

/// Writes `items` (the reader knows how many).
pub(super) fn write_list(w: &mut W, items: &[&Value]) {
    if items.is_empty() {
        return;
    }
    let kinds: Vec<u8> = items.iter().map(|v| kind_of(v)).collect();
    if kinds.iter().all(|&k| k == kinds[0]) {
        w.u8(0);
        w.u8(kinds[0]);
    } else {
        w.u8(1);
        write_counts(w, kinds.iter().map(|&k| k as usize));
    }
    for kind in kind::NUMBER..=kind::SET {
        let group: Vec<&Value> = items.iter().zip(&kinds).filter(|(_, &k)| k == kind).map(|(v, _)| *v).collect();
        if !group.is_empty() {
            write_group(w, &group);
        }
    }
}

/// Writes values that are all of one kind (which carries data).
fn write_group(w: &mut W, group: &[&Value]) {
    match group[0] {
        Value::Number(_) => {
            let xs: Vec<f64> = group.iter().filter_map(|v| if let Value::Number(x) = v { Some(*x) } else { None }).collect();
            write_numbers(w, &xs);
        }
        Value::String(_) => {
            let strs: Vec<&str> = group.iter().filter_map(|v| if let Value::String(s) = v { Some(s.as_str()) } else { None }).collect();
            write_strings(w, &strs);
        }
        Value::Array(_) | Value::Set(_) => {
            let arrays: Vec<&[Value]> = group.iter().filter_map(|v| if let Value::Array(a) | Value::Set(a) = v { Some(a.as_slice()) } else { None }).collect();
            write_arrays(w, &arrays);
        }
        Value::Object(_) => {
            let objects: Vec<&[(String, Value)]> = group.iter().filter_map(|v| if let Value::Object(o) = v { Some(o.as_slice()) } else { None }).collect();
            write_objects(w, &objects);
        }
        Value::Typed(..) => {
            let typed: Vec<(u8, &[u8])> = group.iter().filter_map(|v| if let Value::Typed(k, b) = v { Some((*k, b.as_slice())) } else { None }).collect();
            write_typed(w, &typed);
        }
        Value::Map(_) => {
            let maps: Vec<&[(Value, Value)]> = group.iter().filter_map(|v| if let Value::Map(m) = v { Some(m.as_slice()) } else { None }).collect();
            write_counts(w, maps.iter().map(|m| m.len()));
            write_list(w, &maps.iter().flat_map(|m| m.iter().map(|(k, _)| k)).collect::<Vec<_>>());
            write_list(w, &maps.iter().flat_map(|m| m.iter().map(|(_, v)| v)).collect::<Vec<_>>());
        }
        _ => {}
    }
}

fn write_plain_strings(w: &mut W, strs: &[&str]) {
    write_counts(w, strs.iter().map(|s| s.len()));
    strs.iter().for_each(|s| w.bytes(s.as_bytes()));
}

pub(super) fn write_strings(w: &mut W, strs: &[&str]) {
    let mut index: HashMap<&str, usize> = HashMap::new();
    let mut distinct: Vec<&str> = Vec::new();
    let ids: Vec<usize> = strs
        .iter()
        .map(|&s| {
            *index.entry(s).or_insert_with(|| {
                distinct.push(s);
                distinct.len() - 1
            })
        })
        .collect();
    if strs.len() >= MIN_DICTIONARY && distinct.len() * 2 < strs.len() {
        w.u8(1);
        w.count(distinct.len());
        write_plain_strings(w, &distinct);
        write_counts(w, ids.into_iter());
    } else {
        w.u8(0);
        write_plain_strings(w, strs);
    }
}

fn write_arrays(w: &mut W, arrays: &[&[Value]]) {
    write_counts(w, arrays.iter().map(|a| a.len()));
    let k = arrays[0].len();
    let striped = arrays.len() >= MIN_STRIPED && arrays.len() > k && (2..=MAX_STRIPE).contains(&k) && arrays.iter().all(|a| a.len() == k);
    w.u8(u8::from(striped));
    if striped {
        for j in 0..k {
            write_list(w, &arrays.iter().map(|a| &a[j]).collect::<Vec<_>>());
        }
    } else {
        write_list(w, &arrays.iter().flat_map(|a| a.iter()).collect::<Vec<_>>());
    }
}

fn write_objects(w: &mut W, objects: &[&[(String, Value)]]) {
    let mut index: HashMap<Vec<&str>, usize> = HashMap::new();
    let mut shapes: Vec<Vec<&str>> = Vec::new();
    let mut members: Vec<Vec<usize>> = Vec::new();
    let ids: Vec<usize> = objects
        .iter()
        .enumerate()
        .map(|(i, o)| {
            let keys: Vec<&str> = o.iter().map(|(k, _)| k.as_str()).collect();
            let id = *index.entry(keys.clone()).or_insert_with(|| {
                shapes.push(keys);
                members.push(Vec::new());
                shapes.len() - 1
            });
            members[id].push(i);
            id
        })
        .collect();
    if shapes.len() > MAX_SHAPES && shapes.len() * 4 > objects.len() {
        w.u8(1);
        write_counts(w, objects.iter().map(|o| o.len()));
        write_strings(w, &objects.iter().flat_map(|o| o.iter().map(|(k, _)| k.as_str())).collect::<Vec<_>>());
        write_list(w, &objects.iter().flat_map(|o| o.iter().map(|(_, v)| v)).collect::<Vec<_>>());
        return;
    }
    w.u8(0);
    w.count(shapes.len());
    write_counts(w, shapes.iter().map(Vec::len));
    write_strings(w, &shapes.iter().flatten().copied().collect::<Vec<_>>());
    write_counts(w, ids.into_iter());
    for (shape, of_shape) in shapes.iter().zip(&members) {
        for j in 0..shape.len() {
            write_list(w, &of_shape.iter().map(|&i| &objects[i][j].1).collect::<Vec<_>>());
        }
    }
}

/// Typed arrays: their kinds and byte lengths, then each kind's elements end to end.
fn write_typed(w: &mut W, typed: &[(u8, &[u8])]) {
    write_counts(w, typed.iter().map(|&(k, _)| k as usize));
    write_counts(w, typed.iter().map(|&(_, b)| b.len()));
    for (kind, &width) in TYPED_WIDTH.iter().enumerate().skip(1) {
        let of_kind: Vec<&[u8]> = typed.iter().filter(|&&(k, _)| k as usize == kind).map(|&(_, b)| b).collect();
        if !of_kind.is_empty() {
            write_words(w, &of_kind.concat(), width, kind >= FIRST_FLOAT_KIND);
        }
    }
}
