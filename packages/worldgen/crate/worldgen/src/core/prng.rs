//! Port of packages/core/src/prng.ts.

use fmg_js::imul;

fn murmur_mix32(h: u32) -> u32 {
    let mut h = h as i32;
    h ^= ((h as u32) >> 16) as i32;
    h = h.wrapping_mul(0x85ebca6b_u32 as i32);
    h ^= ((h as u32) >> 13) as i32;
    h = h.wrapping_mul(0xc2b2ae35_u32 as i32);
    h ^= ((h as u32) >> 16) as i32;
    h as u32
}

/// `deriveSeed(parentSeed, scopeKey)`: `scopeKey.charCodeAt` reads UTF-16 code units.
pub fn derive_seed(parent_seed: u32, scope_key: &str) -> u32 {
    let mut h: i32 = (parent_seed ^ 0x9e3779b9) as i32;
    for cu in scope_key.encode_utf16() {
        h = imul((h ^ cu as i32) as f64, 0x01000193 as f64);
    }
    murmur_mix32(h as u32)
}

/// `createPrng(seed)`: sfc32-like generator. `seed` is a JS number; the TS only ever passes a
/// uint32 (`deriveSeed` results), XORed as an int32.
#[derive(Clone, Debug)]
pub struct Prng {
    a: u32,
    b: u32,
    c: u32,
    d: u32,
}

impl Prng {
    pub fn new(seed: u32) -> Prng {
        let s = seed as i32;
        Prng {
            a: murmur_mix32((s ^ 0x1f123bb5) as u32),
            b: murmur_mix32((s ^ 0x5f356495) as u32),
            c: murmur_mix32((s ^ 0x7f4a7c15_u32 as i32) as u32),
            d: murmur_mix32((s ^ 0x9e3779b9_u32 as i32) as u32),
        }
    }

    #[inline]
    pub fn next(&mut self) -> f64 {
        let (a, b, c, d) = (self.a, self.b, self.c, self.d);
        let t = a.wrapping_add(b);
        self.a = b ^ (b >> 9);
        self.b = c.wrapping_add(c << 3);
        let c2 = (c << 21) | (c >> 11);
        self.d = d.wrapping_add(1);
        let res = t.wrapping_add(self.d);
        self.c = c2.wrapping_add(res);
        res as f64 / 4294967296.0
    }

    #[inline]
    pub fn range(&mut self, min: f64, max: f64) -> f64 {
        min + (max - min) * self.next()
    }

    #[inline]
    pub fn int(&mut self, min_incl: f64, max_incl: f64) -> f64 {
        min_incl + (self.next() * (max_incl - min_incl + 1.0)).floor()
    }

    /// `pick(items)`: index of the picked item (panics on an empty slice, as the TS throws).
    #[inline]
    pub fn pick_index(&mut self, len: usize) -> usize {
        if len == 0 {
            panic!("Cannot pick from an empty array");
        }
        (self.next() * len as f64).floor() as usize
    }

    #[inline]
    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        let i = self.pick_index(items.len());
        &items[i]
    }
}

/// `createPrng(seed)`.
pub fn create_prng(seed: u32) -> Prng {
    Prng::new(seed)
}
