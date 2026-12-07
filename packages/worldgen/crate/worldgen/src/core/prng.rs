//! Port of packages/core/src/prng.ts.
//!
//! The TS `Prng` is an interface implemented by closures over four 32-bit words; here it is a struct
//! holding the words (as `u32` bit patterns: every operation of `next` is a 32-bit integer
//! operation, so the bits are the same as the JS `| 0` / `>>> 0` values).

/// `Prng` (the object `createPrng` returns).
#[derive(Clone, Debug)]
pub struct Prng {
    a: u32,
    b: u32,
    c: u32,
    d: u32,
}

fn murmur_mix32(mut h: u32) -> u32 {
    h ^= h >> 16;
    h = h.wrapping_mul(0x85eb_ca6b);
    h ^= h >> 13;
    h = h.wrapping_mul(0xc2b2_ae35);
    h ^= h >> 16;
    h
}

/// `deriveSeed(parentSeed, scopeKey)`; `scopeKey` is iterated by UTF-16 code unit (`charCodeAt`).
pub fn derive_seed(parent_seed: f64, scope_key: &str) -> u32 {
    let mut h = fmg_js::to_uint32(parent_seed) ^ 0x9e37_79b9;
    for cu in scope_key.encode_utf16() {
        h = (h ^ cu as u32).wrapping_mul(0x0100_0193);
    }
    murmur_mix32(h)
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

    /// The index `pick(items)` reads (`Math.floor(next() * items.length)`). Panics on an empty array,
    /// as the TS throws.
    pub fn pick_index(&mut self, len: usize) -> usize {
        if len == 0 {
            panic!("Cannot pick from an empty array");
        }
        (self.next() * len as f64).floor() as usize
    }

    /// `pick(items)`.
    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        let i = self.pick_index(items.len());
        &items[i]
    }
}
