//! Topological river ordering, pure tributary discharge & width continuity, and confluence
//! exclusion masks so parents never pinch narrower downstream and tributaries never trumpet-flare.

use super::finalize_rivers::EvolvedMainStem;
use super::terrain_surface::HydroSurface;
use crate::core::{river_vertex_width_meters, River, Waterbody, WaterbodyKind};
use crate::gen::spline::Point2D;
use rustc_hash::{FxHashMap, FxHashSet};

/// Orders `evolved` river indices in strict topological order (parents strictly before tributaries).
pub fn topological_order_stems(evolved: &[EvolvedMainStem]) -> Vec<usize> {
    let n = evolved.len();
    let mut slot_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, ev) in evolved.iter().enumerate() {
        slot_by_id.insert(ev.id, i);
    }

    let mut depth = vec![usize::MAX; n];
    for i in 0..n {
        if depth[i] != usize::MAX {
            continue;
        }
        let mut chain = Vec::new();
        let mut cur = i;
        let base_d = loop {
            if depth[cur] != usize::MAX {
                break depth[cur];
            }
            depth[cur] = usize::MAX - 1; // cycle guard
            chain.push(cur);
            match evolved[cur].parent_river_id.and_then(|pid| slot_by_id.get(&pid).copied()) {
                Some(p) if depth[p] != usize::MAX - 1 => cur = p,
                _ => break 0,
            }
        };
        let mut d = base_d;
        while let Some(idx) = chain.pop() {
            d += 1;
            depth[idx] = d;
        }
    }

    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by_key(|&i| (depth[i], i));
    order
}

/// Finds all confluence vertex indices on `parent` from tributaries targeting `parent.id`,
/// returning `(first_confluence_idx, all_confluence_verts)`.
pub fn collect_parent_confluence_verts(
    surf: &HydroSurface<'_>,
    parent: &EvolvedMainStem,
    evolved: &[EvolvedMainStem],
) -> (Option<usize>, Vec<usize>) {
    let pn = parent.pts.len();
    if pn < 4 {
        return (None, Vec::new());
    }
    let mut verts = Vec::new();
    for ev in evolved {
        if ev.parent_river_id != Some(parent.id) {
            continue;
        }
        let target = ev
            .confluence_approx_target
            .or_else(|| ev.pts.last().copied());
        let vi = if let Some(tp) = target {
            let mut best_i = 1usize;
            let mut best_d = f64::INFINITY;
            for (k, &pp) in parent.pts.iter().enumerate().skip(1) {
                let d = surf.dist_m(tp, pp);
                if d < best_d {
                    best_d = d;
                    best_i = k;
                }
            }
            best_i
        } else if let Some(cvi) = ev.confluence_vertex_index {
            (cvi as usize).clamp(1, pn - 1)
        } else {
            continue;
        };
        verts.push(vi);
    }
    verts.sort_unstable();
    verts.dedup();
    let first = verts.first().copied();
    (first, verts)
}

/// Ensures parent river widths never pinch narrower across a confluence zone (`v_c - 3 .. v_c + 3`).
pub fn enforce_parent_confluence_continuity(widths: &mut [f64], confluence_verts: &[usize]) {
    let n = widths.len();
    if n < 5 {
        return;
    }
    for &vc in confluence_verts {
        if vc == 0 || vc >= n {
            continue;
        }
        let up = vc.saturating_sub(4);
        let up_w = widths[up];
        let end = (vc + 12).min(n - 1);
        for w in &mut widths[up..=end] {
            if *w < up_w {
                *w = up_w;
            }
        }
    }
}

/// Enforces tributary hydraulic width bounds relative to its own upstream reach and finalized parent:
/// - No artificial terminal trumpet-flare (`w[last] <= w[last - 25] * 1.15`).
/// - Strictly narrower than parent downstream width (`w[last] <= parent_w_down * 0.92`).
pub fn enforce_tributary_confluence_widths(
    parent: &River,
    chosen_v: usize,
    widths: &mut [f64],
    map_width_km: f64,
) {
    let n = widths.len();
    if n < 3 {
        return;
    }
    let pv_count = parent.coordinates.len() / 2;
    let down_v = (chosen_v + 2).min(pv_count.saturating_sub(1));
    let parent_w_down = river_vertex_width_meters(parent, down_v, map_width_km);
    let max_mouth_w = (parent_w_down * 0.92).max(6.0);

    let ref_idx = n.saturating_sub(26);
    let max_flare_w = (widths[ref_idx] * 1.14).max(8.0);
    let cap = max_mouth_w.min(max_flare_w);

    if widths[n - 1] > cap {
        let blend_lo = n.saturating_sub(24);
        let span = (n - 1 - blend_lo).max(1) as f64;
        for (k, w) in widths.iter_mut().enumerate().skip(blend_lo) {
            let u = (k - blend_lo) as f64 / span;
            let s = u * u * (3.0 - 2.0 * u);
            let target = w.min(cap);
            *w = *w * (1.0 - s) + target * s;
        }
        widths[n - 1] = widths[n - 1].min(cap);
    }
}

/// Projects saved tributary confluence target coordinates onto `pts` (after Phase 2/3 endpoint
/// alignment & bend relaxation) so `last_conf` and branching guards are 100% up to date.
pub fn project_confluence_targets(surf: &HydroSurface<'_>, pts: &[Point2D], targets: &[Point2D]) -> Vec<usize> {
    let n = pts.len();
    if n < 3 || targets.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(targets.len());
    for &tp in targets {
        let mut best_i = 1usize;
        let mut best_d = f64::INFINITY;
        for (k, &pp) in pts.iter().enumerate().skip(1) {
            let d = surf.dist_m(tp, pp);
            if d < best_d {
                best_d = d;
                best_i = k;
            }
        }
        out.push(best_i.min(n - 2));
    }
    out.sort_unstable();
    out.dedup();
    out
}

/// Reconciles `WaterbodyKind::FreshwaterLake` against finalized outlet rivers so 100% of
/// freshwater lakes have >= 1 finalized outlet river (`source_lake_waterbody_id == Some(wb.id)`).
pub fn reconcile_freshwater_lakes(waterbodies: &mut [Waterbody], rivers: &[River]) {
    let outflow_ids: FxHashSet<u32> = rivers.iter().filter_map(|r| r.source_lake_waterbody_id).collect();
    for wb in waterbodies.iter_mut() {
        if wb.kind == WaterbodyKind::FreshwaterLake && !outflow_ids.contains(&wb.id) {
            wb.kind = WaterbodyKind::SaltwaterLake;
        }
    }
}

pub(super) fn truncate_before_crossing(pts: &mut Vec<Point2D>, flux: &mut Vec<f64>, cross_seg: usize) {
    if cross_seg == 0 && pts.len() >= 2 {
        let p0 = pts[0];
        let p1 = pts[1];
        let f0 = flux[0];
        pts.truncate(1);
        flux.truncate(1);
        pts.push([p0[0] * 0.75 + p1[0] * 0.25, p0[1] * 0.75 + p1[1] * 0.25]);
        flux.push(f0);
    } else {
        let keep = (cross_seg + 1).min(pts.len());
        pts.truncate(keep);
        flux.truncate(keep);
    }
}

pub(super) fn ensure_min_pts(pts: &mut Vec<Point2D>, flux: &mut Vec<f64>, min_len: usize) {
    while pts.len() >= 2 && pts.len() < min_len {
        let mut i = 0usize;
        while i + 1 < pts.len() && pts.len() < min_len {
            let mid = [(pts[i][0] + pts[i + 1][0]) * 0.5, (pts[i][1] + pts[i + 1][1]) * 0.5];
            let fm = (flux[i] + flux[i + 1]) * 0.5;
            pts.insert(i + 1, mid);
            flux.insert(i + 1, fm);
            i += 2;
        }
    }
}

pub(super) fn nearest_parent_vertex(surf: &HydroSurface<'_>, parent: &River, target: Point2D, max_v: Option<usize>) -> usize {
    let pv_count = parent.coordinates.len() / 2;
    let hi = max_v.unwrap_or(pv_count.saturating_sub(2)).min(pv_count.saturating_sub(2)).max(1);
    let mut best_v = 1usize;
    let mut best_d = f64::INFINITY;
    for vi in 1..=hi {
        let pp = [parent.coordinates[vi * 2] as f64, parent.coordinates[vi * 2 + 1] as f64];
        let d = surf.dist_m(target, pp);
        if d < best_d {
            best_d = d;
            best_v = vi;
        }
    }
    best_v
}

#[inline]
pub(super) fn parent_tangent(surf: &HydroSurface<'_>, parent_pt: &impl Fn(usize) -> Point2D, pv_count: usize, vi: usize) -> [f64; 2] {
    let lo = vi.saturating_sub(2);
    let hi = (vi + 2).min(pv_count - 1);
    unit_vec(surf, parent_pt(lo), parent_pt(hi))
}

#[inline]
pub(super) fn unit_vec(surf: &HydroSurface<'_>, a: Point2D, b: Point2D) -> [f64; 2] {
    let m_lon = surf.m_per_deg_lon((a[1] + b[1]) * 0.5);
    norm2([(b[0] - a[0]) * m_lon, (b[1] - a[1]) * surf.m_per_deg_lat])
}

#[inline]
pub(super) fn norm2(v: [f64; 2]) -> [f64; 2] {
    let l = crate::math::len2(v[0], v[1]).max(1e-9);
    [v[0] / l, v[1] / l]
}
