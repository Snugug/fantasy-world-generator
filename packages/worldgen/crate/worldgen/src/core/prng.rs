//! Port of packages/core/src/prng.ts.

use fmg_js::imul;

fn murmur_mix32(mut h: u32) -> u32 {
    h ^= h >> 16;
    h = imul(h as f64, 0x85ebca6bu32 as f64) as u32;
    h ^= h >> 13;
    h = imul(h as f64, 0xc2b2ae35u32 as f64) as u32;
    h ^= h >> 16;
    h
}

/// `deriveSeed(parentSeed, scopeKey)`. `scopeKey.charCodeAt` reads UTF-16 code units.
pub fn derive_seed(parent_seed: f64, scope_key: &str) -> u32 {
    let mut h: u32 = fmg_js::to_uint32(parent_seed) ^ 0x9e3779b9;
    for cu in scope_key.encode_utf16() {
        h = imul((h ^ cu as u32) as i32 as f64, 0x01000193 as f64) as u32;
    }
    murmur_mix32(h)
}

/// `Prng` as `createPrng` makes it (xoshiro-style sfc32 variant).
#[derive(Clone, Debug)]
pub struct Prng {
    a: u32,
    b: u32,
    c: u32,
    d: u32,
}

/// `createPrng(seed)`; `seed ^ k` works on `ToInt32(seed)`.
pub fn create_prng(seed: f64) -> Prng {
    let s = fmg_js::to_int32(seed) as u32;
    Prng {
        a: murmur_mix32(s ^ 0x1f123bb5),
        b: murmur_mix32(s ^ 0x5f356495),
        c: murmur_mix32(s ^ 0x7f4a7c15),
        d: murmur_mix32(s ^ 0x9e3779b9),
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

    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        assert!(!items.is_empty(), "Cannot pick from an empty array");
        &items[(self.next() * items.len() as f64).floor() as usize]
    }
}
