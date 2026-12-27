//! Bytes for the snapshot codec: a writer, and a reader that never reads past its end and counts
//! what it produces against `Limits`.

use std::fmt;

/// Why a snapshot could not be read: malformed, truncated, or larger than allowed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapshotError(pub String);

impl fmt::Display for SnapshotError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "snapshot: {}", self.0)
    }
}

impl std::error::Error for SnapshotError {}

pub type Result<T> = std::result::Result<T, SnapshotError>;

pub(super) fn bad<T>(what: &str) -> Result<T> {
    Err(SnapshotError(what.to_owned()))
}

/// What one decode may produce, so a few hostile bytes cannot ask for unbounded memory or stack.
#[derive(Debug, Clone)]
pub struct Limits {
    /// Values (numbers, strings, containers, and each eight bytes of text) the decode may produce.
    pub max_values: usize,
    /// How deeply containers may nest.
    pub max_depth: usize,
}

/// Values allowed per byte of input: forty times what a packed world holds (about a fifth).
const VALUES_PER_BYTE: usize = 8;
/// The most values any input is allowed: more than the largest world the settings allow holds.
const MAX_VALUES: usize = 1 << 25;
/// What even the smallest input is allowed.
const MIN_VALUES: usize = 1 << 16;

impl Limits {
    /// The limits for `len` bytes of input: an allowance in step with its size, so a few bytes
    /// that describe a huge value are refused before anything is built for them.
    pub fn for_input(len: usize) -> Self {
        Limits { max_values: len.saturating_mul(VALUES_PER_BYTE).clamp(MIN_VALUES, MAX_VALUES), max_depth: 64 }
    }
}

impl Default for Limits {
    fn default() -> Self {
        Limits { max_values: MAX_VALUES, max_depth: 64 }
    }
}

#[derive(Default)]
pub(super) struct W(pub Vec<u8>);

impl W {
    pub fn u8(&mut self, v: u8) {
        self.0.push(v);
    }

    /// Seven bits to a byte, low bits first.
    pub fn varuint(&mut self, mut v: u64) {
        while v >= 128 {
            self.0.push((v % 128) as u8 | 128);
            v /= 128;
        }
        self.0.push(v as u8);
    }

    pub fn count(&mut self, v: usize) {
        self.varuint(v as u64);
    }

    pub fn bytes(&mut self, b: &[u8]) {
        self.0.extend_from_slice(b);
    }
}

/// How many bytes `varuint(v)` writes.
pub(super) fn varuint_size(mut v: u64) -> usize {
    let mut size = 1;
    while v >= 128 {
        size += 1;
        v /= 128;
    }
    size
}

pub(super) struct R<'a> {
    buf: &'a [u8],
    pos: usize,
    budget: usize,
    depth_left: usize,
}

impl<'a> R<'a> {
    pub fn new(buf: &'a [u8], limits: &Limits) -> Self {
        R { buf, pos: 0, budget: limits.max_values, depth_left: limits.max_depth }
    }

    pub fn remaining(&self) -> usize {
        self.buf.len() - self.pos
    }

    pub fn u8(&mut self) -> Result<u8> {
        let Some(&b) = self.buf.get(self.pos) else { return bad("unexpected end of data") };
        self.pos += 1;
        Ok(b)
    }

    pub fn varuint(&mut self) -> Result<u64> {
        let mut v = 0u64;
        for shift in (0..64).step_by(7) {
            let b = self.u8()?;
            let bits = u64::from(b & 127);
            if shift == 63 && bits > 1 {
                break;
            }
            v |= bits << shift;
            if b < 128 {
                return Ok(v);
            }
        }
        bad("a number is too long")
    }

    /// A length or count: never more than the decode's remaining allowance.
    pub fn count(&mut self) -> Result<usize> {
        let v = self.varuint()?;
        if v > self.budget as u64 {
            return bad("a length is larger than allowed");
        }
        Ok(v as usize)
    }

    pub fn bytes(&mut self, n: usize) -> Result<&'a [u8]> {
        if n > self.remaining() {
            return bad("unexpected end of data");
        }
        let out = &self.buf[self.pos..self.pos + n];
        self.pos += n;
        Ok(out)
    }

    /// How many more values this decode may produce.
    pub fn allowance(&self) -> usize {
        self.budget
    }

    /// Counts `n` values about to be produced against the allowance.
    pub fn claim(&mut self, n: usize) -> Result<()> {
        if n > self.budget {
            return bad("the data decodes to more values than allowed");
        }
        self.budget -= n;
        Ok(())
    }

    /// Runs `inner` one container level deeper.
    pub fn nested<T>(&mut self, inner: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        if self.depth_left == 0 {
            return bad("containers nest too deeply");
        }
        self.depth_left -= 1;
        let out = inner(self);
        self.depth_left += 1;
        out
    }
}
