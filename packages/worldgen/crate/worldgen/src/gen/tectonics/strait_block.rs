//! Port of packages/generator/src/tectonics/strait-block.ts.

use super::build_warp_grid::{clamp, smoothstep};
use super::extract_tectonic_boundaries::propagate_boundary_field;
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::sculpt_free_hill_2::{sculpt_free_hill, FreeHillConsts, TectonicTopologySculptFreeHillSculptFreeHill};
use std::f64::consts::PI;

/// `pickOpenCell(dx, dy, minX, maxX, minY, maxY)` of the continent loop.
#[allow(clippy::too_many_arguments)]
fn pick_open_cell(
    ctx: &TectonicTopologyFindNearestCell<'_, '_>,
    k: &FreeHillConsts,
    prev_land_dist: Option<&[f32]>,
    cont_idx: usize,
    core_x: f64,
    core_y: f64,
    dx: f64,
    dy: f64,
    min_x: f64,
    max_x: f64,
    min_y: f64,
    max_y: f64,
) -> usize {
    let base_ang = f64::atan2(dy, dx);
    let rad = crate::math::len2(dx, dy);
    let clearance_at = |cell: usize| -> f64 {
        let cx = ctx.cell_x[cell] as f64;
        let cy = ctx.cell_y[cell] as f64;
        let mut min_d = match prev_land_dist {
            Some(p) => p[cell] as f64,
            None => f64::INFINITY,
        };
        for (oi, &pi) in k.cont_plates.iter().enumerate() {
            if oi == cont_idx {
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

/// Part of `tectonicTopologySculptFreeHill`: `straitBlock`, `shelfCells`, `islandCount`, `compactIslandPow`.
pub fn tectonic_topology_sculpt_free_hill_strait_block(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    part: &mut TectonicTopologySculptFreeHillSculptFreeHill,
) {
    let n = ctx.n;
    let r = ctx.r;
    let mesh = ctx.mesh;
    let k = &part.consts;
    let is_three = k.is_three;
    for cont_idx in 0..k.cont_plates.len() {
        let (pcx, pcy) = {
            let plate = &ctx.plates[k.cont_plates[cont_idx]];
            (plate.cx, plate.cy)
        };
        let mut buf = vec![0f32; n];
        let core_cell = ctx.find_nearest_cell(pcx, pcy, None);
        let core_x = ctx.cell_x[core_cell] as f64;
        let core_y = ctx.cell_y[core_cell] as f64;

        // 1. Asymmetric bent continental spine
        let scale = if is_three { ctx.rng.range(0.78, 0.88) } else { ctx.rng.range(0.95, 1.05) };
        let axis_angle = ctx.rng.range(0.0, PI);
        let ax_x = f64::cos(axis_angle);
        let ax_y = f64::sin(axis_angle);
        let px_x = -ax_y;
        let px_y = ax_x;
        let bend_sign = if ctx.rng.next() < 0.5 { 1.0 } else { -1.0 };

        // Primary continental heart slightly offset along the spine
        let hdx = ax_x * ctx.rng.range(0.03, 0.08) * scale + px_x * bend_sign * ctx.rng.range(0.01, 0.05) * scale;
        let hdy = ax_y * ctx.rng.range(0.03, 0.08) * scale + px_y * bend_sign * ctx.rng.range(0.01, 0.05) * scale;
        let head_cell = pick_open_cell(
            ctx,
            k,
            part.prev_land_dist.as_deref(),
            cont_idx,
            core_x,
            core_y,
            hdx,
            hdy,
            0.13 * r,
            0.87 * r,
            0.15,
            0.85,
        );
        let peak = if is_three { ctx.rng.range(43.0, 49.0) } else { ctx.rng.range(46.0, 52.0) };
        sculpt_free_hill(
            k,
            ctx,
            &mut buf,
            head_cell,
            peak,
            k.core_blob_power,
            part.prev_land_dist.as_deref(),
            cont_idx as i64,
            k.max_shield_free,
        );

        // 2. Curved tectonic sub-blocks
        struct Lobe {
            dx: f64,
            dy: f64,
            peak: [f64; 2],
            pow: f64,
        }
        let mut lobe_targets: Vec<Lobe> = Vec::with_capacity(4);
        {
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
        }

        for lt in &lobe_targets {
            let cell = pick_open_cell(
                ctx,
                k,
                part.prev_land_dist.as_deref(),
                cont_idx,
                core_x,
                core_y,
                lt.dx,
                lt.dy,
                0.11 * r,
                0.89 * r,
                0.13,
                0.87,
            );
            let peak = ctx.rng.range(lt.peak[0], lt.peak[1]);
            sculpt_free_hill(k, ctx, &mut buf, cell, peak, lt.pow, part.prev_land_dist.as_deref(), cont_idx as i64, k.max_shield_free);
        }

        // 3. 3 dramatic asymmetric peninsulas / capes
        let cape_count = 3;
        for kk in 0..cape_count {
            let ang = axis_angle + (kk as f64 / cape_count as f64) * PI * 2.0 + ctx.rng.range(-0.42, 0.42);
            let rad = ctx.rng.range(0.16, 0.26) * scale;
            let cell = pick_open_cell(
                ctx,
                k,
                part.prev_land_dist.as_deref(),
                cont_idx,
                core_x,
                core_y,
                f64::cos(ang) * rad,
                f64::sin(ang) * rad,
                0.09 * r,
                0.91 * r,
                0.11,
                0.89,
            );
            let peak = ctx.rng.range(31.0, 40.0);
            sculpt_free_hill(
                k,
                ctx,
                &mut buf,
                cell,
                peak,
                k.cape_blob_power,
                part.prev_land_dist.as_deref(),
                cont_idx as i64,
                k.max_shield_free,
            );
        }

        // 4. Open-coastline bays / gulfs
        let mut coast_cells: Vec<usize> = Vec::new();
        for c in 0..n {
            let b = buf[c] as f64;
            if (11.0..=19.0).contains(&b) {
                coast_cells.push(c);
            }
        }
        let bay_count = if is_three { 2 } else { 3 };
        let ci = cont_idx as f64;
        let mut bi = 0;
        while bi < bay_count && !coast_cells.is_empty() {
            let bay_center = coast_cells[ctx.rng.int(0.0, (coast_cells.len() - 1) as f64) as usize];
            let bx = ctx.cell_x[bay_center] as f64;
            let by = ctx.cell_y[bay_center] as f64;
            let bay_rad = ctx.rng.range(0.065, 0.115) * scale;
            let bif = bi as f64;
            for c in 0..n {
                if buf[c] as f64 <= 0.0 {
                    continue;
                }
                let x = ctx.cell_x[c] as f64;
                let y = ctx.cell_y[c] as f64;
                let d = crate::math::len2(x - bx, y - by);
                let warp = 0.024 * ctx.detail_noise.fbm(x * 7.2 + bif * 5.1 + ci * 3.3, y * 7.2 - bif * 4.7, 2);
                if d + warp < bay_rad {
                    let cut = smoothstep(bay_rad, bay_rad * 0.12, d + warp);
                    buf[c] = (buf[c] as f64 * (1.0 - 0.78 * cut)) as f32;
                }
            }
            bi += 1;
        }

        // 5. Interior-only rolling upland plateaus
        let (p1x, p1y, p2x, p2y) = {
            let rng = &mut ctx.rng;
            let p1x = core_x + ax_x * rng.range(0.02, 0.08) * scale + px_x * rng.range(-0.04, 0.04);
            let p1y = core_y + ax_y * rng.range(0.02, 0.08) * scale + px_y * rng.range(-0.04, 0.04);
            let p2x = core_x - ax_x * rng.range(0.03, 0.10) * scale - px_x * rng.range(-0.04, 0.04);
            let p2y = core_y - ax_y * rng.range(0.03, 0.10) * scale - px_y * rng.range(-0.04, 0.04);
            (p1x, p1y, p2x, p2y)
        };
        let p_rad = if is_three { 0.14 } else { 0.18 };
        for c in 0..n {
            let b = buf[c] as f64;
            if b < 17.0 {
                continue;
            }
            let x = ctx.cell_x[c] as f64;
            let y = ctx.cell_y[c] as f64;
            let d1 = crate::math::len2(x - p1x, y - p1y);
            let d2 = crate::math::len2(x - p2x, y - p2y);
            let dome = f64::max(f64::exp(-(d1 * d1) / (p_rad * p_rad)), 0.92 * f64::exp(-(d2 * d2) / (p_rad * p_rad)));
            let ridge_mod = 0.70 + 0.50 * ctx.detail_noise.fbm(x * 6.2 + ci * 3.7, y * 6.2 - ci * 4.1, 3);
            let interior_mask = smoothstep(17.0, 26.0, b);
            let uplift = 32.0 * dome * clamp(ridge_mod, 0.30, 1.25) * interior_mask;
            if uplift > 0.5 {
                buf[c] = f64::min(62.5, b + uplift) as f32;
            }
        }

        // Merge via `Math.max(gen.h, oceanBase + b)`
        {
            let h = &mut ctx.args.gen.h;
            for c in 0..n {
                let b = buf[c] as f64;
                if b > 0.0 {
                    let cand_h = clamp(part.ocean_base[c] as f64 + b, 0.0, 97.0);
                    if cand_h > h[c] as f64 {
                        h[c] = cand_h as f32;
                    }
                }
            }
        }

        // Track this continent's own coastal shelf distance
        let mut this_cont_seeds: Vec<usize> = Vec::new();
        let mut this_cont_ints: Vec<f64> = Vec::new();
        for c in 0..n {
            if part.ocean_base[c] as f64 + buf[c] as f64 >= 16.5 {
                this_cont_seeds.push(c);
                this_cont_ints.push(1.0);
            }
        }
        if !this_cont_seeds.is_empty() {
            let f = propagate_boundary_field(mesh, &ctx.cell_x, &ctx.cell_y, &this_cont_seeds, &this_cont_ints, 0.35, None);
            part.per_cont_land_dists.push(f.dist);
        }

        // Update geodesic distance from ALL placed continental shelves (`gen.h >= 16.5`)
        if cont_idx + 1 < k.cont_plates.len() {
            let mut land_seeds: Vec<usize> = Vec::new();
            let mut land_ints: Vec<f64> = Vec::new();
            for c in 0..n {
                if ctx.args.gen.h[c] as f64 >= 16.5 {
                    land_seeds.push(c);
                    land_ints.push(1.0);
                }
            }
            if !land_seeds.is_empty() {
                let f = propagate_boundary_field(mesh, &ctx.cell_x, &ctx.cell_y, &land_seeds, &land_ints, r + 1.5, None);
                part.prev_land_dist = Some(f.dist);
            }
        }
    }
    // Natural offshore shelf island clusters
    let mut strait_block = vec![0u8; n];
    let mut shelf_cells: Vec<usize> = Vec::new();
    for c in 0..n {
        let mut d1 = f64::INFINITY;
        let mut d2 = f64::INFINITY;
        for dists in &part.per_cont_land_dists {
            let d = dists[c] as f64;
            if d < d1 {
                d2 = d1;
                d1 = d;
            } else if d < d2 {
                d2 = d;
            }
        }
        let h = ctx.args.gen.h[c] as f64;
        if d2 < 0.22 && h < 19.5 {
            strait_block[c] = 1;
            continue;
        }
        let cu = ctx.cell_u[c] as f64;
        let cv = ctx.cell_v[c] as f64;
        let eu = f64::min(cu, 1.0 - cu);
        let ev = f64::min(cv, 1.0 - cv);
        if h < 9.0 || h > 16.0 || eu <= 0.11 || ev <= 0.11 {
            continue;
        }
        if d2 >= 0.30 {
            shelf_cells.push(c);
        }
    }
    let island_count = ctx.rng.int(4.0, 6.0) as usize;
    let compact_island_pow = f64::powf(0.875, ctx.hop_scale);
    let mut i = 0;
    while i < island_count && !shelf_cells.is_empty() {
        let c = shelf_cells[ctx.rng.int(0.0, (shelf_cells.len() - 1) as f64) as usize];
        let mut ibuf = vec![0f32; n];
        let peak = ctx.rng.range(22.0, 30.0);
        sculpt_free_hill(k, ctx, &mut ibuf, c, peak, compact_island_pow, None, -1, 34.0);
        let h = &mut ctx.args.gen.h;
        for j in 0..n {
            if ibuf[j] as f64 > 0.0 && strait_block[j] == 0 {
                let cand_h = clamp(part.ocean_base[j] as f64 + ibuf[j] as f64, 0.0, 97.0);
                if cand_h > h[j] as f64 {
                    h[j] = cand_h as f32;
                }
            }
        }
        i += 1;
    }
    ctx.continents_strait_block = Some(strait_block);
    // Rim-only FBM-indented coastal water margin
    for c in 0..n {
        let u = ctx.cell_u[c] as f64;
        let v = ctx.cell_v[c] as f64;
        let fbm_edge = 0.028 * ctx.noise.fbm(ctx.cell_x[c] as f64 * 4.2 + 1.7, ctx.cell_y[c] as f64 * 4.2 - 2.3, 3);
        let rim_dist = [u, 1.0 - u, v, 1.0 - v].iter().copied().fold(f64::INFINITY, f64::min) + fbm_edge;
        if rim_dist < 0.12 {
            let t = smoothstep(0.032, 0.12, rim_dist);
            let h = ctx.args.gen.h[c] as f64;
            ctx.args.gen.h[c] = (5.5 + (h - 5.5) * t) as f32;
        }
    }
}
