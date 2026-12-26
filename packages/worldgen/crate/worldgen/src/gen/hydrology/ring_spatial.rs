//! Exact O(1)-amortized spatial point-in-polygon accelerator:
//! CSR horizontal Y-strip edge indexing (100% bit-exact ray-cast parity over only edges crossing `lat`),
//! re-exporting `GridParityRing` and `collect_covered_grid_cells_f32`.

pub use super::ring_grid_parity::{collect_covered_grid_cells_f32, GridParityRing};

/// CSR horizontal-strip edge index for exact even-odd point-in-polygon tests over one or more rings.
#[derive(Clone, Debug)]
pub struct YStripRing {
    pub bb: [f64; 4],
    inv_sy: f64,
    strip_count: usize,
    offsets: Vec<u32>,
    /// Each edge is `[xi, yi, xj, yj]` with `yi != yj`.
    edges: Vec<[f64; 4]>,
}

impl YStripRing {
    pub fn empty() -> Self {
        Self {
            bb: [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY],
            inv_sy: 0.0,
            strip_count: 0,
            offsets: Vec::new(),
            edges: Vec::new(),
        }
    }

    pub fn from_f64_rings(rings: &[Vec<[f64; 2]>]) -> Self {
        let total: usize = rings.iter().filter(|r| r.len() >= 3).map(|r| r.len()).sum();
        if total < 3 {
            return Self::empty();
        }
        Self::from_edge_iter(
            total,
            rings.iter().filter(|r| r.len() >= 3).flat_map(|ring| {
                ring.iter().enumerate().map(move |(i, &a)| {
                    let b = ring[(i + 1) % ring.len()];
                    [a[0], a[1], b[0], b[1]]
                })
            }),
        )
    }

    pub fn from_f32_flat(flat: &[f32]) -> Self {
        let n = flat.len() >> 1;
        if n < 3 {
            return Self::empty();
        }
        Self::from_edge_iter(
            n,
            (0..n).map(|i| {
                let j = if i + 1 < n { i + 1 } else { 0 };
                [
                    flat[i * 2] as f64,
                    flat[i * 2 + 1] as f64,
                    flat[j * 2] as f64,
                    flat[j * 2 + 1] as f64,
                ]
            }),
        )
    }

    fn from_edge_iter<I>(hint_edges: usize, iter: I) -> Self
    where
        I: Iterator<Item = [f64; 4]>,
    {
        let mut raw: Vec<[f64; 4]> = Vec::with_capacity(hint_edges);
        let mut bb = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        for e in iter {
            bb[0] = bb[0].min(e[0]).min(e[2]);
            bb[1] = bb[1].min(e[1]).min(e[3]);
            bb[2] = bb[2].max(e[0]).max(e[2]);
            bb[3] = bb[3].max(e[1]).max(e[3]);
            if e[1] != e[3] {
                raw.push(e);
            }
        }
        if raw.is_empty() || !bb[0].is_finite() {
            return Self::empty();
        }
        let span_y = bb[3] - bb[1];
        // Strips only decide which edges a test looks at, never its answer: fine enough that a
        // continent's coastline is a few dozen edges a strip, not hundreds.
        let strip_count = if raw.len() <= 24 || span_y <= 1e-12 {
            1
        } else {
            (raw.len() / 6).clamp(16, 2048)
        };
        let inv_sy = if strip_count == 1 { 0.0 } else { strip_count as f64 / span_y };

        let counts = count_edges_per_strip(&raw, bb[1], inv_sy, strip_count);

        let mut offsets = Vec::with_capacity(strip_count + 1);
        let mut acc = 0u32;
        offsets.push(0);
        for &c in &counts {
            acc += c;
            offsets.push(acc);
        }

        let mut edges = bucket_edges_by_strip(raw, &offsets, bb[1], inv_sy, strip_count);

        // Sort each strip by max(xi, xj) descending so ray-cast queries break early once max_x < lon.
        for s in 0..strip_count {
            let a = offsets[s] as usize;
            let b = offsets[s + 1] as usize;
            if b - a > 1 {
                edges[a..b].sort_unstable_by(|u, v| {
                    let mu = if u[0] > u[2] { u[0] } else { u[2] };
                    let mv = if v[0] > v[2] { v[0] } else { v[2] };
                    mv.total_cmp(&mu)
                });
            }
        }

        Self { bb, inv_sy, strip_count, offsets, edges }
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.strip_count == 0
    }

    /// Whether any edge's bounding box overlaps the box from `lo` to `hi`.
    pub fn any_edge_near_box(&self, lo: [f64; 2], hi: [f64; 2]) -> bool {
        if self.strip_count == 0 || hi[0] < self.bb[0] || lo[0] > self.bb[2] || hi[1] < self.bb[1] || lo[1] > self.bb[3] {
            return false;
        }
        let strip = |lat: f64| (((lat - self.bb[1]) * self.inv_sy).floor() as isize).clamp(0, (self.strip_count - 1) as isize) as usize;
        let (s0, s1) = if self.strip_count == 1 { (0, 0) } else { (strip(lo[1]), strip(hi[1])) };
        self.edges[self.offsets[s0] as usize..self.offsets[s1 + 1] as usize].iter().any(|e| {
            e[0].max(e[2]) >= lo[0] && e[0].min(e[2]) <= hi[0] && e[1].max(e[3]) >= lo[1] && e[1].min(e[3]) <= hi[1]
        })
    }

    /// Exact even-odd ray-cast test (identical to scanning all ring edges).
    #[inline]
    pub fn contains(&self, lon: f64, lat: f64) -> bool {
        if self.strip_count == 0
            || lon < self.bb[0]
            || lon > self.bb[2]
            || lat < self.bb[1]
            || lat > self.bb[3]
        {
            return false;
        }
        let sy = if self.strip_count == 1 {
            0
        } else {
            (((lat - self.bb[1]) * self.inv_sy).floor() as isize).clamp(0, (self.strip_count - 1) as isize) as usize
        };
        let s = self.offsets[sy] as usize;
        let e = self.offsets[sy + 1] as usize;
        let mut inside = false;
        for edge in &self.edges[s..e] {
            let xi = edge[0];
            let xj = edge[2];
            let max_x = if xi > xj { xi } else { xj };
            if max_x < lon {
                break;
            }
            let yi = edge[1];
            let yj = edge[3];
            if (yi > lat) != (yj > lat) {
                let min_x = if xi < xj { xi } else { xj };
                if lon < min_x - 1e-12 || lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi {
                    inside = !inside;
                }
            }
        }
        inside
    }
}

/// How many of the `raw` edges overlap each of the `strip_count` horizontal strips that start
/// at latitude `min_y` and are `1 / inv_sy` tall.
fn count_edges_per_strip(raw: &[[f64; 4]], min_y: f64, inv_sy: f64, strip_count: usize) -> Vec<u32> {
    let mut counts = vec![0u32; strip_count];
    if strip_count == 1 {
        counts[0] = raw.len() as u32;
    } else {
        let max_s = (strip_count - 1) as isize;
        for e in raw {
            let y_lo = e[1].min(e[3]);
            let y_hi = e[1].max(e[3]);
            let s0 = (((y_lo - min_y) * inv_sy).floor() as isize).clamp(0, max_s) as usize;
            let s1 = (((y_hi - min_y) * inv_sy).floor() as isize).clamp(0, max_s) as usize;
            for c in &mut counts[s0..=s1] {
                *c += 1;
            }
        }
    }
    counts
}

/// Copies each of the `raw` edges into every strip it overlaps; strip `s` occupies
/// `offsets[s]..offsets[s + 1]` of the result.
fn bucket_edges_by_strip(raw: Vec<[f64; 4]>, offsets: &[u32], min_y: f64, inv_sy: f64, strip_count: usize) -> Vec<[f64; 4]> {
    let acc = offsets[strip_count];
    let mut edges = vec![[0.0_f64; 4]; acc as usize];
    let mut cursor = offsets[..strip_count].to_vec();
    if strip_count == 1 {
        edges.copy_from_slice(&raw);
    } else {
        let max_s = (strip_count - 1) as isize;
        for e in raw {
            let y_lo = e[1].min(e[3]);
            let y_hi = e[1].max(e[3]);
            let s0 = (((y_lo - min_y) * inv_sy).floor() as isize).clamp(0, max_s) as usize;
            let s1 = (((y_hi - min_y) * inv_sy).floor() as isize).clamp(0, max_s) as usize;
            for next in cursor.iter_mut().take(s1 + 1).skip(s0) {
                edges[*next as usize] = e;
                *next += 1;
            }
        }
    }
    edges
}
