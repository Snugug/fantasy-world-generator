//! Port of packages/generator/src/noise.ts.

use crate::core::create_prng;

const GRADS: [[f64; 2]; 8] = [[1.0, 1.0], [-1.0, 1.0], [1.0, -1.0], [-1.0, -1.0], [1.0, 0.0], [-1.0, 0.0], [0.0, 1.0], [0.0, -1.0]];

#[inline]
fn fade(t: f64) -> f64 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

#[inline]
fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// `createNoise2D(seed)`: `{ noise2D, fbm, ridge }`.
#[derive(Clone, Debug)]
pub struct Noise2D {
    perm: [u8; 512],
}

/// `createNoise2D(seed)`.
pub fn create_noise_2d(seed: u32) -> Noise2D {
    let mut rng = create_prng(seed);
    let mut perm = [0u8; 512];
    let mut p = [0u8; 256];
    for (i, v) in p.iter_mut().enumerate() {
        *v = i as u8;
    }
    for i in (1..=255usize).rev() {
        let j = rng.int(0.0, i as f64) as usize;
        p.swap(i, j);
    }
    for i in 0..512 {
        perm[i] = p[i & 255];
    }
    Noise2D { perm }
}

impl Noise2D {
    #[inline]
    pub fn noise_2d(&self, x: f64, y: f64) -> f64 {
        let fx = x.floor();
        let fy = y.floor();
        let xi = (fmg_js::to_int32(fx) & 255) as usize;
        let yi = (fmg_js::to_int32(fy) & 255) as usize;
        let xf = x - fx;
        let yf = y - fy;
        let u = fade(xf);
        let v = fade(yf);
        let perm = &self.perm;

        let g00 = GRADS[(perm[xi + perm[yi] as usize] & 7) as usize];
        let g10 = GRADS[(perm[xi + 1 + perm[yi] as usize] & 7) as usize];
        let g01 = GRADS[(perm[xi + perm[yi + 1] as usize] & 7) as usize];
        let g11 = GRADS[(perm[xi + 1 + perm[yi + 1] as usize] & 7) as usize];

        let n00 = g00[0] * xf + g00[1] * yf;
        let n10 = g10[0] * (xf - 1.0) + g10[1] * yf;
        let n01 = g01[0] * xf + g01[1] * (yf - 1.0);
        let n11 = g11[0] * (xf - 1.0) + g11[1] * (yf - 1.0);

        lerp(lerp(n00, n10, u), lerp(n01, n11, u), v)
    }

    /// `fbm(x, y, octaves = 5)`.
    pub fn fbm(&self, x: f64, y: f64, octaves: u32) -> f64 {
        let mut sum = 0.0;
        let mut amp = 0.5;
        let mut freq = 1.0;
        let mut norm = 0.0;
        for _ in 0..octaves {
            sum += amp * self.noise_2d(x * freq, y * freq);
            norm += amp;
            amp *= 0.5;
            freq *= 2.03;
        }
        sum / norm
    }

    /// `ridge(x, y, octaves = 4)`.
    pub fn ridge(&self, x: f64, y: f64, octaves: u32) -> f64 {
        let mut sum = 0.0;
        let mut amp = 0.5;
        let mut freq = 1.0;
        let mut norm = 0.0;
        for _ in 0..octaves {
            let n = 1.0 - self.noise_2d(x * freq, y * freq).abs();
            sum += amp * n * n;
            norm += amp;
            amp *= 0.5;
            freq *= 2.07;
        }
        sum / norm
    }
}
