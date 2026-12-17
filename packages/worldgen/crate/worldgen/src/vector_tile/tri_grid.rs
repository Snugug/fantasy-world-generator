//! A grid over a layer's triangles, so each tile visits only the triangles near it instead of every
//! triangle of every polygon it touches.

/// Triangle `t` is filed under every cell its bounding box touches.
pub(super) struct TriangleGrid {
    min: [f64; 2],
    inv_cell: [f64; 2],
    dim: usize,
    /// Cell `c`'s triangles are `ids[offsets[c]..offsets[c + 1]]`, ascending.
    offsets: Vec<u32>,
    ids: Vec<u32>,
    /// Per triangle, the lowest cell column and row its box touches.
    first_cell: Vec<[u16; 2]>,
}

fn bbox(t: &[[f64; 2]; 3]) -> [[f64; 2]; 2] {
    let lo = [t[0][0].min(t[1][0]).min(t[2][0]), t[0][1].min(t[1][1]).min(t[2][1])];
    let hi = [t[0][0].max(t[1][0]).max(t[2][0]), t[0][1].max(t[1][1]).max(t[2][1])];
    [lo, hi]
}

impl TriangleGrid {
    pub fn build(tris: &[[[f64; 2]; 3]]) -> Self {
        let (mut min, mut max) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
        for [lo, hi] in tris.iter().map(bbox) {
            min = [min[0].min(lo[0]), min[1].min(lo[1])];
            max = [max[0].max(hi[0]), max[1].max(hi[1])];
        }
        let dim = ((tris.len() as f64).sqrt() / 2.0).clamp(1.0, 256.0) as usize;
        let span = |k: usize| (max[k] - min[k]).max(1e-12);
        let mut grid = TriangleGrid {
            min,
            inv_cell: [dim as f64 / span(0), dim as f64 / span(1)],
            dim,
            offsets: vec![0; dim * dim + 1],
            ids: Vec::new(),
            first_cell: Vec::with_capacity(tris.len()),
        };
        let ranges: Vec<[[usize; 2]; 2]> = tris.iter().map(|t| grid.cells(bbox(t))).collect();
        for [lo, hi] in &ranges {
            grid.first_cell.push([lo[0] as u16, lo[1] as u16]);
            for row in lo[1]..=hi[1] {
                for col in lo[0]..=hi[0] {
                    grid.offsets[row * dim + col + 1] += 1;
                }
            }
        }
        for c in 0..dim * dim {
            grid.offsets[c + 1] += grid.offsets[c];
        }
        let mut cursor = grid.offsets.clone();
        grid.ids = vec![0; grid.offsets[dim * dim] as usize];
        for (t, [lo, hi]) in ranges.iter().enumerate() {
            for row in lo[1]..=hi[1] {
                for col in lo[0]..=hi[0] {
                    let at = &mut cursor[row * dim + col];
                    grid.ids[*at as usize] = t as u32;
                    *at += 1;
                }
            }
        }
        grid
    }

    /// The columns and rows (inclusive) of the cells a box `[lo, hi]` touches, clamped to the grid.
    fn cells(&self, [lo, hi]: [[f64; 2]; 2]) -> [[usize; 2]; 2] {
        let at = |v: f64, k: usize| (((v - self.min[k]) * self.inv_cell[k]).floor().max(0.0) as usize).min(self.dim - 1);
        [[at(lo[0], 0), at(lo[1], 1)], [at(hi[0], 0), at(hi[1], 1)]]
    }

    /// Calls `f` once with each triangle whose bounding box may touch the box `[lo, hi]`, cell by
    /// cell. A triangle in several cells of the box is visited in the first of them only.
    pub fn for_each_near(&self, lo: [f64; 2], hi: [f64; 2], mut f: impl FnMut(usize)) {
        if self.ids.is_empty() || hi[0] < self.min[0] || hi[1] < self.min[1] {
            return;
        }
        let [q_lo, q_hi] = self.cells([lo, hi]);
        for row in q_lo[1]..=q_hi[1] {
            for col in q_lo[0]..=q_hi[0] {
                let c = row * self.dim + col;
                for &t in &self.ids[self.offsets[c] as usize..self.offsets[c + 1] as usize] {
                    let [t_col, t_row] = self.first_cell[t as usize];
                    if col == (t_col as usize).max(q_lo[0]) && row == (t_row as usize).max(q_lo[1]) {
                        f(t as usize);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{bbox, TriangleGrid};

    /// For random triangles (small and huge) and random boxes, the grid visits every triangle whose
    /// bounding box touches the box exactly once, and no triangle twice.
    #[test]
    fn visits_each_triangle_near_a_box_once() {
        let mut s = 7u64;
        let mut rand = || {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (s >> 11) as f64 / (1u64 << 53) as f64
        };
        let tris: Vec<[[f64; 2]; 3]> = (0..3000)
            .map(|k| {
                let size = if k % 100 == 0 { 0.8 } else { 0.01 };
                let c = [rand(), rand()];
                [0, 1, 2].map(|_| [c[0] + (rand() - 0.5) * size, c[1] + (rand() - 0.5) * size])
            })
            .collect();
        let grid = TriangleGrid::build(&tris);
        for _ in 0..200 {
            let (w, c) = (rand() * 0.3, [rand() * 1.2 - 0.1, rand() * 1.2 - 0.1]);
            let (lo, hi) = ([c[0] - w, c[1] - w], [c[0] + w, c[1] + w]);
            let mut seen = vec![0u32; tris.len()];
            grid.for_each_near(lo, hi, |t| seen[t] += 1);
            for (t, tri) in tris.iter().enumerate() {
                let [tlo, thi] = bbox(tri);
                let touches = thi[0] >= lo[0] && tlo[0] <= hi[0] && thi[1] >= lo[1] && tlo[1] <= hi[1];
                assert!(seen[t] <= 1, "triangle {t} visited {} times", seen[t]);
                assert!(!touches || seen[t] == 1, "triangle {t} touches the box but was not visited");
            }
        }
    }
}
