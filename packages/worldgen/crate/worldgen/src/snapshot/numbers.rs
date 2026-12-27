//! Number columns: a list of JavaScript numbers in the smallest of four exact layouts. Integers
//! are written as differences from the value before (ids, indexes and counts rise slowly), singly
//! or as runs; anything else as 32-bit floats where every value is one, else 64-bit.

use super::bytes::{bad, varuint_size, Result, R, W};
use super::words::{read_words, write_words};

const INT_DELTAS: u8 = 0;
const INT_RUNS: u8 = 1;
const FLOAT32: u8 = 2;
const FLOAT64: u8 = 3;

/// Integers up to here have exact differences.
const MAX_INT: f64 = 1_125_899_906_842_624.0;

fn is_plain_int(x: f64) -> bool {
    x.fract() == 0.0 && x.abs() <= MAX_INT && !(x == 0.0 && x.is_sign_negative())
}

fn zigzag(d: i64) -> u64 {
    ((d << 1) ^ (d >> 63)) as u64
}

fn unzigzag(z: u64) -> i64 {
    ((z >> 1) as i64) ^ -((z & 1) as i64)
}

/// The zig-zag codes of the differences between neighbours (the first from zero).
fn delta_codes(xs: &[f64]) -> Vec<u64> {
    let mut prev = 0i64;
    xs.iter()
        .map(|&x| {
            let v = x as i64;
            let code = zigzag(v - prev);
            prev = v;
            code
        })
        .collect()
}

/// `codes` as (code, run length) pairs.
fn runs(codes: &[u64]) -> Vec<(u64, u64)> {
    let mut out: Vec<(u64, u64)> = Vec::new();
    for &code in codes {
        match out.last_mut() {
            Some((last, n)) if *last == code => *n += 1,
            _ => out.push((code, 1)),
        }
    }
    out
}

fn write_ints(w: &mut W, xs: &[f64]) {
    let codes = delta_codes(xs);
    let runs = runs(&codes);
    let plain: usize = codes.iter().map(|&c| varuint_size(c)).sum();
    let packed: usize = runs.iter().map(|&(c, n)| varuint_size(c) + varuint_size(n)).sum();
    if plain <= packed {
        w.u8(INT_DELTAS);
        codes.iter().for_each(|&c| w.varuint(c));
    } else {
        w.u8(INT_RUNS);
        for (code, n) in runs {
            w.varuint(code);
            w.varuint(n);
        }
    }
}

/// Writes `xs` (the reader knows their count).
pub(super) fn write_numbers(w: &mut W, xs: &[f64]) {
    if xs.iter().all(|&x| is_plain_int(x)) {
        return write_ints(w, xs);
    }
    // Not-a-numbers stay 64-bit: narrowing one need not keep its bits on every machine.
    if xs.iter().all(|&x| !x.is_nan() && f64::from(x as f32).to_bits() == x.to_bits()) {
        w.u8(FLOAT32);
        let bytes: Vec<u8> = xs.iter().flat_map(|&x| (x as f32).to_le_bytes()).collect();
        write_words(w, &bytes, 4, true);
    } else {
        w.u8(FLOAT64);
        let bytes: Vec<u8> = xs.iter().flat_map(|&x| x.to_le_bytes()).collect();
        write_words(w, &bytes, 8, true);
    }
}

fn read_int_runs(r: &mut R<'_>, count: usize) -> Result<Vec<f64>> {
    let mut out = Vec::with_capacity(count);
    let mut prev = 0i64;
    while out.len() < count {
        let delta = unzigzag(r.varuint()?);
        let run = r.varuint()?;
        if run == 0 || run > (count - out.len()) as u64 {
            return bad("a run of numbers is the wrong length");
        }
        for _ in 0..run {
            prev = prev.wrapping_add(delta);
            out.push(prev as f64);
        }
    }
    Ok(out)
}

/// Reads the `count` numbers `write_numbers` wrote.
pub(super) fn read_numbers(r: &mut R<'_>, count: usize) -> Result<Vec<f64>> {
    r.claim(count)?;
    match r.u8()? {
        INT_RUNS => read_int_runs(r, count),
        INT_DELTAS => {
            if count > r.remaining() {
                return bad("unexpected end of data");
            }
            let mut prev = 0i64;
            (0..count)
                .map(|_| {
                    prev = prev.wrapping_add(unzigzag(r.varuint()?));
                    Ok(prev as f64)
                })
                .collect()
        }
        FLOAT32 => {
            let bytes = read_words(r, count.checked_mul(4).ok_or_else(too_many)?, 4, true)?;
            Ok(bytes.chunks_exact(4).map(|b| f64::from(f32::from_le_bytes([b[0], b[1], b[2], b[3]]))).collect())
        }
        FLOAT64 => {
            let bytes = read_words(r, count.checked_mul(8).ok_or_else(too_many)?, 8, true)?;
            Ok(bytes.chunks_exact(8).map(|b| f64::from_le_bytes(b.try_into().expect("eight bytes"))).collect())
        }
        _ => bad("unknown number layout"),
    }
}

fn too_many() -> super::bytes::SnapshotError {
    super::bytes::SnapshotError("a length is larger than allowed".to_owned())
}

/// Reads `count` numbers that must be whole and in `0..=max`: lengths, indexes and kinds.
pub(super) fn read_indexes(r: &mut R<'_>, count: usize, max: usize) -> Result<Vec<usize>> {
    read_numbers(r, count)?
        .into_iter()
        .map(|x| if x >= 0.0 && x <= max as f64 && x.fract() == 0.0 { Ok(x as usize) } else { bad("a length or index is out of range") })
        .collect()
}
