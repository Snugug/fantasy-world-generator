//! Unpacking: the inverse of `encode`, for bytes that may be damaged or hostile. Every length is
//! checked against what the decode is allowed to produce before anything is built from it.

use super::bytes::{bad, Result, R};
use super::encode::{kind, FIRST_FLOAT_KIND, MAX_STRIPE, TYPED_WIDTH};
use super::numbers::{read_indexes, read_numbers};
use super::words::read_words;
use crate::jsb::Value;

/// Any length a machine can hold: lengths are bounded by `total` before anything is built from them.
const ANY_LENGTH: usize = usize::MAX;

/// The sum of `lens`, refused when it is more than the decode may still produce.
fn total(r: &R<'_>, lens: impl Iterator<Item = usize>) -> Result<usize> {
    let sum = lens.fold(0u64, |sum, len| sum.saturating_add(len as u64));
    if sum > r.allowance() as u64 {
        return bad("lengths add up to more than allowed");
    }
    Ok(sum as usize)
}

/// `flat` cut into consecutive pieces of the given lengths.
fn split<T>(flat: Vec<T>, lens: &[usize]) -> Vec<Vec<T>> {
    let mut rest = flat.into_iter();
    lens.iter().map(|&n| rest.by_ref().take(n).collect()).collect()
}

/// Reads the `count` values `write_list` wrote.
pub(super) fn read_list(r: &mut R<'_>, count: usize) -> Result<Vec<Value>> {
    if count == 0 {
        return Ok(Vec::new());
    }
    r.nested(|r| {
        let kinds: Vec<u8> = match r.u8()? {
            0 => {
                let k = r.u8()?;
                if k > kind::SET {
                    return bad("unknown kind of value");
                }
                r.claim(count)?;
                vec![k; count]
            }
            1 => read_indexes(r, count, kind::SET as usize)?.into_iter().map(|k| k as u8).collect(),
            _ => return bad("unknown list layout"),
        };
        let mut out: Vec<Value> = kinds.iter().map(|&k| bare(k)).collect();
        for of_kind in kind::NUMBER..=kind::SET {
            let slots: Vec<usize> = (0..count).filter(|&i| kinds[i] == of_kind).collect();
            if slots.is_empty() {
                continue;
            }
            for (slot, value) in slots.iter().zip(read_group(r, of_kind, slots.len())?) {
                out[*slot] = value;
            }
        }
        Ok(out)
    })
}

/// The value of a kind that carries no data (a placeholder for the kinds that do).
fn bare(k: u8) -> Value {
    match k {
        kind::NULL => Value::Null,
        kind::FALSE => Value::Bool(false),
        kind::TRUE => Value::Bool(true),
        _ => Value::Undefined,
    }
}

fn read_group(r: &mut R<'_>, of_kind: u8, n: usize) -> Result<Vec<Value>> {
    Ok(match of_kind {
        kind::NUMBER => read_numbers(r, n)?.into_iter().map(Value::Number).collect(),
        kind::STRING => read_strings(r, n)?.into_iter().map(Value::String).collect(),
        kind::ARRAY => read_arrays(r, n)?.into_iter().map(Value::Array).collect(),
        kind::SET => read_arrays(r, n)?.into_iter().map(Value::Set).collect(),
        kind::OBJECT => read_objects(r, n)?.into_iter().map(Value::Object).collect(),
        kind::TYPED => read_typed(r, n)?,
        _ => {
            let lens = read_indexes(r, n, ANY_LENGTH)?;
            let entries = total(r, lens.iter().copied())?;
            let keys = read_list(r, entries)?;
            let values = read_list(r, entries)?;
            split(keys.into_iter().zip(values).collect(), &lens).into_iter().map(Value::Map).collect()
        }
    })
}

fn read_plain_strings(r: &mut R<'_>, n: usize) -> Result<Vec<String>> {
    let lens = read_indexes(r, n, r.remaining())?;
    let size = total(r, lens.iter().copied())?;
    r.claim(size / 8)?;
    let mut bytes = r.bytes(size)?;
    lens.iter()
        .map(|&len| {
            let (head, tail) = bytes.split_at(len);
            bytes = tail;
            std::str::from_utf8(head).map(str::to_owned).or_else(|_| bad("text is not valid UTF-8"))
        })
        .collect()
}

fn read_strings(r: &mut R<'_>, n: usize) -> Result<Vec<String>> {
    match r.u8()? {
        0 => read_plain_strings(r, n),
        1 => {
            let distinct = r.count()?;
            if distinct == 0 {
                return bad("an empty dictionary");
            }
            let dictionary = read_plain_strings(r, distinct)?;
            let ids = read_indexes(r, n, distinct - 1)?;
            ids.into_iter()
                .map(|id| {
                    r.claim(dictionary[id].len() / 8)?;
                    Ok(dictionary[id].clone())
                })
                .collect()
        }
        _ => bad("unknown text layout"),
    }
}

fn read_arrays(r: &mut R<'_>, n: usize) -> Result<Vec<Vec<Value>>> {
    let lens = read_indexes(r, n, ANY_LENGTH)?;
    match r.u8()? {
        0 => {
            let items = total(r, lens.iter().copied())?;
            Ok(split(read_list(r, items)?, &lens))
        }
        1 => {
            let k = lens[0];
            if !(2..=MAX_STRIPE).contains(&k) || lens.iter().any(|&len| len != k) {
                return bad("arrays written by position are not of one small length");
            }
            r.claim(n.saturating_mul(k))?;
            let mut rows: Vec<Vec<Value>> = (0..n).map(|_| Vec::with_capacity(k)).collect();
            for _ in 0..k {
                for (row, value) in rows.iter_mut().zip(read_list(r, n)?) {
                    row.push(value);
                }
            }
            Ok(rows)
        }
        _ => bad("unknown array layout"),
    }
}

type Fields = Vec<(String, Value)>;

fn read_objects(r: &mut R<'_>, n: usize) -> Result<Vec<Fields>> {
    match r.u8()? {
        0 => read_shaped_objects(r, n),
        1 => {
            let lens = read_indexes(r, n, ANY_LENGTH)?;
            let fields = total(r, lens.iter().copied())?;
            let keys = read_strings(r, fields)?;
            let values = read_list(r, fields)?;
            Ok(split(keys.into_iter().zip(values).collect(), &lens))
        }
        _ => bad("unknown object layout"),
    }
}

/// Objects written as shapes: each distinct key list once, then one column per key.
fn read_shaped_objects(r: &mut R<'_>, n: usize) -> Result<Vec<Fields>> {
    let shape_count = r.count()?;
    if shape_count == 0 {
        return bad("objects without a shape");
    }
    let key_counts = read_indexes(r, shape_count, ANY_LENGTH)?;
    let key_total = total(r, key_counts.iter().copied())?;
    let shapes = split(read_strings(r, key_total)?, &key_counts);
    let ids = read_indexes(r, n, shape_count - 1)?;
    let mut members: Vec<Vec<usize>> = vec![Vec::new(); shape_count];
    for (i, &id) in ids.iter().enumerate() {
        members[id].push(i);
    }
    let mut rows: Vec<Fields> = ids.iter().map(|_| Vec::new()).collect();
    for (shape, of_shape) in shapes.iter().zip(&members) {
        // Every field is about to be built: count them all before the first is.
        r.claim(of_shape.len().saturating_mul(shape.len()))?;
        for key in shape {
            r.claim(of_shape.len().saturating_mul(key.len() / 8))?;
            for (&i, value) in of_shape.iter().zip(read_list(r, of_shape.len())?) {
                rows[i].push((key.clone(), value));
            }
        }
    }
    Ok(rows)
}

fn read_typed(r: &mut R<'_>, n: usize) -> Result<Vec<Value>> {
    let kinds = read_indexes(r, n, TYPED_WIDTH.len() - 1)?;
    let lens = read_indexes(r, n, ANY_LENGTH)?;
    let mut out: Vec<Value> = vec![Value::Undefined; n];
    for (of_kind, &width) in TYPED_WIDTH.iter().enumerate() {
        let slots: Vec<usize> = (0..n).filter(|&i| kinds[i] == of_kind).collect();
        if slots.is_empty() {
            continue;
        }
        if width == 0 || slots.iter().any(|&i| lens[i] % width != 0) {
            return bad("a typed array of an unknown kind or a broken length");
        }
        let size = total(r, slots.iter().map(|&i| lens[i].min(r.remaining())))?;
        if slots.iter().any(|&i| lens[i] > r.remaining()) {
            return bad("unexpected end of data");
        }
        let all = read_words(r, size, width, of_kind >= FIRST_FLOAT_KIND)?;
        let mut rest = all.as_slice();
        for &i in &slots {
            let (head, tail) = rest.split_at(lens[i]);
            rest = tail;
            out[i] = Value::Typed(of_kind as u8, head.to_vec());
        }
    }
    Ok(out)
}
