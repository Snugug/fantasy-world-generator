//! The class keeps the mesh and meta by reference and owns its `rng` (the TS shares the one `Prng`
//! object between `generateTopology`, the generator and `runTemplateScript`; Rust reaches it as
//! `gen.rng`). The method bodies live in the files mirroring the TS part files, as further `impl`
//! blocks.

use super::get_blob_power::{clamp, get_blob_power, get_line_power, GRID_DIM};
use crate::core::{derive_seed, lon_lat_to_mercator_normalized, MeshGraph, Prng, WorldMeta};
use crate::gen::mesh::{
    format_id_of, invert_sheet_uv_transform, landmass_orientation, relative_sheet_rotation, sheet_flip_x,
    sheet_flip_y, sheet_spans,
};
use crate::gen::noise::{create_noise_2d, Noise2D};

/// `'x' | 'y' | 'xy'`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InvertAxes {
    X,
    Y,
    XY,
}

/// `'all' | 'land' | 'ocean'`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModifyTarget {
    All,
    Land,
    Ocean,
}

/// `'vertical' | 'horizontal'`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StraitDirection {
    Vertical,
    Horizontal,
}

/// `'W' | 'E' | 'N' | 'S'`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnchorEdge {
    W,
    E,
    N,
    S,
}

pub struct HeightmapGenerator<'m> {
    pub h: Vec<f32>,
    pub raw_nx: Vec<f32>,
    pub raw_ny: Vec<f32>,
    pub mesh: &'m MeshGraph,
    pub meta: &'m WorldMeta,
    pub rng: Prng,
    pub blob_power: f64,
    pub line_power: f64,
    pub span_x: f64,
    pub span_y: f64,
    pub grid_hints: Vec<i32>,
    pub change: Vec<f32>,
    pub stamp: Vec<u32>,
    run_id: u32,
    pub flip_x: bool,
    pub flip_y: bool,
    pub has_data: bool,
    pub warp_noise: Noise2D,
    pub island_land_cells: Vec<usize>,
    pub island_moat_cells: Vec<usize>,
    pub strait_channel_cells: Vec<usize>,
}

/// Each cell's position on the unrotated sheet, in the unit square: the mesh's canonical
/// coordinates, or the cell's Mercator position within the world bounds.
fn raw_sheet_coordinates(mesh: &MeshGraph, meta: &WorldMeta) -> (Vec<f32>, Vec<f32>) {
    let n = mesh.cell_count as usize;
    let mut raw_nx = vec![0f32; n];
    let mut raw_ny = vec![0f32; n];

    match (&mesh.canonical_cell_u, &mesh.canonical_cell_v) {
        (Some(cu), Some(cv)) if cu.len() == n && cv.len() == n => {
            raw_nx.copy_from_slice(cu);
            raw_ny.copy_from_slice(cv);
        }
        _ => {
            let b = &meta.bounds;
            let [nx_min, ny_south] = lon_lat_to_mercator_normalized(b.min_lon, b.min_lat);
            let [nx_max, ny_north] = lon_lat_to_mercator_normalized(b.max_lon, b.max_lat);
            let span_nx = if (nx_max - nx_min).abs() > 1e-9 { nx_max - nx_min } else { 1e-9 };
            let span_ny = if (ny_north - ny_south).abs() > 1e-9 { ny_north - ny_south } else { -1e-9 };
            let rot = relative_sheet_rotation(meta);
            let flip_x = sheet_flip_x(meta);
            let flip_y = sheet_flip_y(meta);
            for c in 0..n {
                let [nx, ny] = lon_lat_to_mercator_normalized(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
                let su = clamp((nx - nx_min) / span_nx, 0.0, 1.0);
                let sv = clamp((ny - ny_south) / span_ny, 0.0, 1.0);
                let [u, v] = invert_sheet_uv_transform(su, sv, rot, flip_x, flip_y);
                raw_nx[c] = u as f32;
                raw_ny[c] = v as f32;
            }
        }
    }
    (raw_nx, raw_ny)
}

/// A cell to start a nearest-cell walk from in each bucket of the `GRID_DIM` grid over the sheet.
fn grid_cell_hints(raw_nx: &[f32], raw_ny: &[f32]) -> Vec<i32> {
    let n = raw_nx.len();
    let mut grid_hints = vec![-1i32; GRID_DIM * GRID_DIM];
    let gd = GRID_DIM as f64;
    for c in 0..n {
        let x = raw_nx[c] as f64;
        let y = raw_ny[c] as f64;
        let gx = f64::min(gd - 1.0, (x * gd).floor());
        let gy = f64::min(gd - 1.0, (y * gd).floor());
        let g_idx = gy * gd + gx;
        if g_idx >= 0.0 && (g_idx as usize) < grid_hints.len() && grid_hints[g_idx as usize] == -1 {
            grid_hints[g_idx as usize] = c as i32;
        }
    }

    // Ensure every bucket has a valid O(1) starting cell hint
    let mut last_valid = 0;
    for hint in grid_hints.iter_mut() {
        if *hint >= 0 {
            last_valid = *hint;
        } else {
            *hint = last_valid;
        }
    }
    grid_hints
}

impl<'m> HeightmapGenerator<'m> {
    pub fn new(mesh: &'m MeshGraph, meta: &'m WorldMeta, rng: Prng) -> HeightmapGenerator<'m> {
        let n = mesh.cell_count as usize;
        let blob_power = get_blob_power(n as f64);
        let line_power = get_line_power(n as f64);
        let warp_noise = create_noise_2d(derive_seed(meta.world_seed as f64, "stage:topology-coastal"));
        let (span_x, span_y) = sheet_spans(format_id_of(meta), landmass_orientation(meta));

        let (raw_nx, raw_ny) = raw_sheet_coordinates(mesh, meta);
        let grid_hints = grid_cell_hints(&raw_nx, &raw_ny);

        HeightmapGenerator {
            h: vec![0f32; n],
            raw_nx,
            raw_ny,
            mesh,
            meta,
            rng,
            blob_power,
            line_power,
            span_x,
            span_y,
            grid_hints,
            change: vec![0f32; n],
            stamp: vec![0u32; n],
            run_id: 0,
            flip_x: false,
            flip_y: false,
            has_data: false,
            warp_noise,
            island_land_cells: Vec::new(),
            island_moat_cells: Vec::new(),
            strait_channel_cells: Vec::new(),
        }
    }

    #[inline]
    pub fn cell_nx(&self, c: usize) -> f64 {
        let x = self.raw_nx[c] as f64;
        if self.flip_x {
            1.0 - x
        } else {
            x
        }
    }

    #[inline]
    pub fn cell_ny(&self, c: usize) -> f64 {
        let y = self.raw_ny[c] as f64;
        if self.flip_y {
            1.0 - y
        } else {
            y
        }
    }

    /// Maps template normalized `(tx, ty)` in `[0..1]^2` (respecting `invert` axes) to nearest cell in O(1).
    pub fn find_cell_at_norm(&self, tx: f64, ty: f64) -> usize {
        let rx = clamp(if self.flip_x { 1.0 - tx } else { tx }, 0.001, 0.999);
        let ry = clamp(if self.flip_y { 1.0 - ty } else { ty }, 0.001, 0.999);
        let gd = GRID_DIM as f64;
        let gx = f64::min(gd - 1.0, (rx * gd).floor()) as usize;
        let gy = f64::min(gd - 1.0, (ry * gd).floor()) as usize;
        let hint = self.grid_hints[gy * GRID_DIM + gx];
        self.find_canonical_cell(rx, ry, hint as i64)
    }

    pub fn pick_cell_in_range(&mut self, range_x: [f64; 2], range_y: [f64; 2]) -> usize {
        let tx = self.rng.range(range_x[0], range_x[1]);
        let ty = self.rng.range(range_y[0], range_y[1]);
        self.find_cell_at_norm(tx, ty)
    }

    pub fn next_run_id(&mut self) -> u32 {
        self.run_id += 1;
        if self.run_id >= 0xfffffff0 {
            self.stamp.fill(0);
            self.run_id = 1;
        }
        self.run_id
    }

    /// `addHill(count, heightRange, rangeX, rangeY, sharpPeak = false)`.
    pub fn add_hill(&mut self, count: u32, height_range: [f64; 2], range_x: [f64; 2], range_y: [f64; 2], sharp_peak: bool) {
        self.has_data = true;
        for _ in 0..count {
            let start = self.pick_cell_in_range(range_x, range_y);
            let peak = self.rng.range(height_range[0], height_range[1]);
            self.add_one_hill_at_cell(start, peak, sharp_peak);
        }
    }
}
