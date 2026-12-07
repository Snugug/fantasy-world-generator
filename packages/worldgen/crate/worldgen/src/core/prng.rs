//! Port of packages/core/src/prng.ts.

/// `murmurMix32` (returns `h >>> 0`).
fn murmur_mix32(mut h: u32) -> u32 {
    h ^= h >> 16;
    h = h.wrapping_mul(0x85eb_ca6b);
    h ^= h >> 13;
    h = h.wrapping_mul(0xc2b2_ae35);
    h ^= h >> 16;
    h
}

/// `deriveSeed(parentSeed, scopeKey)`. `parent_seed` is taken `>>> 0` (pass `to_uint32(x)` for a
/// non-integer or negative JS number).
pub fn derive_seed(parent_seed: u32, scope_key: &str) -> u32 {
    let mut h = parent_seed ^ 0x9e37_79b9;
    for unit in scope_key.encode_utf16() {
        h = (h ^ unit as u32).wrapping_mul(0x0100_0193);
    }
    murmur_mix32(h)
}

/// The `Prng` that `createPrng` returns. All state arithmetic is mod 2^32, which is what the JS
/// `| 0` / `>>> 0` operations give.
#[derive(Clone, Debug)]
pub struct Prng {
    a: u32,
    b: u32,
    c: u32,
    d: u32,
}

/// `createPrng(seed)`.
pub fn create_prng(seed: u32) -> Prng {
    Prng {
        a: murmur_mix32(seed ^ 0x1f12_3bb5),
        b: murmur_mix32(seed ^ 0x5f35_6495),
        c: murmur_mix32(seed ^ 0x7f4a_7c15),
        d: murmur_mix32(seed ^ 0x9e37_79b9),
    }
}

impl Prng {
    /// `next()`: a double in `[0, 1)`.
    pub fn next(&mut self) -> f64 {
        let t = self.a.wrapping_add(self.b);
        self.a = self.b ^ (self.b >> 9);
        self.b = self.c.wrapping_add(self.c << 3);
        self.c = self.c.rotate_left(21);
        self.d = self.d.wrapping_add(1);
        let res = t.wrapping_add(self.d);
        self.c = self.c.wrapping_add(res);
        res as f64 / 4294967296.0
    }

    /// `range(min, max)`.
    pub fn range(&mut self, min: f64, max: f64) -> f64 {
        min + (max - min) * self.next()
    }

    /// `int(minIncl, maxIncl)`.
    pub fn int(&mut self, min_incl: f64, max_incl: f64) -> f64 {
        min_incl + (self.next() * (max_incl - min_incl + 1.0)).floor()
    }

    /// `pick(items)`: panics on an empty slice (the TS throws).
    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        if items.is_empty() {
            panic!("Cannot pick from an empty array");
        }
        &items[(self.next() * items.len() as f64).floor() as usize]
    }

    /// The index `pick` would choose (same draw), for callers that need the position.
    pub fn pick_index(&mut self, len: usize) -> usize {
        if len == 0 {
            panic!("Cannot pick from an empty array");
        }
        (self.next() * len as f64).floor() as usize
    }
}
