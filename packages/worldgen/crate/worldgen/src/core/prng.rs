//! Port of packages/core/src/prng.ts.

fn murmur_mix32(h: u32) -> u32 {
    let mut h = h;
    h ^= h >> 16;
    h = h.wrapping_mul(0x85ebca6b);
    h ^= h >> 13;
    h = h.wrapping_mul(0xc2b2ae35);
    h ^= h >> 16;
    h
}

/// `deriveSeed(parentSeed, scopeKey)`; `charCodeAt` reads UTF-16 code units.
pub fn derive_seed(parent_seed: u32, scope_key: &str) -> u32 {
    let mut h: u32 = parent_seed ^ 0x9e3779b9;
    for c in scope_key.encode_utf16() {
        h = (h ^ c as u32).wrapping_mul(0x01000193);
    }
    murmur_mix32(h)
}

/// The generator returned by `createPrng` (sfc32-style state of four 32-bit words).
#[derive(Clone, Debug)]
pub struct Prng {
    a: u32,
    b: u32,
    c: u32,
    d: u32,
}

/// `createPrng(seed)`: `seed` is used through `seed ^ k`, i.e. as an int32/uint32 bit pattern.
pub fn create_prng(seed: u32) -> Prng {
    Prng {
        a: murmur_mix32(seed ^ 0x1f123bb5),
        b: murmur_mix32(seed ^ 0x5f356495),
        c: murmur_mix32(seed ^ 0x7f4a7c15),
        d: murmur_mix32(seed ^ 0x9e3779b9),
    }
}

impl Prng {
    pub fn next(&mut self) -> f64 {
        let t = self.a.wrapping_add(self.b);
        self.a = self.b ^ (self.b >> 9);
        self.b = self.c.wrapping_add(self.c << 3);
        self.c = (self.c << 21) | (self.c >> 11);
        self.d = self.d.wrapping_add(1);
        let res = t.wrapping_add(self.d);
        self.c = self.c.wrapping_add(res);
        res as f64 / 4294967296.0
    }

    pub fn range(&mut self, min: f64, max: f64) -> f64 {
        min + (max - min) * self.next()
    }

    pub fn int(&mut self, min_incl: f64, max_incl: f64) -> f64 {
        min_incl + (self.next() * (max_incl - min_incl + 1.0)).floor()
    }

    /// Panics on an empty slice (the TS throws).
    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        if items.is_empty() {
            panic!("Cannot pick from an empty array");
        }
        &items[(self.next() * items.len() as f64).floor() as usize]
    }
}
