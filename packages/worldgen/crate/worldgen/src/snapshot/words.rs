//! Fixed-width words (typed-array elements, and floats): written less a guess made from the
//! words before where that makes the bytes more regular (coordinates run in lon, lat pairs along
//! a line), then regrouped by byte position, which a compressor packs far better.

use super::bytes::{bad, Result, R, W};

/// Columns shorter than this are written as they are: the choice costs more than it saves.
const MIN_PREDICTED_BYTES: usize = 64;

/// How a word is guessed from the words before it; what is written is the word less the guess.
#[derive(Clone, Copy, PartialEq)]
pub(super) struct Guess {
    /// 0 = no guess, 1 = the word `stride` back, 2 = the line through the two words before.
    pub order: u8,
    /// How far back "before" is: 1, or 2 for values in pairs (lon, lat).
    pub stride: usize,
}

const NO_GUESS: Guess = Guess { order: 0, stride: 1 };
const GUESSES: [Guess; 4] = [Guess { order: 1, stride: 1 }, Guess { order: 1, stride: 2 }, Guess { order: 2, stride: 1 }, Guess { order: 2, stride: 2 }];

fn word(bytes: &[u8], width: usize, i: usize) -> u64 {
    let mut le = [0u8; 8];
    le[..width].copy_from_slice(&bytes[i * width..(i + 1) * width]);
    u64::from_le_bytes(le)
}

/// The bits of `2a - b` as a float of this width; zero when that is not a finite number, since
/// the bits of a not-a-number differ between machines.
fn float_line(a: u64, b: u64, width: usize) -> u64 {
    if width == 4 {
        let guess = 2.0 * f32::from_bits(a as u32) - f32::from_bits(b as u32);
        return if guess.is_finite() { u64::from(guess.to_bits()) } else { 0 };
    }
    let guess = 2.0 * f64::from_bits(a) - f64::from_bits(b);
    if guess.is_finite() {
        guess.to_bits()
    } else {
        0
    }
}

/// The guess for word `i` of `known` (the words before it are all that is read).
fn guess_at(known: &[u8], width: usize, i: usize, guess: Guess, floats: bool) -> u64 {
    let back = |n: usize| if i >= n * guess.stride { word(known, width, i - n * guess.stride) } else { 0 };
    match guess.order {
        0 => 0,
        1 => back(1),
        _ if i < 2 * guess.stride => back(1),
        _ if floats => float_line(back(1), back(2), width),
        _ => back(1).wrapping_mul(2).wrapping_sub(back(2)),
    }
}

/// Each word of `bytes` less its guess (wrapping).
fn residuals(bytes: &[u8], width: usize, guess: Guess, floats: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    for i in 0..bytes.len() / width {
        let left = word(bytes, width, i).wrapping_sub(guess_at(bytes, width, i, guess, floats));
        out.extend_from_slice(&left.to_le_bytes()[..width]);
    }
    out
}

/// The inverse of `residuals`.
fn restored(bytes: &[u8], width: usize, guess: Guess, floats: bool) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    for i in 0..bytes.len() / width {
        let whole = word(bytes, width, i).wrapping_add(guess_at(&out, width, i, guess, floats));
        out.extend_from_slice(&whole.to_le_bytes()[..width]);
    }
    out
}

/// `bytes` regrouped by position within each word: all first bytes, then all second bytes, …
fn shuffle(bytes: &[u8], width: usize) -> Vec<u8> {
    let count = bytes.len() / width;
    let mut out = vec![0u8; bytes.len()];
    for b in 0..width {
        for i in 0..count {
            out[b * count + i] = bytes[i * width + b];
        }
    }
    out
}

fn unshuffle(bytes: &[u8], width: usize) -> Vec<u8> {
    let count = bytes.len() / width;
    let mut out = vec![0u8; bytes.len()];
    for b in 0..width {
        for i in 0..count {
            out[i * width + b] = bytes[b * count + i];
        }
    }
    out
}

/// An estimate, in bits, of what a compressor needs for `bytes`: the entropy of each byte
/// position's values, summed. It only picks the guess, which is written with the words: two
/// machines may pick differently and both unpack to the same words.
fn cost(bytes: &[u8], width: usize) -> f64 {
    let count = bytes.len() / width;
    let mut bits = 0.0;
    for b in 0..width {
        let mut seen = [0u32; 256];
        for i in 0..count {
            seen[bytes[i * width + b] as usize] += 1;
        }
        for &n in seen.iter().filter(|&&n| n > 0) {
            bits += f64::from(n) * (count as f64 / f64::from(n)).log2();
        }
    }
    bits
}

/// Writes `bytes`, a whole number of `width`-byte words (`floats`: they are floating-point).
pub(super) fn write_words(w: &mut W, bytes: &[u8], width: usize, floats: bool) {
    let mut best = (NO_GUESS, bytes.to_vec());
    if bytes.len() >= MIN_PREDICTED_BYTES {
        let mut best_cost = cost(bytes, width);
        for guess in GUESSES {
            let candidate = residuals(bytes, width, guess, floats);
            let candidate_cost = cost(&candidate, width);
            if candidate_cost < best_cost {
                best_cost = candidate_cost;
                best = (guess, candidate);
            }
        }
    }
    w.u8(best.0.order * 2 + best.0.stride as u8 - 1);
    w.bytes(&shuffle(&best.1, width));
}

/// Reads `len` bytes of `width`-byte words written by `write_words`.
pub(super) fn read_words(r: &mut R<'_>, len: usize, width: usize, floats: bool) -> Result<Vec<u8>> {
    if len % width != 0 {
        return bad("a typed array is not a whole number of elements");
    }
    let code = r.u8()?;
    if code > 5 {
        return bad("unknown word layout");
    }
    let guess = Guess { order: code / 2, stride: usize::from(code % 2) + 1 };
    r.claim(len / 8)?;
    let plain = unshuffle(r.bytes(len)?, width);
    Ok(if guess.order == 0 { plain } else { restored(&plain, width, guess, floats) })
}
