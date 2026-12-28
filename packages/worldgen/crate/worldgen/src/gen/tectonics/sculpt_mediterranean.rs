//! Resolution-independent basin, continental rim, peninsula, and strait sculpting
//! for the `mediterranean` / `inland-sea` tectonic regime (#60).

use super::build_warp_grid::{clamp, smoothstep, ContinentTier};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::mediterranean_plan::{MediterraneanArchetype, MediterraneanPlan, PeninsulaSpec, StraitSpec};
use super::sculpt_mediterranean_islands::sculpt_mediterranean_islands;
use crate::core::TectonicCrustKind;
use rustc_hash::FxHashSet;

/// Minimum distance from `(u, v)` to the piecewise-linear polyline `pts`, plus normalized
/// progression `t ∈ [0, 1]` along the polyline.
fn dist_to_polyline(u: f64, v: f64, pts: &[[f64; 2]]) -> (f64, f64) {
    let mut best_d = f64::INFINITY;
    let mut best_t = 0.0;
    let segs = pts.len().saturating_sub(1);
    if segs == 0 {
        return (best_d, 0.0);
    }
    for i in 0..segs {
        let [ax, ay] = pts[i];
        let [bx, by] = pts[i + 1];
        let dx = bx - ax;
        let dy = by - ay;
        let len2 = dx * dx + dy * dy;
        let proj = if len2 > 1e-12 { clamp(((u - ax) * dx + (v - ay) * dy) / len2, 0.0, 1.0) } else { 0.0 };
        let px = ax + dx * proj;
        let py = ay + dy * proj;
        let d = crate::math::len2(u - px, v - py);
        if d < best_d {
            best_d = d;
            best_t = (i as f64 + proj) / segs as f64;
        }
    }
    (best_d, best_t)
}

/// Evaluates the domain-warped basin SDF for cell `c`.
fn warped_basin_sdf(ctx: &TectonicTopologyFindNearestCell<'_, '_>, plan: &MediterraneanPlan, c: usize) -> f64 {
    let u = ctx.cell_u[c] as f64;
    let v = ctx.cell_v[c] as f64;
    let cx = ctx.cell_x[c] as f64;
    let cy = ctx.cell_y[c] as f64;
    let wu = u
        + 0.072 * ctx.noise.fbm(cx * 2.1 + 1.9, cy * 2.1 - 3.3, 3)
        + 0.026 * ctx.detail_noise.fbm(cx * 5.2 - 4.1, cy * 5.2 + 2.7, 2);
    let wv = v
        + 0.072 * ctx.noise.fbm(cx * 2.1 - 5.4, cy * 2.1 + 2.6, 3)
        + 0.026 * ctx.detail_noise.fbm(cx * 5.2 + 3.8, cy * 5.2 - 1.9, 2);
    plan.eval_basin_sdf(wu, wv)
}

/// Stage 1: Sculpts the continuous domain-warped sea basin and surrounding continental shelves.
fn sculpt_basin_and_rim(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, plan: &MediterraneanPlan) {
    let n = ctx.n;
    let is_rift = plan.archetype == MediterraneanArchetype::RiftTroughSea;
    for c in 0..n {
        let u = ctx.cell_u[c] as f64;
        let v = ctx.cell_v[c] as f64;
        let cx = ctx.cell_x[c] as f64;
        let cy = ctx.cell_y[c] as f64;
        let d = warped_basin_sdf(ctx, plan, c);
        let rolling = ctx.noise.fbm(cx * 3.0 - 2.4, cy * 3.0 + 4.1, 3) * 4.5
            + ctx.detail_noise.fbm(cx * 6.8 + 1.2, cy * 6.8 - 3.5, 2) * 1.8;

        let edge_dist = u.min(1.0 - u).min(v).min(1.0 - v);
        let rim_boost = smoothstep(0.08, 0.01, edge_dist) * 3.2;

        let h = if d < 1.18 {
            let shelf = smoothstep(0.45, 1.18, d);
            3.4 + shelf * 9.0 + rolling * 0.24
        } else {
            let coast_t = smoothstep(1.18, 1.38, d);
            let inland_rise = clamp((d - 1.24) * 9.5, 0.0, 12.5);
            let rift_shoulder = if is_rift {
                let s = (-((d - 1.40) / 0.18).powi(2)).exp();
                s * 9.5
            } else {
                0.0
            };
            let base = 12.4 + coast_t * 11.2 + inland_rise + rim_boost * coast_t + rift_shoulder;
            base + rolling * (0.28 + 0.52 * coast_t)
        };
        ctx.args.gen.h[c] = clamp(h, 2.0, 48.0) as f32;
    }
}

/// Stage 2: Raises organic cratonic shield hills across framing continental plates.
fn raise_framing_cratons(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, plan: &MediterraneanPlan) {
    let cont_indices: Vec<usize> = (0..ctx.plates.len())
        .filter(|&pi| ctx.plates[pi].crust_kind == TectonicCrustKind::Continental)
        .collect();
    let cont_pow = ctx.cont_blob_power;
    let shelf_pow = ctx.shelf_blob_power;

    for pi in cont_indices {
        let pid = ctx.plates[pi].id;
        let tier = ctx.plates[pi].tier;
        let cands: Vec<usize> = ctx.plate_cells[pid as usize]
            .iter()
            .copied()
            .filter(|&c| warped_basin_sdf(ctx, plan, c) > 1.40)
            .collect();
        if cands.is_empty() {
            continue;
        }
        let count = if tier == ContinentTier::Primary { 4 } else { 3 };
        for _ in 0..count {
            let seed = cands[ctx.rng.int(0.0, (cands.len() - 1) as f64) as usize];
            let peak = ctx.rng.range(24.0, 34.0);
            let pow = if tier == ContinentTier::Primary { cont_pow } else { shelf_pow };
            ctx.sculpt_plate_hill(seed, peak, pid, 0.0, pow, false);
        }
    }
}

/// Distance from `(u, v)` to the closest strait centerline (large when no straits exist).
fn min_strait_clearance(plan: &MediterraneanPlan, u: f64, v: f64) -> f64 {
    let mut best = f64::INFINITY;
    for st in &plan.straits {
        let (d, _) = dist_to_polyline(u, v, &st.waypoints);
        best = best.min(d - st.half_width);
    }
    best
}

/// Stage 3: Sculpts dramatic curved inward-jutting peninsulas with subtle highland spines.
fn sculpt_peninsula(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, plan: &MediterraneanPlan, pen: &PeninsulaSpec) {
    let pts = [pen.root, pen.knee, pen.tip];
    for c in 0..ctx.n {
        let u = ctx.cell_u[c] as f64;
        let v = ctx.cell_v[c] as f64;
        if min_strait_clearance(plan, u, v) < 0.030 {
            continue;
        }
        if plan.lobes.iter().any(|l| crate::math::len2(u - l.cx, v - l.cy) < 0.048) {
            continue;
        }
        let cx = ctx.cell_x[c] as f64;
        let cy = ctx.cell_y[c] as f64;
        let wu = u + 0.030 * ctx.noise.fbm(cx * 4.2 + 3.1, cy * 4.2 - 2.3, 3);
        let wv = v + 0.030 * ctx.noise.fbm(cx * 4.2 - 1.9, cy * 4.2 + 4.7, 3);
        let (d, t) = dist_to_polyline(wu, wv, &pts);
        let width_mod = clamp(1.0 + 0.38 * ctx.detail_noise.fbm(cx * 6.0 - 2.1, cy * 6.0 + 3.4, 2), 0.62, 1.48);
        let radius = (pen.base_width * (1.0 - t) + pen.tip_width * t) * width_mod;
        if d >= radius * 1.42 {
            continue;
        }
        let profile = smoothstep(radius * 1.42, 0.0, d);
        let spine_ridge = smoothstep(radius * 0.72, 0.0, d) * 9.5 * (1.0 - 0.30 * t);
        let target_h = 16.0 + profile * (pen.height + 6.0 - 16.0) + spine_ridge;
        if target_h > ctx.args.gen.h[c] as f64 {
            ctx.args.gen.h[c] = clamp(target_h, 0.0, 62.0) as f32;
        }
    }
}

/// Carves one oceanic gateway strait (outer gulf + crooked channel) and marks protected cells.
fn carve_one_strait(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    st: &StraitSpec,
    strait_block: &mut [u8],
) {
    let n = ctx.n;
    for c in 0..n {
        let u = ctx.cell_u[c] as f64;
        let v = ctx.cell_v[c] as f64;
        let cx = ctx.cell_x[c] as f64;
        let cy = ctx.cell_y[c] as f64;

        // 1. Organic outer oceanic gulf where the strait meets the map border
        let warp_g = 0.28 * ctx.noise.fbm(cx * 4.2 + 2.3, cy * 4.2 - 3.7, 3);
        let d_gulf = crate::math::len2(u - st.mouth_u, v - st.mouth_v) / st.outer_gulf_radius + warp_g;
        if d_gulf < 1.0 {
            let s = smoothstep(1.0, 0.0, d_gulf);
            let target = 4.5 + 4.5 * (1.0 - s);
            let h = ctx.args.gen.h[c] as f64;
            ctx.args.gen.h[c] = (h * (1.0 - s) + f64::min(h, target) * s) as f32;
            if d_gulf < 0.72 {
                strait_block[c] = 1;
            }
            if d_gulf < 0.50 {
                ctx.args.gen.strait_channel_cells.push(c);
            }
        }

        // 2. Curved channel with FBM-modulated asymmetric banks & flared ends
        let wu = u + 0.024 * ctx.noise.fbm(cx * 4.8 - 2.9, cy * 4.8 + 4.1, 3);
        let wv = v + 0.024 * ctx.noise.fbm(cx * 4.8 + 5.1, cy * 4.8 - 1.7, 3);
        let (d, t) = dist_to_polyline(wu, wv, &st.waypoints);
        let flare = 1.0 + 0.55 * (2.0 * t - 1.0).powi(2);
        let bank_mod = clamp(1.0 + 0.42 * ctx.detail_noise.fbm(cx * 6.5 + 1.7, cy * 6.5 - 4.3, 2), 0.58, 1.50);
        let eff_w = st.half_width * flare * bank_mod;
        if d < eff_w * 1.45 {
            let s = smoothstep(eff_w * 1.45, 0.0, d);
            let depth = 5.0 + 6.5 * (1.0 - s);
            let h = ctx.args.gen.h[c] as f64;
            ctx.args.gen.h[c] = (h * (1.0 - s) + f64::min(h, depth) * s) as f32;
            if d < eff_w * 0.92 {
                strait_block[c] = 1;
            }
            if d < eff_w * 0.45 {
                ctx.args.gen.strait_channel_cells.push(c);
            }
        }
    }

    // 3. Walk a contiguous Voronoi spine along waypoints so the strait can never break at 1k–32k
    let mut used = FxHashSet::default();
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    for w in st.waypoints.windows(2) {
        let a = ctx.find_nearest_cell(w[0][0] * sx, w[0][1] * sy, None);
        let b = ctx.find_nearest_cell(w[1][0] * sx, w[1][1] * sy, None);
        let spine = ctx.walk_spine(a, b, &mut used, false, None);
        for &c in &spine {
            ctx.args.gen.h[c] = f64::min(ctx.args.gen.h[c] as f64, 6.5) as f32;
            ctx.args.gen.strait_channel_cells.push(c);
            strait_block[c] = 1;
        }
    }
}

/// Ensures every sub-basin lobe stays topologically linked via a navigable water spine
/// without blocking open-sea islands inside the broad basin interior.
fn link_basin_lobes(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, plan: &MediterraneanPlan) {
    if plan.lobes.len() < 2 {
        return;
    }
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let mut used = FxHashSet::default();
    for i in 1..plan.lobes.len() {
        let li = plan.lobes[i];
        let mut best_j = 0;
        let mut best_d = f64::INFINITY;
        for (j, lj) in plan.lobes.iter().enumerate().take(i) {
            let d = crate::math::len2(li.cx - lj.cx, li.cy - lj.cy);
            if d < best_d {
                best_d = d;
                best_j = j;
            }
        }
        let lj = plan.lobes[best_j];
        let a = ctx.find_nearest_cell(li.cx * sx, li.cy * sy, None);
        let b = ctx.find_nearest_cell(lj.cx * sx, lj.cy * sy, None);
        let spine = ctx.walk_spine(a, b, &mut used, false, None);
        for &c in &spine {
            if (ctx.args.gen.h[c] as f64) > 13.0 {
                ctx.args.gen.h[c] = 9.5;
                ctx.args.gen.strait_channel_cells.push(c);
            }
            let s = ctx.mesh.cell_neighbor_offsets[c] as usize;
            let e = ctx.mesh.cell_neighbor_offsets[c + 1] as usize;
            for &nb in &ctx.mesh.cell_neighbor_ids[s..e] {
                let nb = nb as usize;
                if (ctx.args.gen.h[nb] as f64) > 16.0 {
                    ctx.args.gen.h[nb] = 13.5;
                }
            }
        }
    }
}

/// Carves 3–5 localized coastal bays/coves along the inner shoreline for ria-like indentation.
fn carve_coastal_coves(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let line_pow = ctx.line_power;
    let mut shore_water: Vec<usize> = Vec::new();
    for c in 0..ctx.n {
        if (ctx.args.gen.h[c] as f64) >= 19.5 {
            continue;
        }
        let u = ctx.cell_u[c] as f64;
        let v = ctx.cell_v[c] as f64;
        if !(0.12..=0.88).contains(&u) || !(0.12..=0.88).contains(&v) {
            continue;
        }
        let s = ctx.mesh.cell_neighbor_offsets[c] as usize;
        let e = ctx.mesh.cell_neighbor_offsets[c + 1] as usize;
        if ctx.mesh.cell_neighbor_ids[s..e].iter().any(|&nb| (ctx.args.gen.h[nb as usize] as f64) >= 21.0) {
            shore_water.push(c);
        }
    }
    if shore_water.is_empty() {
        return;
    }
    let count = ctx.rng.int(3.0, 5.0) as usize;
    for _ in 0..count {
        let c = shore_water[ctx.rng.int(0.0, (shore_water.len() - 1) as f64) as usize];
        let depth = ctx.rng.range(14.0, 22.0);
        ctx.sculpt_pit(c, depth, line_pow);
    }
}

/// Carves 3–4 authentic piedmont / intermontane valley bowls in elevated framing uplands
/// (floored cleanly above sea level so hydrology forms realistic alpine/foothill lakes like Como,
/// Garda, Ohrid, and Van without ever punching sea puddles).
fn carve_piedmont_valleys(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, plan: &MediterraneanPlan) {
    let mut upland: Vec<usize> = Vec::new();
    for c in 0..ctx.n {
        let u = ctx.cell_u[c] as f64;
        let v = ctx.cell_v[c] as f64;
        if !(0.10..=0.90).contains(&u) || !(0.10..=0.90).contains(&v) {
            continue;
        }
        if (ctx.args.gen.h[c] as f64) >= 31.0 && warped_basin_sdf(ctx, plan, c) >= 1.45 {
            upland.push(c);
        }
    }
    if upland.is_empty() {
        return;
    }
    let bowl_pow = 0.88_f64.powf(ctx.hop_scale);
    let count = ctx.rng.int(3.0, 4.0) as usize;
    for _ in 0..count {
        let center = upland[ctx.rng.int(0.0, (upland.len() - 1) as f64) as usize];
        let depth = ctx.rng.range(8.5, 13.5);
        ctx.sculpt_pit(center, depth, bowl_pow);
        // Keep piedmont valley floors safely above sea level (landlocked freshwater basins)
        let cx = ctx.cell_x[center] as f64;
        let cy = ctx.cell_y[center] as f64;
        for c in 0..ctx.n {
            let d = crate::math::len2(ctx.cell_x[c] as f64 - cx, ctx.cell_y[c] as f64 - cy);
            if d < 0.14 && warped_basin_sdf(ctx, plan, c) >= 1.32 && (ctx.args.gen.h[c] as f64) < 23.0 {
                ctx.args.gen.h[c] = 23.0;
            }
        }
    }
}

/// Runs the full `mediterranean` / `inland-sea` basin, peninsula, strait, and island sculpting stage.
pub fn sculpt_mediterranean_basin(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let Some(plan) = ctx.mediterranean_plan.clone() else {
        return;
    };
    sculpt_basin_and_rim(ctx, &plan);
    raise_framing_cratons(ctx, &plan);
    for pen in &plan.peninsulas {
        sculpt_peninsula(ctx, &plan, pen);
    }
    let mut strait_block = vec![0u8; ctx.n];
    for st in &plan.straits {
        carve_one_strait(ctx, st, &mut strait_block);
    }
    link_basin_lobes(ctx, &plan);
    ctx.continents_strait_block = Some(strait_block);
    carve_coastal_coves(ctx);
    carve_piedmont_valleys(ctx, &plan);
    sculpt_mediterranean_islands(ctx, &plan);
}
