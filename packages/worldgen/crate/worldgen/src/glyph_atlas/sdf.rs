//! Signed distance field of a rasterised text glyph: the squared Euclidean distance transform
//! (Felzenszwalb and Huttenlocher) of its coverage, outside and inside, encoded to 8 bits.

use super::ink::InkBox;
use super::jsmath::texel;
use super::RenderedGlyph;

/// Squared distance standing for "nowhere near".
const FAR: f64 = 1e10;

/// How a text glyph's coverage becomes distance bytes.
#[derive(Clone, Copy, Debug)]
pub struct SdfSpec {
    /// Empty texels added round the glyph's ink box on every side.
    pub buffer: usize,
    /// Distance, in texels, spanned by the full byte range.
    pub radius: f64,
    /// Share of the byte range lying outside the glyph's edge.
    pub cutoff: f64,
}

/// Turns glyph coverage into distance bytes, reusing its working grids from glyph to glyph.
pub struct SdfEncoder {
    spec: SdfSpec,
    outer: Vec<f64>,
    inner: Vec<f64>,
    f: Vec<f64>,
    z: Vec<f64>,
    v: Vec<u16>,
}

/// One pass of the distance transform along the `length` grid cells `offset`, `offset + stride`, ...
fn transform_line(grid: &mut [f64], offset: usize, stride: usize, length: usize, f: &mut [f64], v: &mut [u16], z: &mut [f64]) {
    v[0] = 0;
    z[0] = f64::NEG_INFINITY;
    z[1] = f64::INFINITY;
    f[0] = grid[offset];
    let mut k = 0;
    for q in 1..length {
        let fq = grid[offset + q * stride];
        f[q] = fq;
        let q2 = (q * q) as f64;
        let intersection = |r: usize, f: &[f64]| (fq - f[r] + q2 - (r * r) as f64) / (2 * (q - r)) as f64;
        let mut s = intersection(v[k] as usize, f);
        while s <= z[k] {
            k -= 1;
            s = intersection(v[k] as usize, f);
        }
        k += 1;
        v[k] = q as u16;
        z[k] = s;
        z[k + 1] = f64::INFINITY;
    }
    let mut j = 0;
    for q in 0..length {
        while z[j + 1] < q as f64 {
            j += 1;
        }
        let r = v[j] as usize;
        let dq = q as f64 - r as f64;
        grid[offset + q * stride] = f[r] + dq * dq;
    }
}

/// The part of a `row_stride`-wide grid to transform: `w` by `h` cells from `(x0, y0)`.
struct Window {
    x0: usize,
    y0: usize,
    w: usize,
    h: usize,
    row_stride: usize,
}

impl SdfEncoder {
    /// An encoder for glyphs whose padded bitmap is at most `max_dim` texels on a side.
    pub fn new(spec: SdfSpec, max_dim: usize) -> Self {
        Self {
            spec,
            outer: vec![0.0; max_dim * max_dim],
            inner: vec![0.0; max_dim * max_dim],
            f: vec![0.0; max_dim],
            z: vec![0.0; max_dim + 1],
            v: vec![0; max_dim],
        }
    }

    /// Seeds the outside and inside grids of a `width`-wide padded bitmap from the alpha channel
    /// of `rgba` (`glyph_w` by `glyph_h` pixels): partly covered pixels sit a fraction of a texel
    /// from the edge.
    fn seed(&mut self, rgba: &[u8], width: usize, height: usize, glyph_w: usize, glyph_h: usize) {
        let total = width * height;
        self.outer[..total].fill(FAR);
        self.inner[..total].fill(0.0);
        for y in 0..glyph_h {
            for x in 0..glyph_w {
                let a = rgba[(y * glyph_w + x) * 4 + 3] as f64 / 255.0;
                if a == 0.0 {
                    continue;
                }
                let idx = (y + self.spec.buffer) * width + x + self.spec.buffer;
                let d = 0.5 - a;
                (self.outer[idx], self.inner[idx]) = if a == 1.0 {
                    (0.0, FAR)
                } else {
                    (if d > 0.0 { d * d } else { 0.0 }, if d < 0.0 { d * d } else { 0.0 })
                };
            }
        }
    }

    fn transform(grid: &mut [f64], win: &Window, f: &mut [f64], v: &mut [u16], z: &mut [f64]) {
        for x in win.x0..win.x0 + win.w {
            transform_line(grid, win.y0 * win.row_stride + x, win.row_stride, win.h, f, v, z);
        }
        for y in win.y0..win.y0 + win.h {
            transform_line(grid, y * win.row_stride + win.x0, 1, win.w, f, v, z);
        }
    }

    /// The distance bytes of a glyph drawn as `rgba` (`glyph_w` by `glyph_h` pixels, coverage in
    /// the alpha channel): one byte per texel of the bitmap padded by the spec's buffer.
    fn encode(&mut self, rgba: &[u8], glyph_w: usize, glyph_h: usize) -> Vec<u8> {
        let SdfSpec { buffer, radius, cutoff } = self.spec;
        let (width, height) = (glyph_w + 2 * buffer, glyph_h + 2 * buffer);
        self.seed(rgba, width, height, glyph_w, glyph_h);
        let whole = Window { x0: 0, y0: 0, w: width, h: height, row_stride: width };
        Self::transform(&mut self.outer, &whole, &mut self.f, &mut self.v, &mut self.z);
        let pad = buffer.saturating_sub(1);
        let ink = Window {
            x0: pad,
            y0: pad,
            w: (width - pad).min(glyph_w + 2),
            h: (height - pad).min(glyph_h + 2),
            row_stride: width,
        };
        Self::transform(&mut self.inner, &ink, &mut self.f, &mut self.v, &mut self.z);
        (0..width * height)
            .map(|i| {
                let signed = self.outer[i].sqrt() - self.inner[i].sqrt();
                texel(255.0 - 255.0 * (signed / radius + cutoff))
            })
            .collect()
    }

    /// The glyph of a character whose ink fills `ink`, drawn as `rgba` (`ink.width` by
    /// `ink.height` pixels; not read when the box is empty).
    pub fn glyph(&mut self, ink: &InkBox, rgba: &[u8]) -> RenderedGlyph {
        let (width, height) = (ink.width + 2 * self.spec.buffer, ink.height + 2 * self.spec.buffer);
        let data = if ink.is_empty() { vec![0; width * height] } else { self.encode(rgba, ink.width, ink.height) };
        RenderedGlyph { data, width, height, left: ink.left, top: ink.top, advance: ink.advance }
    }
}
