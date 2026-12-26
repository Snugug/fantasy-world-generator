//! Free continent sculpting on an isolated height buffer: asymmetric bent spine, curved lobes,
//! capes, open-coast bays, and interior plateaus spaced clear of neighboring continents.

use super::build_warp_grid::{clamp, smoothstep};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::free_hill_bfs::{sculpt_free_hill, FreeHillConsts, TectonicTopologySculptFreeHillSculptFreeHill, HillSeed};
use std::f64::consts::PI;

/// The continent being sculpted: the constants, the land placed before it, its core cell's site
/// and its bent spine (axis, perpendicular, bend side).
struct Continent<'p> {
    k: &'p FreeHillConsts,
    prev_land_dist: Option<&'p [f32]>,
    idx: usize,
    core_x: f64,
    core_y: f64,
    scale: f64,
    axis_angle: f64,
    ax: [f64; 2],
    px: [f64; 2],
    bend_sign: f64,
}

/// A curved sub-block: its offset from the core, its peak range and its blob power.
struct Lobe {
    dx: f64,
    dy: f64,
    peak: [f64; 2],
    pow: f64,
}

impl Continent<'_> {
    /// `pickOpenCell(dx, dy, minX, maxX, minY, maxY)`: the cell at offset (`dx`, `dy`) from the core
    /// (clamped into `bounds`), turned around the core when it lies too close to other land.
    fn pick_open_cell(&self, ctx: &TectonicTopologyFindNearestCell<'_, '_>, dx: f64, dy: f64, bounds: [f64; 4]) -> usize {
        let [min_x, max_x, min_y, max_y] = bounds;
        let (k, core_x, core_y) = (self.k, self.core_x, self.core_y);
        let base_ang = f64::atan2(dy, dx);
        let rad = crate::math::len2(dx, dy);
        let clearance_at = |cell: usize| -> f64 {
            let cx = ctx.cell_x[cell] as f64;
            let cy = ctx.cell_y[cell] as f64;
            let mut min_d = self.prev_land_dist.map_or(f64::INFINITY, |p| p[cell] as f64);
            for (oi, &pi) in k.cont_plates.iter().enumerate() {
                if oi == self.idx {
                    continue;
                }
                let op = &ctx.plates[pi];
                let dc = crate::math::len2(cx - op.cx, cy - op.cy) - (if k.is_three { 0.16 } else { 0.20 });
                if dc < min_d {
                    min_d = dc;
                }
            }
            min_d
        };
        let mut best_cell = ctx.find_nearest_cell(clamp(core_x + dx, min_x, max_x), clamp(core_y + dy, min_y, max_y), None);
        let mut best_d = clearance_at(best_cell);
        if best_d >= 0.28 {
            return best_cell;
        }
        for rot in [0.55, -0.55, 1.1, -1.1, 1.8, -1.8, 2.5, -2.5] {
            let rx = clamp(core_x + f64::cos(base_ang + rot) * rad, min_x, max_x);
            let ry = clamp(core_y + f64::sin(base_ang + rot) * rad, min_y, max_y);
            let cand = ctx.find_nearest_cell(rx, ry, None);
            let d = clearance_at(cand);
            if d > best_d {
                best_d = d;
                best_cell = cand;
            }
        }
        best_cell
    }

    /// Raises a free hill of `peak` and blob power `pow` from `cell` into `buf`.
    fn hill(&self, ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, buf: &mut [f32], cell: usize, peak: f64, pow: f64) {
        sculpt_free_hill(
            self.k, ctx, buf,
            HillSeed { start_cell: cell, peak_h: peak, base_pow: pow, max_cap: self.k.max_shield_free },
            self.prev_land_dist, self.idx as i64,
        );
    }
}

/// The height buffer of continent `cont_idx`.
pub(super) fn sculpt_continent(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    part: &TectonicTopologySculptFreeHillSculptFreeHill,
    cont_idx: usize,
) -> Vec<f32> {
    let k = &part.consts;
    let mut buf = vec![0f32; ctx.n];
    let plate = &ctx.plates[k.cont_plates[cont_idx]];
    let core_cell = ctx.find_nearest_cell(plate.cx, plate.cy, None);
    // 1. Asymmetric bent continental spine
    let scale = if k.is_three { ctx.rng.range(0.78, 0.88) } else { ctx.rng.range(0.95, 1.05) };
    let axis_angle = ctx.rng.range(0.0, PI);
    let ax = [f64::cos(axis_angle), f64::sin(axis_angle)];
    let bend_sign = if ctx.rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let cont = Continent {
        k,
        prev_land_dist: part.prev_land_dist.as_deref(),
        idx: cont_idx,
        core_x: ctx.cell_x[core_cell] as f64,
        core_y: ctx.cell_y[core_cell] as f64,
        scale,
        axis_angle,
        ax,
        px: [-ax[1], ax[0]],
        bend_sign,
    };
    raise_heart(ctx, &cont, &mut buf);
    raise_lobes(ctx, &cont, &mut buf);
    raise_capes(ctx, &cont, &mut buf);
    cut_bays(ctx, &cont, &mut buf);
    raise_plateaus(ctx, &cont, &mut buf);
    buf
}

/// The primary continental heart, slightly offset along the spine.
fn raise_heart(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, c: &Continent<'_>, buf: &mut [f32]) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let (ax_x, ax_y, px_x, px_y, bend_sign, scale) = (c.ax[0], c.ax[1], c.px[0], c.px[1], c.bend_sign, c.scale);
    let hdx = ax_x * ctx.rng.range(0.03, 0.08) * scale + px_x * bend_sign * ctx.rng.range(0.01, 0.05) * scale;
    let hdy = ax_y * ctx.rng.range(0.03, 0.08) * scale + px_y * bend_sign * ctx.rng.range(0.01, 0.05) * scale;
    let head_cell = c.pick_open_cell(ctx, hdx, hdy, [0.13 * sx, 0.87 * sx, 0.15 * sy, 0.85 * sy]);
    let peak = if c.k.is_three { ctx.rng.range(43.0, 49.0) } else { ctx.rng.range(46.0, 52.0) };
    c.hill(ctx, buf, head_cell, peak, c.k.core_blob_power);
}

/// 2. Curved tectonic sub-blocks: two along the spine, one to the bend side, one far cape.
fn raise_lobes(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, c: &Continent<'_>, buf: &mut [f32]) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let (k, is_three) = (c.k, c.k.is_three);
    let (ax_x, ax_y, px_x, px_y, bend_sign, scale) = (c.ax[0], c.ax[1], c.px[0], c.px[1], c.bend_sign, c.scale);
    let mut lobe_targets: Vec<Lobe> = Vec::with_capacity(4);
    let rng = &mut ctx.rng;
    let dx = ax_x * rng.range(0.11, 0.19) * scale - px_x * bend_sign * rng.range(0.02, 0.07) * scale;
    let dy = ax_y * rng.range(0.11, 0.19) * scale - px_y * bend_sign * rng.range(0.02, 0.07) * scale;
    lobe_targets.push(Lobe { dx, dy, peak: if is_three { [38.0, 45.0] } else { [41.0, 48.0] }, pow: k.lobe_blob_power });
    let dx = ax_x * rng.range(0.01, 0.08) * scale + px_x * bend_sign * rng.range(0.09, 0.16) * scale;
    let dy = ax_y * rng.range(0.01, 0.08) * scale + px_y * bend_sign * rng.range(0.09, 0.16) * scale;
    lobe_targets.push(Lobe { dx, dy, peak: if is_three { [35.0, 42.0] } else { [38.0, 45.0] }, pow: k.lobe_blob_power });
    let dx = -ax_x * rng.range(0.11, 0.20) * scale + px_x * bend_sign * rng.range(0.03, 0.09) * scale;
    let dy = -ax_y * rng.range(0.11, 0.20) * scale + px_y * bend_sign * rng.range(0.03, 0.09) * scale;
    lobe_targets.push(Lobe { dx, dy, peak: if is_three { [35.0, 42.0] } else { [38.0, 45.0] }, pow: k.lobe_blob_power });
    let dx = -ax_x * rng.range(0.16, 0.25) * scale - px_x * bend_sign * rng.range(0.02, 0.08) * scale;
    let dy = -ax_y * rng.range(0.16, 0.25) * scale - px_y * bend_sign * rng.range(0.02, 0.08) * scale;
    lobe_targets.push(Lobe { dx, dy, peak: if is_three { [29.0, 37.0] } else { [33.0, 41.0] }, pow: k.cape_blob_power });
    for lt in &lobe_targets {
        let cell = c.pick_open_cell(ctx, lt.dx, lt.dy, [0.11 * sx, 0.89 * sx, 0.13 * sy, 0.87 * sy]);
        let peak = ctx.rng.range(lt.peak[0], lt.peak[1]);
        c.hill(ctx, buf, cell, peak, lt.pow);
    }
}

/// 3. Three dramatic asymmetric peninsulas / capes around the core.
fn raise_capes(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, c: &Continent<'_>, buf: &mut [f32]) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let cape_count = 3;
    for kk in 0..cape_count {
        let ang = c.axis_angle + (kk as f64 / cape_count as f64) * PI * 2.0 + ctx.rng.range(-0.42, 0.42);
        let rad = ctx.rng.range(0.16, 0.26) * c.scale;
        let cell = c.pick_open_cell(ctx, f64::cos(ang) * rad, f64::sin(ang) * rad, [0.09 * sx, 0.91 * sx, 0.11 * sy, 0.89 * sy]);
        let peak = ctx.rng.range(31.0, 40.0);
        c.hill(ctx, buf, cell, peak, c.k.cape_blob_power);
    }
}

/// 4. Open-coastline bays / gulfs cut around coastal cells.
fn cut_bays(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, c: &Continent<'_>, buf: &mut [f32]) {
    let n = ctx.n;
    let coast_cells: Vec<usize> = (0..n).filter(|&c| (11.0..=19.0).contains(&(buf[c] as f64))).collect();
    let bay_count = if c.k.is_three { 2 } else { 3 };
    let ci = c.idx as f64;
    let mut bi = 0;
    while bi < bay_count && !coast_cells.is_empty() {
        let bay_center = coast_cells[ctx.rng.int(0.0, (coast_cells.len() - 1) as f64) as usize];
        let bx = ctx.cell_x[bay_center] as f64;
        let by = ctx.cell_y[bay_center] as f64;
        let bay_rad = ctx.rng.range(0.065, 0.115) * c.scale;
        let bif = bi as f64;
        for cell in 0..n {
            if buf[cell] as f64 <= 0.0 {
                continue;
            }
            let x = ctx.cell_x[cell] as f64;
            let y = ctx.cell_y[cell] as f64;
            let d = crate::math::len2(x - bx, y - by);
            let warp = 0.024 * ctx.detail_noise.fbm(x * 7.2 + bif * 5.1 + ci * 3.3, y * 7.2 - bif * 4.7, 2);
            if d + warp < bay_rad {
                let cut = smoothstep(bay_rad, bay_rad * 0.12, d + warp);
                buf[cell] = (buf[cell] as f64 * (1.0 - 0.78 * cut)) as f32;
            }
        }
        bi += 1;
    }
}

/// 5. Interior-only rolling upland plateaus about two domes on the spine.
fn raise_plateaus(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, c: &Continent<'_>, buf: &mut [f32]) {
    let (core_x, core_y, scale) = (c.core_x, c.core_y, c.scale);
    let (ax_x, ax_y, px_x, px_y) = (c.ax[0], c.ax[1], c.px[0], c.px[1]);
    let rng = &mut ctx.rng;
    let p1x = core_x + ax_x * rng.range(0.02, 0.08) * scale + px_x * rng.range(-0.04, 0.04);
    let p1y = core_y + ax_y * rng.range(0.02, 0.08) * scale + px_y * rng.range(-0.04, 0.04);
    let p2x = core_x - ax_x * rng.range(0.03, 0.10) * scale - px_x * rng.range(-0.04, 0.04);
    let p2y = core_y - ax_y * rng.range(0.03, 0.10) * scale - px_y * rng.range(-0.04, 0.04);
    let p_rad = if c.k.is_three { 0.14 } else { 0.18 };
    let ci = c.idx as f64;
    for cell in 0..ctx.n {
        let b = buf[cell] as f64;
        if b < 17.0 {
            continue;
        }
        let x = ctx.cell_x[cell] as f64;
        let y = ctx.cell_y[cell] as f64;
        let d1 = crate::math::len2(x - p1x, y - p1y);
        let d2 = crate::math::len2(x - p2x, y - p2y);
        let dome = f64::max(f64::exp(-(d1 * d1) / (p_rad * p_rad)), 0.92 * f64::exp(-(d2 * d2) / (p_rad * p_rad)));
        let ridge_mod = 0.70 + 0.50 * ctx.detail_noise.fbm(x * 6.2 + ci * 3.7, y * 6.2 - ci * 4.1, 3);
        let interior_mask = smoothstep(17.0, 26.0, b);
        let uplift = 32.0 * dome * clamp(ridge_mod, 0.30, 1.25) * interior_mask;
        if uplift > 0.5 {
            buf[cell] = f64::min(62.5, b + uplift) as f32;
        }
    }
}
