//! Prng (`Prng`, `derive_seed`, `create_prng`) for core.


/// `murmurMix32`.
fn murmur_mix32(h: u32) -> u32 {
    let mut h = h;
    h ^= h >> 16;
    h = h.wrapping_mul(0x85ebca6b); // Math.imul: low 32 bits of the product
    h ^= h >> 13;
    h = h.wrapping_mul(0xc2b2ae35);
    h ^= h >> 16;
    h
}

/// `deriveSeed(parentSeed, scopeKey)`. `scopeKey.charCodeAt(i)` walks UTF-16 code units.
pub fn derive_seed(parent_seed: f64, scope_key: &str) -> u32 {
    let mut h: i32 = ((parent_seed as i64 as u32) ^ 0x9e3779b9) as i32;
    for cu in scope_key.encode_utf16() {
        h = (h ^ cu as i32).wrapping_mul(0x01000193);
    }
    murmur_mix32(h as u32)
}

/// The generator returned by `createPrng`.
#[derive(Clone, Debug)]
pub struct Prng {
    a: u32,
    b: u32,
    c: u32,
    d: u32,
}

/// `createPrng(seed)`.
pub fn create_prng(seed: u32) -> Prng {
    // `seed ^ k` is an int32 in JS; murmurMix32 only looks at its bits.
    Prng {
        a: murmur_mix32(seed ^ 0x1f123bb5),
        b: murmur_mix32(seed ^ 0x5f356495),
        c: murmur_mix32(seed ^ 0x7f4a7c15),
        d: murmur_mix32(seed ^ 0x9e3779b9),
    }
}

impl Prng {
    /// The next number, in `[0, 1)`: all state words are uint32/int32 bit patterns; the arithmetic
    /// wraps exactly as the JS `| 0` / `>>> 0` chain does.
    #[inline]
    pub fn next_unit(&mut self) -> f64 {
        let (a, b, c, d) = (self.a, self.b, self.c, self.d);
        let t = a.wrapping_add(b);
        let na = b ^ (b >> 9);
        let nb = c.wrapping_add(c << 3);
        let mut nc = c.rotate_right(11);
        let nd = d.wrapping_add(1);
        let res = t.wrapping_add(nd);
        nc = nc.wrapping_add(res);
        self.a = na;
        self.b = nb;
        self.c = nc;
        self.d = nd;
        res as f64 / 4294967296.0
    }

    /// `range(min, max)`.
    #[inline]
    pub fn range(&mut self, min: f64, max: f64) -> f64 {
        min + (max - min) * self.next_unit()
    }

    /// `int(minIncl, maxIncl)`.
    #[inline]
    pub fn int(&mut self, min_incl: f64, max_incl: f64) -> f64 {
        min_incl + (self.next_unit() * (max_incl - min_incl + 1.0)).floor()
    }

    /// `pick(items)`: index `Math.floor(next() * items.length)`. Throws (panics) on an empty array.
    #[inline]
    pub fn pick_index(&mut self, len: usize) -> usize {
        if len == 0 {
            panic!("Cannot pick from an empty array");
        }
        (self.next_unit() * len as f64).floor() as usize
    }

    /// `pick(items)`.
    #[inline]
    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        let i = self.pick_index(items.len());
        &items[i]
    }
}
