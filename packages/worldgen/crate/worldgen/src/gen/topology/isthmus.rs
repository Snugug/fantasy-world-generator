//! Orchestrates the `isthmus` landmass template (#61): base continental + narrow-bridge field,
//! shoreline-safe mountain/hill relief, flanking-sea offshore islands, coastal detail, and a
//! resolution-independent continuity + dual-sea separation guard.

use super::get_blob_power::clamp;
use super::heightmap_generator::{HeightmapGenerator, InvertAxes};
use super::isthmus_field::{evaluate_isthmus_base_field, smoothstep, SpineProjection};
use super::isthmus_layout::{
    build_isthmus_layout, BridgeReliefStyle, EdgeSegment, IsthmusArchetype, IsthmusLayout, SPINE_SAMPLES,
};
use rustc_hash::FxHashSet;

/// Finds a random interior land cell in lobe A (`is_a = true`) or lobe B (`is_a = false`).
fn pick_lobe_land_cell(
    gen: &mut HeightmapGenerator<'_>,
    projs: &[SpineProjection],
    layout: &IsthmusLayout,
    is_a: bool,
) -> Option<usize> {
    let mut pool = Vec::new();
    for (c, p) in projs.iter().enumerate() {
        let in_lobe = if is_a { p.t <= layout.lobe_a_max_t + 0.05 } else { p.t >= layout.lobe_b_min_t - 0.05 };
        if in_lobe && (gen.h[c] as f64) >= 24.5 && gen.mesh.cell_boundary_flags[c] != 1 {
            pool.push(c);
        }
    }
    if pool.is_empty() {
        return None;
    }
    Some(*gen.rng.pick(&pool))
}

/// Applies `expand_ridge_along_spine` while masking positive elevation gain strictly onto
/// existing land cells (`smoothstep(19.8, 24.2, pre_h)`) so ridges never fatten the narrow neck.
fn add_shore_safe_ridge(gen: &mut HeightmapGenerator<'_>, spine: &[usize], peak: f64, salt: f64) {
    if spine.len() < 3 {
        return;
    }
    let pre = gen.h.clone();
    gen.expand_ridge_along_spine(spine, peak, true, salt);
    for (c, &old_h) in pre.iter().enumerate() {
        let delta = (gen.h[c] - old_h).max(0.0) as f64;
        if delta > 0.0 {
            let mask = smoothstep(19.9, 22.8, old_h as f64);
            gen.h[c] = clamp(old_h as f64 + delta * mask, 0.0, 96.0) as f32;
        }
    }
}

/// Walks a connected Voronoi spine along `layout.spine_pts[start_i..=end_i]`.
fn walk_layout_spine_cells(
    gen: &mut HeightmapGenerator<'_>,
    layout: &IsthmusLayout,
    start_i: usize,
    end_i: usize,
    step: usize,
) -> Vec<usize> {
    let mut path = Vec::new();
    let mut used = FxHashSet::default();
    let mut prev = {
        let p = layout.spine_pts[start_i];
        gen.find_cell_at_norm(p[0] / layout.span_x, p[1] / layout.span_y)
    };
    let mut i = start_i + step;
    loop {
        let idx = i.min(end_i);
        let p = layout.spine_pts[idx];
        let next = gen.find_cell_at_norm(p[0] / layout.span_x, p[1] / layout.span_y);
        if next != prev {
            let seg = gen.walk_cell_segment(prev, next, &mut used, true);
            if path.is_empty() {
                path.extend_from_slice(&seg);
            } else if seg.len() > 1 {
                path.extend_from_slice(&seg[1..]);
            }
            prev = next;
        }
        if idx >= end_i {
            break;
        }
        i += step;
    }
    path
}

/// Sculpts one inland mountain range inside lobe A or lobe B without disturbing coastlines.
fn sculpt_lobe_range(
    gen: &mut HeightmapGenerator<'_>,
    projs: &[SpineProjection],
    layout: &IsthmusLayout,
    is_a: bool,
    peak_range: [f64; 2],
    salt: f64,
) {
    let mut best: Option<(usize, usize, f64)> = None;
    for _ in 0..16 {
        let (Some(a), Some(b)) = (
            pick_lobe_land_cell(gen, projs, layout, is_a),
            pick_lobe_land_cell(gen, projs, layout, is_a),
        ) else {
            return;
        };
        let d = crate::math::len2(
            (gen.cell_nx(b) - gen.cell_nx(a)) * layout.span_x,
            (gen.cell_ny(b) - gen.cell_ny(a)) * layout.span_y,
        );
        if d >= 0.14 * layout.min_span && d <= 0.55 * layout.min_span && best.is_none_or(|x| d > x.2) {
            best = Some((a, b, d));
        }
    }
    let Some((start, end, _)) = best else {
        return;
    };
    let mut used = FxHashSet::default();
    let spine = gen.walk_cell_segment(start, end, &mut used, true);
    let peak = gen.rng.range(peak_range[0], peak_range[1]);
    add_shore_safe_ridge(gen, &spine, peak, salt);
}

/// Sculpts geological relief matching `layout.relief_style` (`CordilleranSpine`, `LowlandSaddle`,
/// or `AsymmetricHighland`) while strictly preserving the shoreline and narrow neck.
fn sculpt_isthmus_relief(gen: &mut HeightmapGenerator<'_>, projs: &[SpineProjection], layout: &IsthmusLayout) {
    match layout.relief_style {
        BridgeReliefStyle::CordilleranSpine => {
            let spine = walk_layout_spine_cells(gen, layout, 3, SPINE_SAMPLES - 4, 4);
            let peak = gen.rng.range(56.0, 74.0);
            add_shore_safe_ridge(gen, &spine, peak, 1.0);
            sculpt_lobe_range(gen, projs, layout, true, [44.0, 62.0], 2.0);
            sculpt_lobe_range(gen, projs, layout, false, [42.0, 60.0], 3.0);
        }
        BridgeReliefStyle::LowlandSaddle => {
            sculpt_lobe_range(gen, projs, layout, true, [44.0, 64.0], 4.0);
            sculpt_lobe_range(gen, projs, layout, false, [44.0, 64.0], 5.0);
            if gen.rng.next_unit() < 0.65 {
                let is_a = gen.rng.next_unit() < 0.5;
                sculpt_lobe_range(gen, projs, layout, is_a, [30.0, 46.0], 6.0);
            }
        }
        BridgeReliefStyle::AsymmetricHighland => {
            let spine = walk_layout_spine_cells(gen, layout, 2, (SPINE_SAMPLES * 3) / 5, 4);
            let peak = gen.rng.range(46.0, 62.0);
            add_shore_safe_ridge(gen, &spine, peak, 7.0);
            sculpt_lobe_range(gen, projs, layout, true, [48.0, 68.0], 8.0);
            sculpt_lobe_range(gen, projs, layout, false, [26.0, 40.0], 9.0);
        }
    }
}

/// BFS hop distance from every current land cell (`h >= 19.5`).
fn hop_distance_from_land(gen: &HeightmapGenerator<'_>) -> Vec<u16> {
    let n = gen.mesh.cell_count as usize;
    let mut dist = vec![u16::MAX; n];
    let mut q = Vec::with_capacity(n / 2);
    for c in 0..n {
        if gen.h[c] >= 19.5 {
            dist[c] = 0;
            q.push(c);
        }
    }
    let mut qi = 0;
    while qi < q.len() {
        let u = q[qi];
        qi += 1;
        let next_d = dist[u].saturating_add(1);
        if next_d > 10 {
            continue;
        }
        let s = gen.mesh.cell_neighbor_offsets[u] as usize;
        let e = gen.mesh.cell_neighbor_offsets[u + 1] as usize;
        for &nb in &gen.mesh.cell_neighbor_ids[s..e] {
            let nb = nb as usize;
            if dist[nb] == u16::MAX {
                dist[nb] = next_d;
                q.push(nb);
            }
        }
    }
    dist
}

/// Stamps 2–5 natural offshore coastal islands / mini-archipelago islets in the two flanking seas
/// while keeping a wide navigable moat from the mainland and staying clear of the narrow neck.
fn sculpt_isthmus_islands(gen: &mut HeightmapGenerator<'_>, projs: &[SpineProjection], layout: &IsthmusLayout) {
    let dist_land = hop_distance_from_land(gen);
    let n = gen.mesh.cell_count as usize;
    let min_hops: u16 = if n < 2000 { 3 } else { 4 };
    let mut pos_pool = Vec::new();
    let mut neg_pool = Vec::new();

    for c in 0..n {
        if dist_land[c] < min_hops || gen.mesh.cell_boundary_flags[c] == 1 {
            continue;
        }
        let u = gen.cell_nx(c);
        let v = gen.cell_ny(c);
        if !(0.08..=0.92).contains(&u) || !(0.08..=0.92).contains(&v) {
            continue;
        }
        let p = projs[c];
        if p.dist < 0.16 * layout.min_span || p.dist > 0.56 * layout.min_span {
            continue;
        }
        if p.signed_side >= 0.0 {
            pos_pool.push(c);
        } else {
            neg_pool.push(c);
        }
    }

    let base_cells = clamp((4.5 * (n as f64 / 4000.0).sqrt()).round(), 3.0, 12.0);
    let arc_bonus = usize::from(layout.archetype == IsthmusArchetype::SweepingArc);
    for (side_idx, pool) in [&pos_pool, &neg_pool].iter().enumerate() {
        if pool.is_empty() {
            continue;
        }
        let count = gen.rng.int(1.0, (2 + if side_idx == 0 { arc_bonus } else { 0 }) as f64) as usize;
        for _ in 0..count {
            let c = *gen.rng.pick(pool);
            let tx = gen.cell_nx(c);
            let ty = gen.cell_ny(c);
            let peak = gen.rng.range(34.0, 46.0);
            let target = clamp(base_cells * gen.rng.range(0.75, 1.35), 3.0, 14.0);
            gen.stamp_island_cluster(tx, ty, peak, target);
        }
    }
}

/// Applies coastal detail damped gently on the narrowest core of the bridge spine so coastlines
/// stay ragged and organic without snapping the bridge at low or high resolution.
fn apply_bridge_safe_detail(gen: &mut HeightmapGenerator<'_>, projs: &[SpineProjection], layout: &IsthmusLayout) {
    let n = gen.mesh.cell_count as usize;
    let cell_spacing = ((layout.span_x * layout.span_y) / (n as f64).max(100.0)).sqrt();
    let pre = gen.h.clone();
    gen.apply_coastal_detail(if n < 2000 { 6.8 } else { 8.6 });
    let core_r = layout.neck_half_w.max(1.85 * cell_spacing) * 0.85;
    for (c, &old_h) in pre.iter().enumerate() {
        let p = projs[c];
        if old_h >= 20.8 && p.dist < core_r {
            let protect = 1.0 - smoothstep(core_r * 0.35, core_r, p.dist);
            let cur = gen.h[c] as f64;
            if cur < old_h as f64 {
                gen.h[c] = (cur + (old_h as f64 - cur) * 0.85 * protect) as f32;
            }
        }
    }
    gen.smooth(1.75);
}

/// Ensures each lobe's central border anchor stays solidly backed by land (not a thin 1-cell
/// rim strip over water) so the two flanking seas remain cleanly separated.
fn guard_edge_anchors(gen: &mut HeightmapGenerator<'_>, layout: &IsthmusLayout) {
    let (sx, sy, min_s) = (layout.span_x, layout.span_y, layout.min_span);
    let mut anchors: Vec<EdgeSegment> = Vec::new();
    anchors.extend_from_slice(&layout.lobe_a.edge_anchors);
    anchors.extend_from_slice(&layout.lobe_b.edge_anchors);
    let band = 0.065 * min_s;

    for c in 0..gen.mesh.cell_count as usize {
        let x = gen.cell_nx(c) * sx;
        let y = gen.cell_ny(c) * sy;
        for seg in &anchors {
            let mid = 0.5 * (seg.lo + seg.hi);
            let half = 0.18 * (seg.hi - seg.lo);
            let d_edge = match seg.edge {
                0 => if (y - mid).abs() <= half { x } else { f64::INFINITY },
                1 => if (y - mid).abs() <= half { sx - x } else { f64::INFINITY },
                2 => if (x - mid).abs() <= half { y } else { f64::INFINITY },
                _ => if (x - mid).abs() <= half { sy - y } else { f64::INFINITY },
            };
            if d_edge < band {
                let t = 1.0 - smoothstep(0.0, band, d_edge);
                let floor_h = 20.5 + 3.5 * t;
                if (gen.h[c] as f64) < floor_h {
                    gen.h[c] = floor_h as f32;
                }
            }
        }
    }
}

/// Guarantees a continuous, at-least-2-cell-thick land bridge along `layout.spine_pts` so
/// `clean_up_coastline` can never sever or 1-cell-pinch the isthmus at any resolution.
fn guard_bridge_continuity(gen: &mut HeightmapGenerator<'_>, projs: &[SpineProjection], layout: &IsthmusLayout) {
    let spine = walk_layout_spine_cells(gen, layout, 0, SPINE_SAMPLES - 1, 2);
    for &c in &spine {
        if (gen.h[c] as f64) < 23.5 {
            gen.h[c] = 24.0;
        }
        let s = gen.mesh.cell_neighbor_offsets[c] as usize;
        let e = gen.mesh.cell_neighbor_offsets[c + 1] as usize;
        let mut land_nbs = 0usize;
        let mut water_pos = false;
        let mut water_neg = false;
        let mut best_nb = None;
        let mut best_d = f64::INFINITY;
        for &nb in &gen.mesh.cell_neighbor_ids[s..e] {
            let u = nb as usize;
            if (gen.h[u] as f64) >= 21.5 {
                land_nbs += 1;
            } else {
                if projs[u].signed_side >= 0.0 { water_pos = true; } else { water_neg = true; }
                if projs[u].dist < best_d {
                    best_d = projs[u].dist;
                    best_nb = Some(u);
                }
            }
        }
        if land_nbs < 2 || (water_pos && water_neg) {
            if let Some(u) = best_nb {
                gen.h[u] = 23.4;
            }
        }
    }
    guard_edge_anchors(gen, layout);
}

/// Heightmap template script for `isthmus` (#61): two unmistakable landmasses joined by a narrow,
/// sinuous, geologically varied land bridge separating two distinct seas/oceans.
pub fn template_script_isthmus(gen: &mut HeightmapGenerator<'_>) -> [f64; 2] {
    gen.invert(0.5, InvertAxes::XY);
    let layout = build_isthmus_layout(&mut gen.rng, gen.span_x, gen.span_y);
    let projs = evaluate_isthmus_base_field(gen, &layout);
    sculpt_isthmus_relief(gen, &projs, &layout);
    sculpt_isthmus_islands(gen, &projs, &layout);
    apply_bridge_safe_detail(gen, &projs, &layout);
    guard_bridge_continuity(gen, &projs, &layout);
    [0.20, 0.58]
}
