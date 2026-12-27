//! The snapshot codec (issue #23): any value of the JSB model packed into columns, exactly.
//!
//! JSB writes a world record by record, so every settlement repeats its key names and every
//! coordinate sits between unrelated bytes. Packed, values of a kind sit together: one column per
//! key, one per coordinate axis, integers as differences, floats as differences regrouped by byte.
//! The result is several times smaller once a general compressor (the browser's own) has run over
//! it, and unpacks to the same value, bit for bit.

mod bytes;
mod decode;
mod encode;
mod numbers;
mod words;
mod world;

pub use bytes::{Limits, Result, SnapshotError};

use crate::jsb::Value;
use bytes::{bad, R, W};

/// The layout's version: the first byte of every packed value.
const VERSION: u8 = 1;

/// Packs `value`. A typed array must hold a whole number of elements, as every JSB value does.
pub fn pack(value: &Value) -> Vec<u8> {
    let mut w = W::default();
    w.u8(VERSION);
    encode::write_list(&mut w, &[value]);
    w.0
}

/// Unpacks what `pack` wrote, under the limits its size earns (`Limits::for_input`).
pub fn unpack(bytes: &[u8]) -> Result<Value> {
    unpack_with(bytes, &Limits::for_input(bytes.len()))
}

/// Unpacks what `pack` wrote, refusing bytes that decode to more than `limits` allows.
pub fn unpack_with(bytes: &[u8], limits: &Limits) -> Result<Value> {
    read_value(&mut R::new(bytes, limits))
}

fn read_value(r: &mut R<'_>) -> Result<Value> {
    if r.u8()? != VERSION {
        return bad("not a snapshot this version reads");
    }
    let mut values = decode::read_list(r, 1)?;
    if r.remaining() != 0 {
        return bad("bytes after the end of the value");
    }
    values.pop().map_or_else(|| bad("an empty snapshot"), Ok)
}
