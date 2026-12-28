//! Resolution-independent island-chain planner for the `archipelago` tectonic regime (#58).
//!
//! Translates the seed's tectonic plate configuration (`ArchipelagoStyle`, converging plate axes,
//! and mantle hotspots) into unmistakable, non-uniform island chains, arcs, clusters, and
//! age-progressive hotspot trails with strong open-ocean contrast — never stuffing the entire
//! rectangular frame with uniform pebbles.

use super::archipelago_plates::ArchipelagoStyle;
use super::archipelago_shapes::{
    build_anchor_island, build_medium_island, build_small_islet, make_canvas_arc, try_place, ArcCurve, IslandSpec,
};
use super::build_warp_grid::clamp;
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use std::f64::consts::{PI, TAU};

/// Populates one curved island chain along `curve` with organic spacing (mixing tight dramatic
/// straits with wider open passes), elongated anchors, medium chain islands, and tapering islets.
fn populate_arc_chain(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    placed: &mut Vec<IslandSpec>,
    curve: ArcCurve,
    count: usize,
    anchor_slots: &[usize],
    anchor_scale: f64,
) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let s = (sx * sy).sqrt();
    let mut order: Vec<usize> = (0..count).collect();
    order.sort_by_key(|i| if anchor_slots.contains(i) { 0usize } else { 1usize });

    for idx in order {
        let base_t = if count <= 1 { 0.5 } else { 0.03 + 0.94 * (idx as f64 / (count - 1) as f64) };
        let is_anchor = anchor_slots.contains(&idx);
        let is_end = idx == 0 || idx + 1 == count;
        let gap = if ctx.rng.next_unit() < 0.55 {
            ctx.rng.range(0.010, 0.022) * s
        } else {
            ctx.rng.range(0.026, 0.060) * s
        };

        try_place(placed, sx, sy, gap, 12, |attempt| {
            let t = clamp(base_t + ctx.rng.range(-0.042, 0.042), 0.02, 0.98);
            let ([bx, by], tan) = curve.eval(t);
            let perp = tan + PI * 0.5;
            let lat_off = ctx.rng.range(-0.032, 0.032) * s * (1.0 + attempt as f64 * 0.30);
            let x = bx + perp.cos() * lat_off;
            let y = by + perp.sin() * lat_off;
            let shrink = 1.0 - (attempt as f64) * 0.04;
            if is_anchor {
                build_anchor_island(x, y, tan, s * anchor_scale * shrink, &mut ctx.rng)
            } else if !is_end && ctx.rng.next_unit() < 0.70 {
                build_medium_island(x, y, tan, s * shrink, &mut ctx.rng)
            } else {
                let rf = ctx.rng.range(0.018, 0.028) * shrink;
                let pk = ctx.rng.range(29.0, 44.0);
                build_small_islet(x, y, tan, rf, s, pk, &mut ctx.rng)
            }
        });
    }
}

/// Derives the primary subduction arc frame `(mid, tangent, normal)` from plates 0 and 1.
fn primary_subduction_frame(ctx: &TectonicTopologyFindNearestCell<'_, '_>) -> ([f64; 2], [f64; 2], [f64; 2]) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    if ctx.plates.len() < 2 {
        return ([0.5 * sx, 0.5 * sy], [1.0, 0.0], [0.0, 1.0]);
    }
    let p0 = &ctx.plates[0];
    let p1 = &ctx.plates[1];
    let mut nx = p1.cx - p0.cx;
    let mut ny = p1.cy - p0.cy;
    let len = crate::math::len2(nx, ny).max(1e-6);
    nx /= len;
    ny /= len;
    let mx = clamp(0.5 * (p0.cx + p1.cx), 0.26 * sx, 0.74 * sx);
    let my = clamp(0.5 * (p0.cy + p1.cy), 0.26 * sy, 0.74 * sy);
    ([mx, my], [-ny, nx], [nx, ny])
}

/// Adds a few tight coastal satellite islets hugging existing anchor/medium islands (never
/// scattering randomly across the open ocean!).
fn add_coastal_satellites(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    placed: &mut Vec<IslandSpec>,
    count: usize,
) {
    if placed.is_empty() {
        return;
    }
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let s = (sx * sy).sqrt();
    let host_pool = placed.len();
    for _ in 0..count {
        let host = &placed[ctx.rng.int(0.0, (host_pool - 1) as f64) as usize];
        let hx = 0.5 * (host.min_x + host.max_x);
        let hy = 0.5 * (host.min_y + host.max_y);
        let h_rad = host.max_r;
        let gap = ctx.rng.range(0.010, 0.022) * s;
        try_place(placed, sx, sy, gap, 18, |_| {
            let az = ctx.rng.range(0.0, TAU);
            let dist = h_rad * 1.50 + ctx.rng.range(0.028, 0.115) * s;
            let rf = ctx.rng.range(0.020, 0.029);
            let pk = ctx.rng.range(30.0, 44.0);
            build_small_islet(hx + az.cos() * dist, hy + az.sin() * dist, az, rf, s, pk, &mut ctx.rng)
        });
    }
}

/// Style 0 (`VolcanicArc`): sweeping Japanese/Aleutian/Antilles volcanic arc + compact back-arc
/// splay, leaving a wide open fore-arc ocean basin!
fn plan_volcanic_arc(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, placed: &mut Vec<IslandSpec>) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let s = (sx * sy).sqrt();
    let (mid, tan, norm) = primary_subduction_frame(ctx);
    let bow_dir = if ctx.rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    // Offset main arc slightly toward one side so the opposite fore-arc ocean reads wide and open!
    let arc_center = [
        clamp(mid[0] - norm[0] * bow_dir * 0.06 * s, 0.22 * sx, 0.78 * sx),
        clamp(mid[1] - norm[1] * bow_dir * 0.06 * s, 0.22 * sy, 0.78 * sy),
    ];
    let half_span = ctx.rng.range(0.42, 0.52) * s;
    let bow = bow_dir * ctx.rng.range(0.18, 0.29) * s;
    let main_arc = make_canvas_arc(arc_center, tan, norm, half_span, bow, sx, sy);

    let main_n = ctx.rng.int(10.0, 13.0) as usize;
    let a0 = ctx.rng.int(1.0, 3.0) as usize;
    let a1 = (a0 + ctx.rng.int(2.0, 4.0) as usize).min(main_n - 3);
    let a2 = (a1 + ctx.rng.int(2.0, 3.0) as usize).min(main_n - 2);
    let a_scale = ctx.rng.range(1.02, 1.16);
    populate_arc_chain(ctx, placed, main_arc, main_n, &[a0, a1, a2], a_scale);

    // Compact back-arc splay chain on the concave side (keeping fore-arc ocean open and dramatic).
    let back_off = -bow_dir * ctx.rng.range(0.20, 0.28) * s;
    let back_center = [
        clamp(arc_center[0] + norm[0] * back_off + tan[0] * ctx.rng.range(-0.12, 0.12) * s, 0.18 * sx, 0.82 * sx),
        clamp(arc_center[1] + norm[1] * back_off + tan[1] * ctx.rng.range(-0.12, 0.12) * s, 0.18 * sy, 0.82 * sy),
    ];
    let splay_ang = tan[1].atan2(tan[0]) + ctx.rng.range(-0.55, 0.55);
    let splay_t = [splay_ang.cos(), splay_ang.sin()];
    let splay_n = [-splay_t[1], splay_t[0]];
    let back_arc = make_canvas_arc(back_center, splay_t, splay_n, ctx.rng.range(0.20, 0.28) * s, bow * 0.35, sx, sy);
    let back_n = ctx.rng.int(4.0, 6.0) as usize;
    populate_arc_chain(ctx, placed, back_arc, back_n, &[1], 0.90);
    add_coastal_satellites(ctx, placed, 11);
}

/// Style 1 (`MultiArc`): 2–3 bold intersecting island arcs (Indonesia / Philippines / Caribbean)
/// framing an open navigable interior archipelagic sea.
fn plan_multi_arc(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, placed: &mut Vec<IslandSpec>) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let s = (sx * sy).sqrt();
    let (bx, by) = ctx.plates.first().map(|p| (p.cx, p.cy)).unwrap_or((0.5 * sx, 0.5 * sy));
    let arc_count = if ctx.rng.next_unit() < 0.55 { 3 } else { 2 };
    let base_az = ctx.rng.range(0.0, TAU);

    for k in 0..arc_count {
        let az = base_az + (k as f64 / arc_count as f64) * TAU + ctx.rng.range(-0.26, 0.26);
        let rim_dist = ctx.rng.range(0.20, 0.29) * s;
        let cx = clamp(bx + az.cos() * rim_dist, 0.16 * sx, 0.84 * sx);
        let cy = clamp(by + az.sin() * rim_dist, 0.16 * sy, 0.84 * sy);
        let tan = [-az.sin(), az.cos()];
        let norm = [az.cos(), az.sin()];
        let half_span = ctx.rng.range(0.28, 0.40) * s;
        let bow = ctx.rng.range(0.09, 0.19) * s;
        let curve = make_canvas_arc([cx, cy], tan, norm, half_span, bow, sx, sy);
        let n_isl = if k == 0 { ctx.rng.int(7.0, 9.0) as usize } else { ctx.rng.int(5.0, 7.0) as usize };
        let (anchors, a_scale) = if k == 0 {
            (vec![1, (n_isl - 2).max(2)], ctx.rng.range(1.12, 1.24))
        } else {
            (vec![ctx.rng.int(1.0, (n_isl - 2).max(1) as f64) as usize], ctx.rng.range(0.96, 1.10))
        };
        populate_arc_chain(ctx, placed, curve, n_isl, &anchors, a_scale);
    }

    // Only 2–3 crisp stepping-stone islets inside the interior sea so the inner sea stays open!
    for _ in 0..3 {
        let gap = ctx.rng.range(0.022, 0.048) * s;
        try_place(placed, sx, sy, gap, 8, |_| {
            let az = ctx.rng.range(0.0, TAU);
            let r_off = ctx.rng.range(0.03, 0.13) * s;
            let ang = ctx.rng.range(0.0, PI);
            build_small_islet(bx + az.cos() * r_off, by + az.sin() * r_off, ang, ctx.rng.range(0.018, 0.026), s, ctx.rng.range(30.0, 45.0), &mut ctx.rng)
        });
    }
    add_coastal_satellites(ctx, placed, 11);
}

/// Style 2 (`SeaOfIslands`): 3–4 tight Aegean/Polynesian island clusters separated by wide open
/// navigable sea corridors (high local clustering, dramatic channel width contrast).
fn plan_sea_of_islands(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, placed: &mut Vec<IslandSpec>) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let s = (sx * sy).sqrt();
    let cluster_n = ctx.rng.int(3.0, 4.0) as usize;
    let base_az = ctx.rng.range(0.0, TAU);
    let ridge_strike = ctx.rng.range(0.0, PI);

    for ci in 0..cluster_n {
        let az = base_az + (ci as f64 / cluster_n as f64) * TAU + ctx.rng.range(-0.28, 0.28);
        let dist = if ci == 0 && cluster_n == 4 {
            ctx.rng.range(0.04, 0.10) * s
        } else {
            ctx.rng.range(0.22, 0.34) * s
        };
        let cx = clamp(0.5 * sx + az.cos() * dist * (sx / s), 0.16 * sx, 0.84 * sx);
        let cy = clamp(0.5 * sy + az.sin() * dist * (sy / s), 0.16 * sy, 0.84 * sy);

        if ci < 3 {
            let gap = ctx.rng.range(0.020, 0.040) * s;
            let c_scale = if ci == 0 { 0.96 } else { 0.86 };
            try_place(placed, sx, sy, gap, 10, |attempt| {
                let ox = cx + ctx.rng.range(-0.04, 0.04) * s;
                let oy = cy + ctx.rng.range(-0.04, 0.04) * s;
                let ang = ridge_strike + ctx.rng.range(-0.42, 0.42);
                build_anchor_island(ox, oy, ang, s * (c_scale - attempt as f64 * 0.04), &mut ctx.rng)
            });
        }

        // Tight local island cluster around each center (leaving wide open sea between clusters!)
        let sub_n = ctx.rng.int(5.0, 7.0) as usize;
        for si in 0..sub_n {
            let gap = ctx.rng.range(0.005, 0.018) * s;
            try_place(placed, sx, sy, gap, 10, |attempt| {
                let a = ctx.rng.range(0.0, TAU);
                let rad = ctx.rng.range(0.055, 0.155) * s * (1.0 + attempt as f64 * 0.08);
                let x = cx + a.cos() * rad;
                let y = cy + a.sin() * rad;
                let ang = ridge_strike + ctx.rng.range(-0.55, 0.55);
                if si < 3 {
                    build_medium_island(x, y, ang, s * (0.94 - attempt as f64 * 0.04), &mut ctx.rng)
                } else {
                    let rf = ctx.rng.range(0.017, 0.026);
                    let pk = ctx.rng.range(28.0, 44.0);
                    build_small_islet(x, y, ang, rf, s, pk, &mut ctx.rng)
                }
            });
        }
    }
}

/// Style 3 (`TwinChain`): one curved subduction arc + one age-progressive Hawaiian hotspot trail
/// separated by a clean, wide abyssal ocean basin.
fn plan_twin_chain(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, placed: &mut Vec<IslandSpec>) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let s = (sx * sy).sqrt();
    let (mid, tan, norm) = primary_subduction_frame(ctx);
    let bow = (if ctx.rng.next_unit() < 0.5 { 1.0 } else { -1.0 }) * ctx.rng.range(0.11, 0.21) * s;
    let sub_arc = make_canvas_arc(mid, tan, norm, ctx.rng.range(0.36, 0.46) * s, bow, sx, sy);
    let sub_n = ctx.rng.int(7.0, 9.0) as usize;
    let arc_scale = ctx.rng.range(0.98, 1.12);
    populate_arc_chain(ctx, placed, sub_arc, sub_n, &[1, (sub_n - 2).max(2)], arc_scale);

    // Unmistakable age-progressive hotspot trail (Big Island -> Maui -> Oahu -> Kauai -> atolls).
    let (hx, hy, drift_x, drift_y, trail_len) = if let Some(hs) = ctx.hotspots.first() {
        let p = &ctx.plates[hs.plate_idx];
        let vlen = crate::math::len2(p.vx, p.vy).max(1e-6);
        (hs.x, hs.y, p.vx / vlen, p.vy / vlen, hs.trail_len.max(0.48 * s))
    } else {
        (0.28 * sx, 0.72 * sy, tan[0], tan[1], 0.52 * s)
    };
    let drift_ang = drift_y.atan2(drift_x);
    let perp = [-drift_y, drift_x];
    let trail_n = ctx.rng.int(7.0, 9.0) as usize;
    let kink = ctx.rng.range(-0.09, 0.09) * s;
    let head_scale = ctx.rng.range(1.10, 1.22);
    for i in 0..trail_n {
        let age = if trail_n <= 1 { 0.0 } else { i as f64 / (trail_n - 1) as f64 };
        let gap = ctx.rng.range(0.008, 0.026) * s;
        try_place(placed, sx, sy, gap, 10, |attempt| {
            let along = age * trail_len + ctx.rng.range(-0.015, 0.015) * s;
            let across = (age * PI).sin() * kink + ctx.rng.range(-0.018, 0.018) * s * (1.0 + attempt as f64 * 0.2);
            let x = hx + drift_x * along + perp[0] * across;
            let y = hy + drift_y * along + perp[1] * across;
            if i == 0 {
                build_anchor_island(x, y, drift_ang, s * (head_scale - attempt as f64 * 0.04), &mut ctx.rng)
            } else if i <= 3 {
                let sz = (1.04 - 0.14 * i as f64) * (1.0 - attempt as f64 * 0.04);
                build_medium_island(x, y, drift_ang, s * sz, &mut ctx.rng)
            } else {
                let rf = clamp(0.027 - 0.010 * age, 0.017, 0.027);
                let pk = clamp(44.0 - 15.0 * age + ctx.rng.range(-3.0, 3.0), 27.0, 46.0);
                build_small_islet(x, y, drift_ang, rf, s, pk, &mut ctx.rng)
            }
        });
    }
    add_coastal_satellites(ctx, placed, 9);
}

/// Plans the full set of non-fusing islands for the current `archipelago` seed.
pub fn build_archipelago_plan(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) -> Vec<IslandSpec> {
    let mut placed: Vec<IslandSpec> = Vec::with_capacity(36);
    match ArchipelagoStyle::from_plates(&ctx.plates) {
        ArchipelagoStyle::VolcanicArc => plan_volcanic_arc(ctx, &mut placed),
        ArchipelagoStyle::MultiArc => plan_multi_arc(ctx, &mut placed),
        ArchipelagoStyle::SeaOfIslands => plan_sea_of_islands(ctx, &mut placed),
        ArchipelagoStyle::TwinChain => plan_twin_chain(ctx, &mut placed),
    }
    if placed.len() < 16 {
        let extra = 16 - placed.len() + 4;
        add_coastal_satellites(ctx, &mut placed, extra);
    }
    placed
}
