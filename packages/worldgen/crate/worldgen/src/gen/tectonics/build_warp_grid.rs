//! Build warp grid (`TectonicRegimeConfig`, `PlateSeed`, `is_tectonic_template`, `tectonic_regime`) for tectonics.

use crate::core::{LandmassTemplate, TectonicCrustKind};
use crate::gen::noise::Noise2D;

pub use super::tectonic_names::{generate_initial_volcano_name, generate_plate_name};

/// `TECTONIC_TEMPLATES`.
pub const TECTONIC_TEMPLATES: &[LandmassTemplate] = &[
    LandmassTemplate::Continents,
    LandmassTemplate::Continent,
    LandmassTemplate::Pangea,
    LandmassTemplate::OldWorld,
    LandmassTemplate::Archipelago,
    LandmassTemplate::Mediterranean,
    LandmassTemplate::InlandSea,
    LandmassTemplate::Shattered,
    LandmassTemplate::Fractious,
    LandmassTemplate::Volcano,
];

/// `TECTONIC_TEMPLATES.has(tpl)`.
#[inline]
pub fn is_tectonic_template(tpl: LandmassTemplate) -> bool {
    TECTONIC_TEMPLATES.contains(&tpl)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TectonicRegimeConfig {
    pub target_land_frac: [f64; 2],
    pub sea_ringed: bool,
    pub plate_count: [f64; 2],
    pub rift_clearance: f64,
    pub orogeny_scale: f64,
    pub island_arc_scale: f64,
    pub volcano_count: [f64; 2],
}

const CONTINENTS_REGIME: TectonicRegimeConfig = TectonicRegimeConfig {
    target_land_frac: [0.24, 0.40],
    sea_ringed: true,
    plate_count: [10.0, 16.0],
    rift_clearance: 0.0,
    orogeny_scale: 1.24,
    island_arc_scale: 0.85,
    volcano_count: [10.0, 22.0],
};

const PANGEA_REGIME: TectonicRegimeConfig = TectonicRegimeConfig {
    target_land_frac: [0.32, 0.42],
    sea_ringed: true,
    plate_count: [8.0, 9.0],
    rift_clearance: 0.0,
    orogeny_scale: 1.08,
    island_arc_scale: 0.58,
    volcano_count: [10.0, 18.0],
};

const OLD_WORLD_REGIME: TectonicRegimeConfig = TectonicRegimeConfig {
    target_land_frac: [0.36, 0.54],
    sea_ringed: false,
    plate_count: [7.0, 9.0],
    rift_clearance: 0.032,
    orogeny_scale: 0.98,
    island_arc_scale: 0.82,
    volcano_count: [10.0, 20.0],
};

const ARCHIPELAGO_REGIME: TectonicRegimeConfig = TectonicRegimeConfig {
    target_land_frac: [0.135, 0.30],
    sea_ringed: true,
    plate_count: [4.0, 6.0],
    rift_clearance: 0.0,
    orogeny_scale: 0.88,
    island_arc_scale: 0.22,
    volcano_count: [8.0, 16.0],
};

const MEDITERRANEAN_REGIME: TectonicRegimeConfig = TectonicRegimeConfig {
    target_land_frac: [0.44, 0.64],
    sea_ringed: false,
    plate_count: [6.0, 9.0],
    rift_clearance: 0.022,
    orogeny_scale: 0.96,
    island_arc_scale: 0.72,
    volcano_count: [8.0, 18.0],
};

const SHATTERED_REGIME: TectonicRegimeConfig = TectonicRegimeConfig {
    target_land_frac: [0.23, 0.37],
    sea_ringed: true,
    plate_count: [10.0, 14.0],
    rift_clearance: 0.0,
    orogeny_scale: 0.88,
    island_arc_scale: 0.88,
    volcano_count: [10.0, 22.0],
};

const FRACTIOUS_REGIME: TectonicRegimeConfig = TectonicRegimeConfig {
    target_land_frac: [0.34, 0.54],
    sea_ringed: false,
    plate_count: [10.0, 13.0],
    rift_clearance: 0.052,
    orogeny_scale: 1.0,
    island_arc_scale: 1.0,
    volcano_count: [12.0, 24.0],
};

const VOLCANO_REGIME: TectonicRegimeConfig = TectonicRegimeConfig {
    target_land_frac: [0.12, 0.28],
    sea_ringed: true,
    plate_count: [3.0, 4.0],
    rift_clearance: 0.0,
    orogeny_scale: 1.0,
    island_arc_scale: 0.0,
    volcano_count: [4.0, 7.0],
};

/// `TECTONIC_REGIMES[tpl]` (panics for a non-tectonic template, where the TS would be `undefined`).
pub fn tectonic_regime(tpl: LandmassTemplate) -> &'static TectonicRegimeConfig {
    match tpl {
        LandmassTemplate::Continents | LandmassTemplate::Continent => &CONTINENTS_REGIME,
        LandmassTemplate::Pangea => &PANGEA_REGIME,
        LandmassTemplate::OldWorld => &OLD_WORLD_REGIME,
        LandmassTemplate::Archipelago => &ARCHIPELAGO_REGIME,
        LandmassTemplate::Mediterranean | LandmassTemplate::InlandSea => &MEDITERRANEAN_REGIME,
        LandmassTemplate::Shattered => &SHATTERED_REGIME,
        LandmassTemplate::Fractious => &FRACTIOUS_REGIME,
        LandmassTemplate::Volcano => &VOLCANO_REGIME,
        other => panic!("not a tectonic template: {}", other.as_str()),
    }
}

#[inline]
pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

#[inline]
pub fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    let t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlateSeed {
    pub x: f64,
    pub y: f64,
    pub weight: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContinentTier {
    Primary,
    Secondary,
    Micro,
    None,
}

#[derive(Clone, Debug, PartialEq)]
pub struct InternalPlate {
    pub id: u32,
    pub name: String,
    pub crust_kind: TectonicCrustKind,
    pub tier: ContinentTier,
    pub hemisphere: i8,
    pub cx: f64,
    pub cy: f64,
    pub seeds: Vec<PlateSeed>,
    pub vx: f64,
    pub vy: f64,
    pub omega: f64,
    pub pivot_x: f64,
    pub pivot_y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hotspot {
    pub x: f64,
    pub y: f64,
    pub strength: f64,
    pub trail_len: f64,
    pub plate_idx: usize,
}

pub fn plate_velocity_at(plate: &InternalPlate, x: f64, y: f64) -> [f64; 2] {
    let vx = plate.vx - plate.omega * (y - plate.pivot_y);
    let vy = plate.vy + plate.omega * (x - plate.pivot_x);
    [vx, vy]
}

/// Fast bilinearly interpolated domain-warp grid.
#[derive(Clone, Debug)]
pub struct WarpGrid {
    pub cols: usize,
    pub rows: usize,
    pub min_x: f64,
    pub min_y: f64,
    pub inv_span_x: f64,
    pub inv_span_y: f64,
    pub dx: Vec<f32>,
    pub dy: Vec<f32>,
}

pub fn build_warp_grid(span_x: f64, span_y: f64, noise: &Noise2D) -> WarpGrid {
    let (cols, rows) = if span_x >= span_y { (72usize, 44usize) } else { (44usize, 72usize) };
    let min_x = -0.35 * span_x;
    let max_x = 1.35 * span_x;
    let min_y = -0.35 * span_y;
    let max_y = 1.35 * span_y;
    let grid_span_x = max_x - min_x;
    let grid_span_y = max_y - min_y;
    let total = cols * rows;
    let mut dx = vec![0f32; total];
    let mut dy = vec![0f32; total];

    for j in 0..rows {
        let y = min_y + (j as f64 / (rows - 1) as f64) * grid_span_y;
        for i in 0..cols {
            let x = min_x + (i as f64 / (cols - 1) as f64) * grid_span_x;
            let idx = j * cols + i;
            dx[idx] = (0.095 * noise.fbm(x * 1.35 + 2.3, y * 1.35 - 4.1, 2) + 0.032 * noise.fbm(x * 3.1 - 7.2, y * 3.1 + 1.9, 2)) as f32;
            dy[idx] = (0.095 * noise.fbm(x * 1.35 - 5.7, y * 1.35 + 3.4, 2) + 0.032 * noise.fbm(x * 3.1 + 4.8, y * 3.1 - 6.1, 2)) as f32;
        }
    }

    WarpGrid {
        cols,
        rows,
        min_x,
        min_y,
        inv_span_x: (cols - 1) as f64 / grid_span_x,
        inv_span_y: (rows - 1) as f64 / grid_span_y,
        dx,
        dy,
    }
}

pub fn sample_grid(arr: &[f32], g: &WarpGrid, x: f64, y: f64) -> f64 {
    let fx = clamp((x - g.min_x) * g.inv_span_x, 0.0, g.cols as f64 - 1.0001);
    let fy = clamp((y - g.min_y) * g.inv_span_y, 0.0, g.rows as f64 - 1.0001);
    let x0 = fx as i64 as i32;
    let y0 = fy as i64 as i32;
    let tx = fx - x0 as f64;
    let ty = fy - y0 as f64;
    let r0 = (y0 as usize) * g.cols + x0 as usize;
    let r1 = r0 + g.cols;
    let a = arr[r0] as f64 + (arr[r0 + 1] as f64 - arr[r0] as f64) * tx;
    let b = arr[r1] as f64 + (arr[r1 + 1] as f64 - arr[r1] as f64) * tx;
    a + (b - a) * ty
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RiftAxis {
    pub ox: f64,
    pub oy: f64,
    pub nx: f64,
    pub ny: f64,
    pub tx: f64,
    pub ty: f64,
}
