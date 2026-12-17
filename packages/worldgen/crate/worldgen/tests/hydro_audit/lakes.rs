//! 8. Waterfalls (kinds, crest on the river vertex) and 9. lakes: zero frame edges, zero SI,
//! no flat or grid-bordered walls, geomorphic naming, outflowing lakes have inflows.

use super::{dist_m, World, WorldAuditReport};
use fmg_worldgen::core::{Waterbody, WaterbodyKind, WaterfallKind, WorldState};
use fmg_worldgen::gen::hydrology::bank_cleanup::count_ring_self_intersections_f32;
use rustc_hash::FxHashSet;

pub(super) fn audit_waterfalls(w: &World<'_>, rep: &mut WorldAuditReport) {
    let state = w.state;
    if let Some(ref wfs) = state.waterfalls {
        for wf in wfs {
            let k = match wf.kind {
                WaterfallKind::Plunge => "plunge",
                WaterfallKind::Cataract => "cataract",
                WaterfallKind::Cascade => "cascade",
                WaterfallKind::Rapids => "rapids",
            };
            *rep.wf_kinds.entry(k.to_string()).or_insert(0) += 1;
            if let Some(&ri) = w.river_by_id.get(&wf.river_id) {
                let pts = &w.stem_pts_all[ri];
                let vi = (wf.vertex_index as usize).min(pts.len().saturating_sub(1));
                let err = dist_m(state, [wf.lon, wf.lat], pts[vi]);
                if err > 15.0 {
                    rep.wf_crest_errors += 1;
                }
            }
        }
    }
}

pub(super) fn audit_lakes(w: &World<'_>, rep: &mut WorldAuditReport) {
    let state = w.state;
    let lakes_with_inflow: FxHashSet<i32> = state
        .rivers
        .iter()
        .filter(|r| r.mouth_waterbody_id >= 1)
        .map(|r| r.mouth_waterbody_id)
        .collect();
    let lakes_with_outflow: FxHashSet<u32> = state
        .rivers
        .iter()
        .filter_map(|r| r.source_lake_waterbody_id)
        .collect();

    for wb in &state.waterbodies {
        if wb.kind == WaterbodyKind::Ocean {
            continue;
        }
        rep.lake_count += 1;
        let mut area_km2 = 0.0_f64;
        for ring in &wb.polygon_rings {
            area_km2 += audit_lake_ring(w, wb, ring, rep);
        }
        let name = wb.name.as_deref().unwrap_or("");
        assert!(!name.is_empty(), "Lake {} missing Rust-generated name", wb.id);
        if name.contains("Tarn") && (wb.surface_elevation_meters < 900.0 || area_km2 > 180.0) {
            rep.bad_tarn_count += 1;
        }
        if lakes_with_outflow.contains(&wb.id) && !lakes_with_inflow.contains(&(wb.id as i32)) {
            rep.outflowing_lakes_without_inflow += 1;
        }
        if wb.kind == WaterbodyKind::FreshwaterLake && !lakes_with_outflow.contains(&wb.id) {
            rep.freshwater_lakes_missing_outlet += 1;
        }
    }
}

/// One lake ring's self-intersections, frame edges and walls; its area in km² (0 under 3 points).
fn audit_lake_ring(w: &World<'_>, wb: &Waterbody, ring: &[[f64; 2]], rep: &mut WorldAuditReport) -> f64 {
    let bounds = &w.state.meta.bounds;
    let eps_lon = (bounds.max_lon - bounds.min_lon) * 1e-4;
    let eps_lat = (bounds.max_lat - bounds.min_lat) * 1e-4;
    let unclosed = if ring.len() >= 2 && (ring[0][0] - ring.last().unwrap()[0]).abs() < 1e-9 {
        &ring[..ring.len() - 1]
    } else {
        &ring[..]
    };
    if count_ring_self_intersections_f32(unclosed) > 0 {
        rep.lake_si_count += 1;
    }
    for &p in unclosed {
        if (p[0] - bounds.min_lon).abs() <= eps_lon
            || (p[0] - bounds.max_lon).abs() <= eps_lon
            || (p[1] - bounds.min_lat).abs() <= eps_lat
            || (p[1] - bounds.max_lat).abs() <= eps_lat
        {
            rep.lake_frame_edge_count += 1;
            break;
        }
    }
    if unclosed.len() < 3 {
        return 0.0;
    }
    let (sum, max_flat, hit_ms_border) = ring_walls(w, wb, unclosed);
    if max_flat >= 3000.0 || hit_ms_border {
        rep.lake_flat_wall_count += 1;
    }
    (sum.abs() * 0.5) / 1e6
}

/// The lake's own cells' vertex bbox `[min_x, max_x, min_y, max_y]`.
fn lake_cell_bbox(state: &WorldState, wb: &Waterbody) -> [f64; 4] {
    let (mut cmin_x, mut cmax_x) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut cmin_y, mut cmax_y) = (f64::INFINITY, f64::NEG_INFINITY);
    for c in 0..state.mesh.cell_count as usize {
        if state.cells.waterbody_id[c] == wb.id as i32 {
            let vs = state.mesh.cell_vertex_offsets[c] as usize;
            let ve = state.mesh.cell_vertex_offsets[c + 1] as usize;
            for vi in vs..ve {
                let vid = state.mesh.cell_vertex_ids[vi] as usize;
                cmin_x = cmin_x.min(state.mesh.vertex_lon[vid] as f64);
                cmax_x = cmax_x.max(state.mesh.vertex_lon[vid] as f64);
                cmin_y = cmin_y.min(state.mesh.vertex_lat[vid] as f64);
                cmax_y = cmax_y.max(state.mesh.vertex_lat[vid] as f64);
            }
        }
    }
    [cmin_x, cmax_x, cmin_y, cmax_y]
}

/// The ring's doubled signed area (m²), its longest dead-flat axis-aligned wall run (m), and
/// whether it reaches the Marching-Squares grid margin past its own cells.
fn ring_walls(w: &World<'_>, wb: &Waterbody, unclosed: &[[f64; 2]]) -> (f64, f64, bool) {
    let (state, m_lat) = (w.state, w.m_lat);
    let bounds = &state.meta.bounds;
    let r_lat = unclosed.iter().map(|p| p[1]).sum::<f64>() / unclosed.len() as f64;
    let m_lon = m_lat * (r_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
    let mut sum = 0.0;
    let mut cur_h = 0.0_f64;
    let mut cur_v = 0.0_f64;
    let mut max_flat = 0.0_f64;
    // Compute Marching-Squares grid bbox margin check & dead-flat axis-aligned wall check (< 0.5°).
    let total_area_m2 = ((bounds.max_lon - bounds.min_lon)
        * m_lat
        * (((bounds.min_lat + bounds.max_lat) * 0.5) * std::f64::consts::PI / 180.0).cos().max(0.2)
        * (bounds.max_lat - bounds.min_lat)
        * m_lat)
        .max(1.0);
    let cs_m = (total_area_m2 / (state.mesh.cell_count.max(1) as f64)).sqrt().max(500.0);
    let [cmin_x, cmax_x, cmin_y, cmax_y] = lake_cell_bbox(state, wb);
    let pad_lim_x = (cs_m * 1.55) / m_lon;
    let pad_lim_y = (cs_m * 1.55) / m_lat;
    let mut hit_ms_border = false;
    for i in 0..unclosed.len() {
        let a = unclosed[i];
        let b = unclosed[(i + 1) % unclosed.len()];
        sum += (a[0] * m_lon) * (b[1] * m_lat) - (b[0] * m_lon) * (a[1] * m_lat);
        if cmin_x.is_finite()
            && (a[0] <= cmin_x - pad_lim_x || a[0] >= cmax_x + pad_lim_x || a[1] <= cmin_y - pad_lim_y || a[1] >= cmax_y + pad_lim_y)
        {
            hit_ms_border = true;
        }
        let dx_m = ((b[0] - a[0]) * m_lon).abs();
        let dy_m = ((b[1] - a[1]) * m_lat).abs();
        let seg = fmg_worldgen::math::len2(dx_m, dy_m);
        if dy_m < seg * 0.004 && seg > 10.0 { cur_h += seg; } else { cur_h = 0.0; }
        if dx_m < seg * 0.004 && seg > 10.0 { cur_v += seg; } else { cur_v = 0.0; }
        max_flat = max_flat.max(cur_h).max(cur_v);
    }
    (sum, max_flat, hit_ms_border)
}
