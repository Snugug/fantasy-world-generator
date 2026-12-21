//! Flat CSR uniform grid over normalized Mercator cell coordinates mirroring
//! `MercatorPointGrid` in `packages/tiles/src/spatial-index/mercator-point-grid.ts`.

#[inline]
fn clamp_grid_idx(v: f64, max_idx: usize) -> usize {
    if v <= 0.0 {
        0
    } else {
        let i = v.floor() as isize;
        i.clamp(0, max_idx as isize) as usize
    }
}

fn build_csr_buckets(
    xs: &[f64],
    ys: &[f64],
    min_x: f64,
    min_y: f64,
    inv_cell_w: f64,
    inv_cell_h: f64,
    grid_n: usize,
) -> (Vec<u32>, Vec<u32>) {
    let n = xs.len();
    let max_idx = grid_n - 1;
    let bucket_count = grid_n * grid_n;
    let mut counts = vec![0u32; bucket_count];
    let mut bucket_of = Vec::with_capacity(n);
    for i in 0..n {
        let cx = clamp_grid_idx((xs[i] - min_x) * inv_cell_w, max_idx);
        let cy = clamp_grid_idx((ys[i] - min_y) * inv_cell_h, max_idx);
        let b = cy * grid_n + cx;
        bucket_of.push(b as u32);
        counts[b] += 1;
    }
    let mut offsets = vec![0u32; bucket_count + 1];
    for b in 0..bucket_count {
        offsets[b + 1] = offsets[b] + counts[b];
    }
    let mut cursor = offsets[..bucket_count].to_vec();
    let mut ids = vec![0u32; n];
    for (i, &b) in bucket_of.iter().enumerate() {
        let slot = cursor[b as usize] as usize;
        ids[slot] = i as u32;
        cursor[b as usize] += 1;
    }
    (offsets, ids)
}

/// Uniform-grid index over normalized Mercator coordinates for radius queries.
pub struct MercatorPointGrid {
    xs: Vec<f64>,
    ys: Vec<f64>,
    min_x: f64,
    min_y: f64,
    inv_cell_w: f64,
    inv_cell_h: f64,
    grid_n: usize,
    offsets: Vec<u32>,
    ids: Vec<u32>,
}

impl MercatorPointGrid {
    pub fn build(xs: Vec<f64>, ys: Vec<f64>) -> Self {
        let n = xs.len();
        if n == 0 {
            return Self {
                xs,
                ys,
                min_x: 0.0,
                min_y: 0.0,
                inv_cell_w: 1.0,
                inv_cell_h: 1.0,
                grid_n: 1,
                offsets: vec![0, 0],
                ids: Vec::new(),
            };
        }
        let (mut min_x, mut min_y, mut max_x, mut max_y) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for (&x, &y) in xs.iter().zip(ys.iter()) {
            if x < min_x { min_x = x; }
            if y < min_y { min_y = y; }
            if x > max_x { max_x = x; }
            if y > max_y { max_y = y; }
        }
        let grid_n = (((n as f64) / 4.0).sqrt().round() as usize).clamp(1, 128);
        let span_x = (max_x - min_x).max(1e-9);
        let span_y = (max_y - min_y).max(1e-9);
        let inv_cell_w = (grid_n as f64) / span_x;
        let inv_cell_h = (grid_n as f64) / span_y;
        let (offsets, ids) = build_csr_buckets(&xs, &ys, min_x, min_y, inv_cell_w, inv_cell_h, grid_n);
        Self { xs, ys, min_x, min_y, inv_cell_w, inv_cell_h, grid_n, offsets, ids }
    }

    #[inline]
    pub fn coords(&self, cid: usize) -> (f64, f64) {
        (self.xs[cid], self.ys[cid])
    }

    /// Visits every point index within Euclidean distance `radius` of `(qx, qy)` with its squared distance.
    pub fn for_each_within(&self, qx: f64, qy: f64, radius: f64, mut f: impl FnMut(usize, f64)) -> usize {
        if self.xs.is_empty() || radius < 0.0 {
            return 0;
        }
        let max_idx = self.grid_n - 1;
        let cx0 = clamp_grid_idx((qx - radius - self.min_x) * self.inv_cell_w, max_idx);
        let cx1 = clamp_grid_idx((qx + radius - self.min_x) * self.inv_cell_w, max_idx);
        let cy0 = clamp_grid_idx((qy - radius - self.min_y) * self.inv_cell_h, max_idx);
        let cy1 = clamp_grid_idx((qy + radius - self.min_y) * self.inv_cell_h, max_idx);
        let r2 = radius * radius;
        let mut count = 0usize;
        for cy in cy0..=cy1 {
            let row = cy * self.grid_n;
            for cx in cx0..=cx1 {
                let start = self.offsets[row + cx] as usize;
                let end = self.offsets[row + cx + 1] as usize;
                for &raw_id in &self.ids[start..end] {
                    let id = raw_id as usize;
                    let dx = self.xs[id] - qx;
                    let dy = self.ys[id] - qy;
                    let d2 = dx * dx + dy * dy;
                    if d2 <= r2 {
                        f(id, d2);
                        count += 1;
                    }
                }
            }
        }
        count
    }
}
