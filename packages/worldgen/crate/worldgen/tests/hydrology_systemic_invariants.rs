//! Comprehensive multi-seed / multi-template automated invariant test suite for Wave 1
//! (Core Rust Hydrology, Confluences, Elevation, Ribbons, Deltas, Braids, Oxbows, Lakes & Waterfalls).

use fmg_worldgen::core::{
    compute_river_width_meters, river_vertex_width_meters, LandmassTemplate, RiverMouthKind, WaterbodyKind,
    WaterfallKind, WorldGenerationOverrides, WorldState,
};
use fmg_worldgen::gen::biomes::generate_biomes;
use fmg_worldgen::gen::hydrology::bank_cleanup::count_ring_self_intersections_f32;
use fmg_worldgen::gen::hydrology::bank_polygons::point_in_ring;
use fmg_worldgen::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use fmg_worldgen::gen::hydrology::sweep_intersect::rings_edges_intersect_sweep;
use fmg_worldgen::gen::hydrology::terrain_surface::{closest_point_on_segment, segments_cross};
use fmg_worldgen::gen::hydrology::water_boundary_index::WaterBoundaryIndex;
use fmg_worldgen::gen::polities::generate_settlements_and_polities::generate_settlements_and_polities;
use fmg_worldgen::gen::spline::Point2D;
use fmg_worldgen::gen::terrain_ground::{ground_elevation_at, TerrainGround};
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::voronoi_geom::find_nearest_cell;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;
use rustc_hash::{FxHashMap, FxHashSet};

fn build_hydro_world(seed: u32, template: LandmassTemplate, target_cell_count: u32) -> WorldState {
    let overrides = WorldGenerationOverrides {
        target_cell_count: Some(target_cell_count),
        template: Some(template),
        ..Default::default()
    };
    let mut state = initial_world_state(seed as f64, &overrides);
    generate_topology(&mut state);
    generate_climate_and_hydrology(&mut state);
    generate_biomes(&mut state);
    generate_settlements_and_polities(&mut state);
    state
}

fn dist_m(state: &WorldState, a: Point2D, b: Point2D) -> f64 {
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let mid_lat = (a[1] + b[1]) * 0.5;
    let m_lon = m_lat * (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
    ((b[0] - a[0]) * m_lon).hypot((b[1] - a[1]) * m_lat)
}

fn unpack_pts(coords: &[f32]) -> Vec<Point2D> {
    (0..coords.len() / 2)
        .map(|i| [coords[i * 2] as f64, coords[i * 2 + 1] as f64])
        .collect()
}

fn count_polyline_self_crossings(pts: &[Point2D]) -> usize {
    let n = pts.len();
    if n < 4 {
        return 0;
    }
    let mut hits = 0usize;
    for i in 0..n - 3 {
        let a = pts[i];
        let b = pts[i + 1];
        let min_ax = a[0].min(b[0]);
        let max_ax = a[0].max(b[0]);
        let min_ay = a[1].min(b[1]);
        let max_ay = a[1].max(b[1]);
        for j in (i + 2)..n - 1 {
            let c = pts[j];
            let d = pts[j + 1];
            if c[0].max(d[0]) < min_ax || c[0].min(d[0]) > max_ax || c[1].max(d[1]) < min_ay || c[1].min(d[1]) > max_ay {
                continue;
            }
            if segments_cross(a, b, c, d) {
                hits += 1;
            }
        }
    }
    hits
}

fn max_turn_angle_deg(state: &WorldState, pts: &[Point2D]) -> f64 {
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let mut worst = 0.0_f64;
    for i in 1..pts.len().saturating_sub(1) {
        let a = pts[i - 1];
        let b = pts[i];
        let c = pts[i + 1];
        let m_lon = m_lat * (b[1] * std::f64::consts::PI / 180.0).cos().max(0.15);
        let ax = (b[0] - a[0]) * m_lon;
        let ay = (b[1] - a[1]) * m_lat;
        let bx = (c[0] - b[0]) * m_lon;
        let by = (c[1] - b[1]) * m_lat;
        let la = ax.hypot(ay);
        let lb = bx.hypot(by);
        if la < 1.0 || lb < 1.0 {
            continue;
        }
        let cos_t = ((ax * bx + ay * by) / (la * lb)).clamp(-1.0, 1.0);
        let deg = cos_t.acos().to_degrees();
        if deg > worst {
            worst = deg;
        }
    }
    worst
}

fn polyline_len_m(state: &WorldState, pts: &[Point2D]) -> f64 {
    pts.windows(2).map(|w| dist_m(state, w[0], w[1])).sum()
}

/// Counts significant lateral heading sign reversals (inflection points with unwrapped heading
/// excursion `>= min_bend_deg`) along `pts`, returning `(reversals, total_len_m)`.
fn count_heading_reversals(state: &WorldState, pts: &[Point2D], min_bend_deg: f64) -> (usize, f64) {
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let total_len = polyline_len_m(state, pts);
    if pts.len() < 4 {
        return (0, total_len);
    }
    let mut unwrapped = Vec::with_capacity(pts.len() - 1);
    let mut prev_a: Option<f64> = None;
    let mut acc_a = 0.0_f64;
    for w in pts.windows(2) {
        let mid_lat = (w[0][1] + w[1][1]) * 0.5;
        let m_lon = m_lat * (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
        let dx = (w[1][0] - w[0][0]) * m_lon;
        let dy = (w[1][1] - w[0][1]) * m_lat;
        if dx.hypot(dy) < 5.0 {
            continue;
        }
        let a = dy.atan2(dx).to_degrees();
        if let Some(pa) = prev_a {
            let mut d = a - pa;
            while d > 180.0 {
                d -= 360.0;
            }
            while d <= -180.0 {
                d += 360.0;
            }
            acc_a += d;
        } else {
            acc_a = a;
        }
        prev_a = Some(a);
        unwrapped.push(acc_a);
    }
    if unwrapped.len() < 3 {
        return (0, total_len);
    }
    let mut dir = 0i8;
    let mut min_v = unwrapped[0];
    let mut max_v = unwrapped[0];
    let mut ext = unwrapped[0];
    let mut reversals = 0usize;
    for &v in &unwrapped[1..] {
        match dir {
            0 => {
                min_v = min_v.min(v);
                max_v = max_v.max(v);
                if v - min_v >= min_bend_deg {
                    dir = 1;
                    ext = v;
                } else if max_v - v >= min_bend_deg {
                    dir = -1;
                    ext = v;
                }
            }
            1 => {
                if v > ext {
                    ext = v;
                } else if ext - v >= min_bend_deg {
                    reversals += 1;
                    dir = -1;
                    ext = v;
                }
            }
            _ => {
                if v < ext {
                    ext = v;
                } else if v - ext >= min_bend_deg {
                    reversals += 1;
                    dir = 1;
                    ext = v;
                }
            }
        }
    }
    (reversals, total_len)
}

fn fan_spread_deg_from(state: &WorldState, apex: Point2D, mouths: &[Point2D]) -> f64 {
    if mouths.len() < 2 {
        return 0.0;
    }
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let m_lon = m_lat * (apex[1] * std::f64::consts::PI / 180.0).cos().max(0.15);
    let mut angs: Vec<f64> = mouths
        .iter()
        .map(|m| ((m[1] - apex[1]) * m_lat).atan2((m[0] - apex[0]) * m_lon))
        .collect();
    angs.sort_by(|a, b| a.total_cmp(b));
    let mut max_gap = 0.0_f64;
    for i in 0..angs.len() {
        let next = if i + 1 < angs.len() { angs[i + 1] } else { angs[0] + std::f64::consts::TAU };
        max_gap = max_gap.max(next - angs[i]);
    }
    (std::f64::consts::TAU - max_gap).to_degrees().max(0.0)
}

struct WorldAuditReport {
    poly_si_count: usize,
    island_si_count: usize,
    centerline_si_count: usize,
    sharp_bend_violations: usize,
    max_sharp_deg: f64,
    cross_river_delta_hits: usize,
    overlapping_mouth_spans: usize,
    missing_blend_end: usize,
    cell_uphill_violations: usize,
    max_cell_uphill_m: f64,
    ground_uphill_violations: usize,
    max_ground_uphill_m: f64,
    mouth_reentry_violations: usize,
    dry_mouth_stubs: usize,
    confluence_flare_violations: usize,
    confluence_inversion_violations: usize,
    confluence_parent_pinch_violations: usize,
    confluence_angle_violations: usize,
    max_conf_width_ratio: f64,
    max_inland_width_m: f64,
    median_inland_width_m: f64,
    estuary_ratio_violations: usize,
    oxbow_count: usize,
    oxbow_vkink_violations: usize,
    island_hole_count: usize,
    wf_kinds: FxHashMap<String, usize>,
    wf_crest_errors: usize,
    lake_count: usize,
    lake_si_count: usize,
    lake_frame_edge_count: usize,
    lake_flat_wall_count: usize,
    bad_tarn_count: usize,
    outflowing_lakes_without_inflow: usize,
    non_monotonic_discharge: usize,
    mouth_graze_count: usize,
    braid_zone_count: usize,
    ria_count: usize,
    delta_count: usize,
    delta_straight_arm_count: usize,
    delta_acute_mouth_count: usize,
    delta_width_step_violations: usize,
    delta_corrugation_violations: usize,
    delta_low_mouth_count: usize,
    delta_mouths_per_delta: Vec<usize>,
    delta_fan_spreads_deg: Vec<f64>,
    delta_min_sinu: f64,
    delta_max_sinu: f64,
    delta_max_rev_per_10km: f64,
    orphan_confluence_count: usize,
    confluence_endpoint_gap_count: usize,
    river_river_x_crossings: usize,
    oxbow_river_intersections: usize,
    oxbow_near_mouth_violations: usize,
    oxbow_shape_violations: usize,
    freshwater_lakes_missing_outlet: usize,
    braid_outside_poly_violations: usize,
    coastal_lasso_violations: usize,
    delta_arm_retouch_violations: usize,
}

fn audit_world(state: &WorldState) -> WorldAuditReport {
    let tg = TerrainGround::new();
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let wb_index = WaterBoundaryIndex::new(state, m_lat);
    let map_w_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let area_factor = ((map_w_km / 3200.0).powi(2)).clamp(0.25, 2.25);

    let mut rep = WorldAuditReport {
        poly_si_count: 0,
        island_si_count: 0,
        centerline_si_count: 0,
        sharp_bend_violations: 0,
        max_sharp_deg: 0.0,
        cross_river_delta_hits: 0,
        overlapping_mouth_spans: 0,
        missing_blend_end: 0,
        cell_uphill_violations: 0,
        max_cell_uphill_m: 0.0,
        ground_uphill_violations: 0,
        max_ground_uphill_m: 0.0,
        mouth_reentry_violations: 0,
        dry_mouth_stubs: 0,
        confluence_flare_violations: 0,
        confluence_inversion_violations: 0,
        confluence_parent_pinch_violations: 0,
        confluence_angle_violations: 0,
        max_conf_width_ratio: 0.0,
        max_inland_width_m: 0.0,
        median_inland_width_m: 0.0,
        estuary_ratio_violations: 0,
        oxbow_count: 0,
        oxbow_vkink_violations: 0,
        island_hole_count: 0,
        wf_kinds: FxHashMap::default(),
        wf_crest_errors: 0,
        lake_count: 0,
        lake_si_count: 0,
        lake_frame_edge_count: 0,
        lake_flat_wall_count: 0,
        bad_tarn_count: 0,
        outflowing_lakes_without_inflow: 0,
        non_monotonic_discharge: 0,
        mouth_graze_count: 0,
        braid_zone_count: 0,
        ria_count: 0,
        delta_count: 0,
        delta_straight_arm_count: 0,
        delta_acute_mouth_count: 0,
        delta_width_step_violations: 0,
        delta_corrugation_violations: 0,
        delta_low_mouth_count: 0,
        delta_mouths_per_delta: Vec::new(),
        delta_fan_spreads_deg: Vec::new(),
        delta_min_sinu: f64::INFINITY,
        delta_max_sinu: 0.0,
        delta_max_rev_per_10km: 0.0,
        orphan_confluence_count: 0,
        confluence_endpoint_gap_count: 0,
        river_river_x_crossings: 0,
        oxbow_river_intersections: 0,
        oxbow_near_mouth_violations: 0,
        oxbow_shape_violations: 0,
        freshwater_lakes_missing_outlet: 0,
        braid_outside_poly_violations: 0,
        coastal_lasso_violations: 0,
        delta_arm_retouch_violations: 0,
    };

    let mut river_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    let mut stem_pts_all: Vec<Vec<Point2D>> = Vec::with_capacity(state.rivers.len());
    let mut river_median_widths: Vec<f64> = Vec::new();
    for (ri, r) in state.rivers.iter().enumerate() {
        river_by_id.insert(r.id, ri);
        stem_pts_all.push(unpack_pts(&r.coordinates));
    }

    for (ri, r) in state.rivers.iter().enumerate() {
        let pts = &stem_pts_all[ri];
        let vc = pts.len();
        if vc < 2 {
            continue;
        }

        // 1. Centerline self-intersections, sharp bends & monotonic discharge.
        for k in 1..r.discharge_at_vertex.len() {
            if (r.discharge_at_vertex[k] as f64) < (r.discharge_at_vertex[k - 1] as f64) - 1e-4 {
                rep.non_monotonic_discharge += 1;
            }
        }
        rep.centerline_si_count += count_polyline_self_crossings(pts);
        let max_t = max_turn_angle_deg(state, pts);
        if max_t > rep.max_sharp_deg {
            rep.max_sharp_deg = max_t;
        }
        if max_t > 76.0 {
            rep.sharp_bend_violations += 1;
        }

        // 2. Water polygon self-intersections & oxbow counting.
        if let Some(ref wps) = r.water_polygons {
            for wp in wps {
                let outer = unpack_pts(&wp.outer_ring);
                if count_ring_self_intersections_f32(&outer) > 0 {
                    rep.poly_si_count += 1;
                }
                rep.island_hole_count += wp.islands.len();
                for isl in &wp.islands {
                    let ir = unpack_pts(isl);
                    if count_ring_self_intersections_f32(&ir) > 0 {
                        rep.island_si_count += 1;
                    }
                }
                // Count detached oxbows (mouth_target == 1, all blend == 0, non-lake river or far from river mouth/head)
                // and verify ZERO V-kink cutoffs (`interior angle < 115°`, i.e., `turn > 65°`) along the adjacent live channel.
                if wp.mouth_target == 1 && wp.islands.is_empty() && wp.outer_mouth_blend.iter().all(|&b| b == 0.0) {
                    if let Some(&p0) = outer.first() {
                        let d_live = pts.iter().map(|&lp| dist_m(state, p0, lp)).fold(f64::INFINITY, f64::min);
                        if d_live >= 40.0 {
                            rep.oxbow_count += 1;
                            let ox_c = [
                                outer.iter().map(|p| p[0]).sum::<f64>() / outer.len().max(1) as f64,
                                outer.iter().map(|p| p[1]).sum::<f64>() / outer.len().max(1) as f64,
                            ];
                            for k in 1..pts.len().saturating_sub(1) {
                                if dist_m(state, pts[k], ox_c) <= 3200.0 {
                                    let turn = max_turn_angle_deg(state, &pts[k - 1..=k + 1]);
                                    if 180.0 - turn < 115.0 {
                                        rep.oxbow_vkink_violations += 1;
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // 3. mouthBlendAtVertex contract.
        if r.mouth_waterbody_id >= 0 {
            match &r.mouth_blend_at_vertex {
                Some(b) if b.len() == vc && b.last().copied().unwrap_or(0.0) >= 0.95 => {}
                _ => rep.missing_blend_end += 1,
            }
            // Rendered shoreline entry & zero ocean-to-land re-entry.
            let tip = pts[vc - 1];
            if !wb_index.is_inside_target_water(state, tip, r.mouth_waterbody_id) {
                rep.dry_mouth_stubs += 1;
            }
            let mut entered_mouth = false;
            let start_i = if r.source_lake_waterbody_id.is_some() { 3.min(vc - 1) } else { 0 };
            for k in start_i..vc {
                let in_w = wb_index.is_inside_target_water(state, pts[k], r.mouth_waterbody_id);
                if in_w {
                    entered_mouth = true;
                } else if entered_mouth {
                    rep.mouth_reentry_violations += 1;
                    break;
                }
            }
        }

        // 4. Inland fluvial width calibration & estuary ratio.
        let mut dist_back = vec![0.0_f64; vc];
        for k in (0..vc - 1).rev() {
            dist_back[k] = dist_back[k + 1] + dist_m(state, pts[k], pts[k + 1]);
        }
        for k in 0..vc {
            let w = river_vertex_width_meters(r, k, map_w_km);
            let q = r.discharge_at_vertex[k] as f64;
            if r.mouth_waterbody_id < 0 || dist_back[k] > 70_000.0 {
                if w > rep.max_inland_width_m {
                    rep.max_inland_width_m = w;
                }
                let bound = (14.5 * (q.max(0.05) * area_factor).sqrt()).max(12.0);
                assert!(
                    w <= bound.min(425.0) + 1.0,
                    "Inland width violation on river {} v{}: w={:.1} > bound={:.1} (q={:.1})",
                    r.id, k, w, bound, q
                );
            }
        }
        if vc > 2 {
            river_median_widths.push(river_vertex_width_meters(r, vc / 2, map_w_km));
        }
        if r.mouth_kind == Some(RiverMouthKind::Ria) {
            rep.ria_count += 1;
        }
        if r.mouth_kind == Some(RiverMouthKind::Delta) {
            rep.delta_count += 1;
            if let Some(ref wv) = r.width_meters_at_vertex {
                // Check apex & delta-tail per-vertex width steps (must be <= 12% per vertex!).
                for k in 1..wv.len() {
                    if dist_back[k] > 65_000.0 {
                        continue;
                    }
                    let prev = wv[k - 1] as f64;
                    let cur = wv[k] as f64;
                    if prev > 20.0 && (cur - prev).abs() / prev > 0.12 {
                        rep.delta_width_step_violations += 1;
                    }
                }
            }
            // Audit delta fan spread, coastal mouth count, and primary tail sinuosity / corrugation!
            let mut coastal_mouths: Vec<Point2D> = Vec::new();
            if vc >= 2 {
                coastal_mouths.push(pts[vc - 2]);
            }
            let mut apex_v = vc.saturating_sub(1);
            if let Some(ref chs) = r.channels {
                for ch in chs {
                    if ch.kind != fmg_worldgen::core::RiverChannelKind::Delta {
                        continue;
                    }
                    let cpts = unpack_pts(&ch.coordinates);
                    if cpts.len() >= 2 {
                        if let Some((best_k, _)) = pts
                            .iter()
                            .enumerate()
                            .min_by(|(_, a), (_, b)| dist_m(state, **a, cpts[0]).total_cmp(&dist_m(state, **b, cpts[0])))
                        {
                            apex_v = apex_v.min(best_k);
                        }
                        if ch.mouth_waterbody_id >= 0 {
                            coastal_mouths.push(cpts[cpts.len() - 2]);
                        }
                    }
                }
            }
            if coastal_mouths.len() < 2 {
                rep.delta_low_mouth_count += 1;
            }
            rep.delta_mouths_per_delta.push(coastal_mouths.len());
            if apex_v < vc {
                rep.delta_fan_spreads_deg.push(fan_spread_deg_from(state, pts[apex_v], &coastal_mouths));
                let tail = &pts[apex_v..];
                let tlen = polyline_len_m(state, tail);
                if tail.len() >= 4 && tlen >= 4500.0 {
                    let tstr = dist_m(state, tail[0], *tail.last().unwrap()).max(1.0);
                    let sinu = tlen / tstr;
                    rep.delta_min_sinu = rep.delta_min_sinu.min(sinu);
                    rep.delta_max_sinu = rep.delta_max_sinu.max(sinu);
                    if sinu < 1.035 {
                        rep.delta_straight_arm_count += 1;
                    }
                }
                if tlen >= 5000.0 {
                    let (revs, len_m) = count_heading_reversals(state, tail, 10.0);
                    let rev_per_10k = (revs as f64) * 10_000.0 / len_m.max(1.0);
                    rep.delta_max_rev_per_10km = rep.delta_max_rev_per_10km.max(rev_per_10k);
                    if revs >= 1 && (len_m / (revs as f64)) < 2600.0 {
                        rep.delta_corrugation_violations += 1;
                    }
                }
            }
        }
        // Check non-delta ocean mouths for near-mouth coastline grazing (`d <= half_w` upstream of final approach).
        if r.mouth_waterbody_id == 0 && r.mouth_kind != Some(RiverMouthKind::Delta) {
            for k in 0..vc.saturating_sub(3) {
                if dist_back[k] < 650.0 || dist_back[k] > 12_000.0 {
                    continue;
                }
                let hw = river_vertex_width_meters(r, k, map_w_km) * 0.5;
                if wb_index.has_shoreline_within(pts[k], hw.max(20.0), 0) {
                    rep.mouth_graze_count += 1;
                    break;
                }
            }
        }
        if let Some(ref chs) = r.channels {
            if chs.iter().any(|c| c.kind == fmg_worldgen::core::RiverChannelKind::Braid) {
                rep.braid_zone_count += 1;
            }
        }
        if r.mouth_kind == Some(RiverMouthKind::Estuary) {
            let w_mouth = river_vertex_width_meters(r, vc.saturating_sub(2), map_w_km);
            let q_mouth = *r.discharge_at_vertex.last().unwrap_or(&50.0) as f64;
            let w_fluv = compute_river_width_meters(q_mouth, map_w_km);
            let ratio = w_mouth / w_fluv.max(1.0);
            if w_mouth > 2800.0 || ratio < 1.5 || ratio > 5.5 {
                rep.estuary_ratio_violations += 1;
            }
        }

        // 5. Monotonic elevation (discrete Voronoi + continuous TerrainGround) on main stem & channels.
        let check_elev_mono = |poly_pts: &[Point2D], rep: &mut WorldAuditReport| {
            let mut run_cell = f64::INFINITY;
            let mut run_ground = f64::INFINITY;
            let mut hint = 0usize;
            for &p in poly_pts {
                hint = find_nearest_cell(&state.mesh, p[0], p[1], hint as f64);
                if state.cells.waterbody_id[hint] != -1 {
                    continue;
                }
                let ce = state.cells.elevation_meters[hint] as f64;
                if ce < 0.0 {
                    continue;
                }
                if run_cell.is_infinite() {
                    run_cell = ce;
                } else if ce > run_cell + 0.02 {
                    rep.cell_uphill_violations += 1;
                    rep.max_cell_uphill_m = rep.max_cell_uphill_m.max(ce - run_cell);
                } else {
                    run_cell = ce;
                }
                let ge = ground_elevation_at(&tg, state, p[0], p[1]);
                if ge >= 0.0 {
                    if run_ground.is_infinite() {
                        run_ground = ge;
                    } else if ge > run_ground + 1.05 {
                        if rep.ground_uphill_violations < 3 {
                            use fmg_worldgen::core::terrain_surface::ground_candidates_of::{
                                ground_candidates_of, GROUND_CAND_STRIDE,
                            };
                            let grd = tg.get(state);
                            let cands = ground_candidates_of(state, &grd.field, hint as u32, &grd.table);
                            let mut hi = Vec::new();
                            for kk in 0..cands.count {
                                let b = kk * GROUND_CAND_STRIDE;
                                let nb = cands.ids[kk] as usize;
                                let dx = p[0] - cands.data[b + 1] as f64;
                                let dy = p[1] - cands.data[b + 2] as f64;
                                let rad = cands.data[b + 3] as f64;
                                let d = dx.hypot(dy);
                                let h0 = cands.data[b + 4] as f64;
                                let pl = h0 + cands.data[b + 5] as f64 * dx + cands.data[b + 6] as f64 * dy;
                                if d < rad && (h0 > run_ground + 0.5 || pl > run_ground + 0.5) {
                                    hi.push(format!("nb={nb}(wb={} h0={h0:.1} pl={pl:.1} d/r={:.2})", state.cells.waterbody_id[nb], d / rad));
                                }
                            }
                            eprintln!("  [gndUp diag] r={} c={hint} ce={ce:.2} ge={ge:.2} run={run_ground:.2} hi={hi:?}", r.id);
                        }
                        rep.ground_uphill_violations += 1;
                        rep.max_ground_uphill_m = rep.max_ground_uphill_m.max(ge - run_ground);
                    } else {
                        run_ground = ge;
                    }
                }
            }
        };
        check_elev_mono(pts, &mut rep);

        // 6. Channels: self-intersections, elevation monotonicity, cross-river delta collisions, overlapping mouth spans.
        let mut river_mouth_spans: Vec<([f64; 2], f64)> = Vec::new();
        if let Some([a, b]) = r.mouth_opening_span {
            let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
            river_mouth_spans.push((mid, dist_m(state, a, b) * 0.5));
        }
        if let Some(ref chs) = r.channels {
            for ch in chs {
                let cpts = unpack_pts(&ch.coordinates);
                rep.centerline_si_count += count_polyline_self_crossings(&cpts);
                check_elev_mono(&cpts, &mut rep);
                if let Some([a, b]) = ch.mouth_opening_span {
                    let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
                    river_mouth_spans.push((mid, dist_m(state, a, b) * 0.5));
                }
                if ch.kind == fmg_worldgen::core::RiverChannelKind::Delta {
                    // Check delta distributary sinuosity (>= 1.035 for arms >= 4.5 km), anti-corrugation
                    // (avg half-wavelength between >= 10° heading reversals >= 2600 m for arms >= 5 km),
                    // and coastal incidence (>= 35°).
                    let clen = polyline_len_m(state, &cpts);
                    let straight = dist_m(state, cpts[0], *cpts.last().unwrap()).max(1.0);
                    if clen >= 4500.0 {
                        let sinu = clen / straight;
                        rep.delta_min_sinu = rep.delta_min_sinu.min(sinu);
                        rep.delta_max_sinu = rep.delta_max_sinu.max(sinu);
                        if sinu < 1.035 {
                            rep.delta_straight_arm_count += 1;
                        }
                    }
                    if clen >= 5000.0 {
                        let (revs, len_m) = count_heading_reversals(state, &cpts, 10.0);
                        let rev_per_10k = (revs as f64) * 10_000.0 / len_m.max(1.0);
                        rep.delta_max_rev_per_10km = rep.delta_max_rev_per_10km.max(rev_per_10k);
                        if revs >= 1 && (len_m / (revs as f64)) < 2600.0 {
                            rep.delta_corrugation_violations += 1;
                        }
                    }
                    if ch.mouth_waterbody_id == 0 && cpts.len() >= 3 {
                        let sp = cpts[cpts.len() - 2];
                        let pp = cpts[cpts.len() - 3];
                        if let Some((_, _, _, wn, _)) = wb_index.nearest_ring_point_and_normal(state, sp, 500.0, 0) {
                            let m_lon = m_lat * (sp[1] * std::f64::consts::PI / 180.0).cos().max(0.15);
                            let vx = (sp[0] - pp[0]) * m_lon;
                            let vy = (sp[1] - pp[1]) * m_lat;
                            let vl = vx.hypot(vy).max(1.0);
                            let inc_deg = ((vx * wn[0] + vy * wn[1]) / vl).abs().clamp(0.0, 1.0).asin().to_degrees();
                            if inc_deg < 35.0 {
                                rep.delta_acute_mouth_count += 1;
                            }
                        }
                    }
                    for (other_ri, other_pts) in stem_pts_all.iter().enumerate() {
                        if other_ri == ri {
                            continue;
                        }
                        'cross: for w1 in cpts.windows(2) {
                            for w2 in other_pts.windows(2) {
                                if segments_cross(w1[0], w1[1], w2[0], w2[1]) {
                                    rep.cross_river_delta_hits += 1;
                                    break 'cross;
                                }
                            }
                        }
                    }
                }
            }
        }
        for i in 0..river_mouth_spans.len() {
            for j in (i + 1)..river_mouth_spans.len() {
                let d = dist_m(state, river_mouth_spans[i].0, river_mouth_spans[j].0);
                if d <= 1.05 * (river_mouth_spans[i].1 + river_mouth_spans[j].1) {
                    rep.overlapping_mouth_spans += 1;
                }
            }
        }

        // 7. Confluence mass/width conservation, orphan/gap check & acute angle.
        if r.mouth_waterbody_id == -1 {
            if let (Some(pid), Some(cvi)) = (r.parent_river_id, r.confluence_vertex_index) {
                if let Some(&pi) = river_by_id.get(&pid) {
                    let p_pts = &stem_pts_all[pi];
                    let vc_p = (cvi as usize).min(p_pts.len().saturating_sub(1));
                    let gap = dist_m(state, pts[vc - 1], p_pts[vc_p]);
                    if gap > 1.5 {
                        rep.confluence_endpoint_gap_count += 1;
                    }
                } else {
                    rep.orphan_confluence_count += 1;
                }
            } else {
                rep.orphan_confluence_count += 1;
            }
        }
        if let (Some(pid), Some(cvi)) = (r.parent_river_id, r.confluence_vertex_index) {
            if let Some(&pi) = river_by_id.get(&pid) {
                let parent = &state.rivers[pi];
                let p_pts = &stem_pts_all[pi];
                let vc_p = (cvi as usize).min(p_pts.len().saturating_sub(1));
                let ref_i = vc.saturating_sub(26);
                let q_last = r.discharge_at_vertex[vc - 1] as f64;
                let q_ref = r.discharge_at_vertex[ref_i] as f64;
                if q_last > q_ref * 1.18 + 0.2 {
                    rep.confluence_flare_violations += 1;
                }
                let w_last = river_vertex_width_meters(r, vc - 1, map_w_km);
                let w_ref = river_vertex_width_meters(r, ref_i, map_w_km);
                let w_p_down = river_vertex_width_meters(parent, (vc_p + 2).min(p_pts.len() - 1), map_w_km);
                let w_p_up = river_vertex_width_meters(parent, vc_p.saturating_sub(3), map_w_km);
                if w_p_down > 1.0 {
                    rep.max_conf_width_ratio = rep.max_conf_width_ratio.max(w_last / w_p_down);
                }
                if w_last > w_p_down * 1.05 || w_last > w_ref * 1.24 {
                    rep.confluence_inversion_violations += 1;
                }
                if w_p_down < w_p_up * 0.96 {
                    rep.confluence_parent_pinch_violations += 1;
                }
                // Downstream entry angle over final ~600-800 m of tributary vs parent tangent at `vc_p`.
                if vc >= 3 && p_pts.len() >= 3 {
                    let mut back = vc - 2;
                    while back > 0 && dist_m(state, pts[back], pts[vc - 1]) < 650.0 {
                        back -= 1;
                    }
                    let m_lon = m_lat * (pts[vc - 1][1] * std::f64::consts::PI / 180.0).cos().max(0.15);
                    let tx = (pts[vc - 1][0] - pts[back][0]) * m_lon;
                    let ty = (pts[vc - 1][1] - pts[back][1]) * m_lat;
                    let p0 = p_pts[vc_p.saturating_sub(2)];
                    let p1 = p_pts[(vc_p + 2).min(p_pts.len() - 1)];
                    let px = (p1[0] - p0[0]) * m_lon;
                    let py = (p1[1] - p0[1]) * m_lat;
                    let tl = tx.hypot(ty).max(1.0);
                    let pl = px.hypot(py).max(1.0);
                    let ang = ((tx * px + ty * py) / (tl * pl)).clamp(-1.0, 1.0).acos().to_degrees();
                    if ang > 80.0 {
                        rep.confluence_angle_violations += 1;
                    }
                }
            }
        }
    }

    // 8. Waterfalls.
    if let Some(ref wfs) = state.waterfalls {
        for wf in wfs {
            let k = match wf.kind {
                WaterfallKind::Plunge => "plunge",
                WaterfallKind::Cataract => "cataract",
                WaterfallKind::Cascade => "cascade",
                WaterfallKind::Rapids => "rapids",
            };
            *rep.wf_kinds.entry(k.to_string()).or_insert(0) += 1;
            if let Some(&ri) = river_by_id.get(&wf.river_id) {
                let pts = &stem_pts_all[ri];
                let vi = (wf.vertex_index as usize).min(pts.len().saturating_sub(1));
                let err = dist_m(state, [wf.lon, wf.lat], pts[vi]);
                if err > 15.0 {
                    rep.wf_crest_errors += 1;
                }
            }
        }
    }

    // 9. Lakes: zero frame edges, zero SI, geomorphic naming, outflowing lakes have inflows.
    let bounds = &state.meta.bounds;
    let eps_lon = (bounds.max_lon - bounds.min_lon) * 1e-4;
    let eps_lat = (bounds.max_lat - bounds.min_lat) * 1e-4;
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
            if unclosed.len() >= 3 {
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
                let pad_lim_x = (cs_m * 1.55) / m_lon;
                let pad_lim_y = (cs_m * 1.55) / m_lat;
                let mut hit_ms_border = false;
                for i in 0..unclosed.len() {
                    let a = unclosed[i];
                    let b = unclosed[(i + 1) % unclosed.len()];
                    sum += (a[0] * m_lon) * (b[1] * m_lat) - (b[0] * m_lon) * (a[1] * m_lat);
                    if cmin_x.is_finite()
                        && (a[0] <= cmin_x - pad_lim_x
                            || a[0] >= cmax_x + pad_lim_x
                            || a[1] <= cmin_y - pad_lim_y
                            || a[1] >= cmax_y + pad_lim_y)
                    {
                        hit_ms_border = true;
                    }
                    let dx_m = ((b[0] - a[0]) * m_lon).abs();
                    let dy_m = ((b[1] - a[1]) * m_lat).abs();
                    let seg = dx_m.hypot(dy_m);
                    if dy_m < seg * 0.004 && seg > 10.0 { cur_h += seg; } else { cur_h = 0.0; }
                    if dx_m < seg * 0.004 && seg > 10.0 { cur_v += seg; } else { cur_v = 0.0; }
                    max_flat = max_flat.max(cur_h).max(cur_v);
                }
                if max_flat >= 3000.0 || hit_ms_border {
                    rep.lake_flat_wall_count += 1;
                }
                area_km2 += (sum.abs() * 0.5) / 1e6;
            }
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

    // 10. Wave 6A systemic invariants: global river-river X-crossings, oxbow geometry/disjointness,
    //     braid containment, coastal lassos, and delta sibling arm finite-width clearance.
    audit_wave6a_hydro_invariants(state, &stem_pts_all, &river_by_id, map_w_km, &mut rep);

    if !river_median_widths.is_empty() {
        river_median_widths.sort_by(|a, b| a.total_cmp(b));
        rep.median_inland_width_m = river_median_widths[river_median_widths.len() / 2];
    }

    rep
}

fn print_report(label: &str, state: &WorldState, rep: &WorldAuditReport) {
    let sinu_str = if rep.delta_max_sinu > 0.0 {
        format!("{:.3}..{:.3}", rep.delta_min_sinu, rep.delta_max_sinu)
    } else {
        "-".to_string()
    };
    let spread_str: Vec<String> = rep.delta_fan_spreads_deg.iter().map(|d| format!("{d:.1}°")).collect();
    println!(
        "[{label}] rivers={} lakes={} braids={} rias={} deltas={} mouths={:?} fanSpread=[{}] sinu={} maxRev10k={:.2} deltaCorr={} oxbows={} graze={} lakeFlat={} deltaStr={} deltaInc={} deltaStep={} polySI={} islSI={} lineSI={} sharp={} (max={:.1}°) deltaX={} overlapSpan={} badBlend={} cellUp={} gndUp={} reentry={} dryStub={} confBad={}/{}/{}/{} estBad={} lakeSI={} lakeFrame={} w6a(orph={},gap={},rX={},oxX={},oxM={},oxS={},lakeNoOut={},braidOut={},lasso={},dRetouch={}) wf={:?}",
        state.rivers.len(),
        rep.lake_count,
        rep.braid_zone_count,
        rep.ria_count,
        rep.delta_count,
        rep.delta_mouths_per_delta,
        spread_str.join(","),
        sinu_str,
        rep.delta_max_rev_per_10km,
        rep.delta_corrugation_violations,
        rep.oxbow_count,
        rep.mouth_graze_count,
        rep.lake_flat_wall_count,
        rep.delta_straight_arm_count,
        rep.delta_acute_mouth_count,
        rep.delta_width_step_violations,
        rep.poly_si_count,
        rep.island_si_count,
        rep.centerline_si_count,
        rep.sharp_bend_violations,
        rep.max_sharp_deg,
        rep.cross_river_delta_hits,
        rep.overlapping_mouth_spans,
        rep.missing_blend_end,
        rep.cell_uphill_violations,
        rep.ground_uphill_violations,
        rep.mouth_reentry_violations,
        rep.dry_mouth_stubs,
        rep.confluence_flare_violations,
        rep.confluence_inversion_violations,
        rep.confluence_parent_pinch_violations,
        rep.confluence_angle_violations,
        rep.estuary_ratio_violations,
        rep.lake_si_count,
        rep.lake_frame_edge_count,
        rep.orphan_confluence_count,
        rep.confluence_endpoint_gap_count,
        rep.river_river_x_crossings,
        rep.oxbow_river_intersections,
        rep.oxbow_near_mouth_violations,
        rep.oxbow_shape_violations,
        rep.freshwater_lakes_missing_outlet,
        rep.braid_outside_poly_violations,
        rep.coastal_lasso_violations,
        rep.delta_arm_retouch_violations,
        rep.wf_kinds,
    );
}

fn assert_core_invariants(label: &str, rep: &WorldAuditReport) {
    assert_eq!(rep.poly_si_count, 0, "{label}: self-intersecting river water polygons");
    assert_eq!(rep.island_si_count, 0, "{label}: self-intersecting river islands");
    assert_eq!(rep.centerline_si_count, 0, "{label}: self-intersecting river/channel centerlines");
    assert_eq!(rep.sharp_bend_violations, 0, "{label}: sharp bends > 76° (max {:.1}°)", rep.max_sharp_deg);
    assert_eq!(rep.cross_river_delta_hits, 0, "{label}: cross-river delta collisions");
    assert_eq!(rep.overlapping_mouth_spans, 0, "{label}: overlapping mouthOpeningSpans");
    assert_eq!(rep.missing_blend_end, 0, "{label}: missing or invalid mouthBlendAtVertex");
    assert_eq!(rep.cell_uphill_violations, 0, "{label}: cell uphill flow (max {:.2}m)", rep.max_cell_uphill_m);
    assert_eq!(rep.ground_uphill_violations, 0, "{label}: TerrainGround uphill flow (max {:.2}m)", rep.max_ground_uphill_m);
    assert_eq!(rep.mouth_reentry_violations, 0, "{label}: ocean/lake-to-land mouth re-entry");
    assert_eq!(rep.dry_mouth_stubs, 0, "{label}: dry-land mouth stubs");
    assert_eq!(rep.confluence_flare_violations, 0, "{label}: tributary discharge trumpet-flares");
    assert_eq!(rep.confluence_inversion_violations, 0, "{label}: tributary width inversions");
    assert_eq!(rep.confluence_parent_pinch_violations, 0, "{label}: parent downstream width pinches");
    assert_eq!(rep.confluence_angle_violations, 0, "{label}: obtuse confluence angles > 80°");
    assert_eq!(rep.estuary_ratio_violations, 0, "{label}: estuary proportion violations");
    assert_eq!(rep.wf_crest_errors, 0, "{label}: waterfall crest-to-vertex offset > 15m");
    assert_eq!(rep.lake_si_count, 0, "{label}: self-intersecting lake polygons");
    assert_eq!(rep.lake_frame_edge_count, 0, "{label}: map-frame 90° box lake edges");
    assert_eq!(rep.lake_flat_wall_count, 0, "{label}: lake axis-aligned flat walls >= 3 km");
    assert_eq!(rep.bad_tarn_count, 0, "{label}: lowland/large Tarn misnaming");
    assert_eq!(rep.outflowing_lakes_without_inflow, 0, "{label}: outflowing lakes without inflow river");
    assert_eq!(rep.non_monotonic_discharge, 0, "{label}: non-monotonic main-stem river discharge");
    assert_eq!(rep.mouth_graze_count, 0, "{label}: near-mouth ocean coastline-grazing loops");
    assert_eq!(rep.delta_straight_arm_count, 0, "{label}: straight delta distributary arms >= 4.5 km (sinu < 1.035)");
    assert_eq!(rep.delta_corrugation_violations, 0, "{label}: corrugated high-frequency delta arms (avg half-wave < 2600 m)");
    assert_eq!(rep.delta_low_mouth_count, 0, "{label}: collapsed delta with < 2 coastal mouths");
    assert_eq!(rep.delta_acute_mouth_count, 0, "{label}: acute grazing delta coastal mouths (< 35°)");
    assert_eq!(rep.delta_width_step_violations, 0, "{label}: abrupt delta apex/fork width steps (> 12%)");
    assert_eq!(rep.oxbow_vkink_violations, 0, "{label}: V-kink oxbow cutoffs (interior angle < 115°)");
    assert_eq!(rep.orphan_confluence_count, 0, "{label}: orphan confluences (mouth_wid == -1 with no parent)");
    assert_eq!(rep.confluence_endpoint_gap_count, 0, "{label}: confluence endpoint gaps > 1.5 m from parent");
    assert_eq!(rep.river_river_x_crossings, 0, "{label}: global river-river interior X-crossings");
    assert_eq!(rep.oxbow_river_intersections, 0, "{label}: oxbow intersecting a river/channel/polygon");
    assert_eq!(rep.oxbow_near_mouth_violations, 0, "{label}: oxbow within < 1.5 km of an ocean mouth");
    assert_eq!(rep.oxbow_shape_violations, 0, "{label}: oxbow chord_ratio outside [0.16, 0.62] or max turn > 30°");
    assert_eq!(rep.freshwater_lakes_missing_outlet, 0, "{label}: FreshwaterLake waterbodies without finalized outlet river");
    assert_eq!(rep.braid_outside_poly_violations, 0, "{label}: braid channel vertices/midpoints outside river water_polygons");
    assert_eq!(rep.coastal_lasso_violations, 0, "{label}: coastal lasso loops (> 155° turn or > 1.65 sinuosity over final 8 km)");
    assert_eq!(rep.delta_arm_retouch_violations, 0, "{label}: non-collar sibling delta arm re-touches");
}

#[test]
fn test_continents_seed_2026_and_42_full_resolution() {
    for &seed in &[2026u32, 42u32] {
        let state = build_hydro_world(seed, LandmassTemplate::Continents, 16_000);
        let rep = audit_world(&state);
        let label = format!("continents:{seed}@16k");
        print_report(&label, &state, &rep);
        assert_core_invariants(&label, &rep);
        assert!(rep.oxbow_count >= 2, "{label}: expected >= 2 detached oxbows, got {}", rep.oxbow_count);
        assert!(rep.lake_count >= 1, "{label}: expected >= 1 geomorphic lake, got {}", rep.lake_count);
        assert!(rep.wf_kinds.len() >= 2, "{label}: expected >= 2 waterfall kinds, got {:?}", rep.wf_kinds);
    }
}

#[test]
fn test_all_five_templates_multi_seed_invariants() {
    let templates = [
        LandmassTemplate::Continents,
        LandmassTemplate::Pangea,
        LandmassTemplate::Archipelago,
        LandmassTemplate::Shattered,
        LandmassTemplate::Mediterranean,
    ];
    let seeds = [2026u32, 42u32, 7u32];
    let mut reports = Vec::new();
    for tpl in templates {
        for &seed in &seeds {
            let state = build_hydro_world(seed, tpl, 8_000);
            let rep = audit_world(&state);
            let label = format!("{tpl:?}:{seed}@8k");
            print_report(&label, &state, &rep);
            reports.push((label, rep));
        }
    }
    for (label, rep) in &reports {
        assert_core_invariants(label, rep);
    }
}

#[test]
fn test_continents_32k_seed_2026_and_42_wave4a_invariants() {
    use std::time::Instant;
    for &seed in &[2026u32, 42u32] {
        let overrides = WorldGenerationOverrides {
            target_cell_count: Some(32_000),
            template: Some(LandmassTemplate::Continents),
            ..Default::default()
        };
        let mut state = initial_world_state(seed as f64, &overrides);
        generate_topology(&mut state);
        let t0 = Instant::now();
        generate_climate_and_hydrology(&mut state);
        let hydro_ms = t0.elapsed().as_secs_f64() * 1000.0;
        generate_biomes(&mut state);
        generate_settlements_and_polities(&mut state);

        let rep = audit_world(&state);
        let label = format!("continents:{seed}@32k (hydro={hydro_ms:.1}ms)");
        print_report(&label, &state, &rep);
        assert_core_invariants(&label, &rep);
        assert!(rep.braid_zone_count >= 1, "{label}: expected >= 1 braided river zone, got {}", rep.braid_zone_count);
        assert!(rep.ria_count >= 1, "{label}: expected >= 1 Ria mouth, got {}", rep.ria_count);
        assert!(rep.delta_count >= 1, "{label}: expected >= 1 Delta mouth, got {}", rep.delta_count);
        assert!(
            rep.delta_mouths_per_delta.iter().copied().max().unwrap_or(0) >= 3,
            "{label}: expected genuine multi-arm delta (>= 3 coastal mouths), got {:?}",
            rep.delta_mouths_per_delta
        );
        assert!(
            rep.delta_fan_spreads_deg.iter().copied().fold(0.0_f64, f64::max) >= 35.0,
            "{label}: expected authentic multi-lobe delta fan spread (>= 35°), got {:?}",
            rep.delta_fan_spreads_deg
        );
        assert!(rep.oxbow_count >= 2, "{label}: expected >= 2 detached oxbows, got {}", rep.oxbow_count);
        assert!(rep.lake_count >= 1, "{label}: expected >= 1 geomorphic lake, got {}", rep.lake_count);
        assert!(rep.wf_kinds.len() >= 2, "{label}: expected >= 2 waterfall kinds, got {:?}", rep.wf_kinds);
        assert!(
            hydro_ms < 1500.0,
            "{label}: climate-hydrology took {hydro_ms:.1} ms (>= 1500 ms performance budget!)"
        );
    }
}

fn audit_wave6a_hydro_invariants(
    state: &WorldState,
    stem_pts_all: &[Vec<Point2D>],
    river_by_id: &FxHashMap<u32, usize>,
    map_w_km: f64,
    rep: &mut WorldAuditReport,
) {
    // Gather all river polylines (stems + channels) with bounding boxes for fast global X-crossing & oxbow checks.
    struct PolyEntry {
        ri: usize,
        pts: Vec<Point2D>,
        bb: [f64; 4],
    }
    let bbox_of = |pts: &[Point2D]| -> [f64; 4] {
        let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &p in pts {
            x0 = x0.min(p[0]);
            y0 = y0.min(p[1]);
            x1 = x1.max(p[0]);
            y1 = y1.max(p[1]);
        }
        [x0, y0, x1, y1]
    };
    let bbs_overlap = |a: [f64; 4], b: [f64; 4]| a[2] >= b[0] && b[2] >= a[0] && a[3] >= b[1] && b[3] >= a[1];

    let mut all_lines: Vec<PolyEntry> = Vec::new();
    let mut all_non_oxbow_polys: Vec<(usize, [f64; 4], Vec<Point2D>)> = Vec::new();
    let mut oxbow_rings: Vec<(usize, [f64; 4], Vec<Point2D>)> = Vec::new();
    let mut ocean_mouths: Vec<Point2D> = Vec::new();
    let mut last_conf_by_river: FxHashMap<usize, usize> = FxHashMap::default();

    for (ri, r) in state.rivers.iter().enumerate() {
        let pts = &stem_pts_all[ri];
        if pts.len() >= 2 {
            all_lines.push(PolyEntry { ri, pts: pts.clone(), bb: bbox_of(pts) });
            if r.mouth_waterbody_id == 0 {
                ocean_mouths.push(*pts.last().unwrap());
            }
        }
        if let (Some(pid), Some(cvi)) = (r.parent_river_id, r.confluence_vertex_index) {
            if let Some(&pi) = river_by_id.get(&pid) {
                let e = last_conf_by_river.entry(pi).or_insert(0);
                *e = (*e).max(cvi as usize);
            }
        }
        if let Some(ref chs) = r.channels {
            for ch in chs {
                let cpts = unpack_pts(&ch.coordinates);
                if cpts.len() >= 2 {
                    all_lines.push(PolyEntry { ri, pts: cpts.clone(), bb: bbox_of(&cpts) });
                }
            }
        }
        if let Some(ref wps) = r.water_polygons {
            for wp in wps {
                let outer = unpack_pts(&wp.outer_ring);
                if outer.len() < 3 {
                    continue;
                }
                let bb = bbox_of(&outer);
                let is_ox = wp.mouth_target == 1
                    && wp.islands.is_empty()
                    && wp.outer_mouth_blend.iter().all(|&b| b == 0.0)
                    && outer.first().is_some_and(|&p0| {
                        pts.iter().map(|&lp| dist_m(state, p0, lp)).fold(f64::INFINITY, f64::min) >= 40.0
                    });
                if is_ox {
                    oxbow_rings.push((ri, bb, outer));
                } else {
                    all_non_oxbow_polys.push((ri, bb, outer));
                }
            }
        }
    }

    // 1. Global river-river interior X-crossings across ALL pairs of distinct rivers!
    for a_i in 0..all_lines.len() {
        for b_i in (a_i + 1)..all_lines.len() {
            let la = &all_lines[a_i];
            let lb = &all_lines[b_i];
            if la.ri == lb.ri || !bbs_overlap(la.bb, lb.bb) {
                continue;
            }
            let ra = &state.rivers[la.ri];
            let rb = &state.rivers[lb.ri];
            // Identify legitimate shared confluence point if one is parent of the other.
            let shared_conf = if ra.parent_river_id == Some(rb.id) {
                stem_pts_all[la.ri].last().copied()
            } else if rb.parent_river_id == Some(ra.id) {
                stem_pts_all[lb.ri].last().copied()
            } else {
                None
            };
            'pair: for wa in la.pts.windows(2) {
                if shared_conf.is_some_and(|sc| dist_m(state, wa[0], sc) < 25.0 || dist_m(state, wa[1], sc) < 25.0) {
                    continue;
                }
                for wb in lb.pts.windows(2) {
                    if shared_conf.is_some_and(|sc| dist_m(state, wb[0], sc) < 25.0 || dist_m(state, wb[1], sc) < 25.0) {
                        continue;
                    }
                    if segments_cross(wa[0], wa[1], wb[0], wb[1]) {
                        rep.river_river_x_crossings += 1;
                        break 'pair;
                    }
                }
            }
        }
    }

    // 2. Detached oxbows: 0 intersections with ANY river/channel/polygon, >= 1.5 km from any ocean mouth,
    //    chord_ratio in [0.16, 0.62], max_vertex_turn_deg <= 30°.
    for (oi, (_, obb, oring)) in oxbow_rings.iter().enumerate() {
        let on = oring.len();
        let mut hit_any = false;
        for line in &all_lines {
            if !bbs_overlap(*obb, line.bb) {
                continue;
            }
            for k in 0..on {
                let a = oring[k];
                let b = oring[(k + 1) % on];
                if line.pts.windows(2).any(|w| segments_cross(a, b, w[0], w[1])) {
                    hit_any = true;
                    break;
                }
            }
            if hit_any || line.pts.iter().any(|&p| point_in_ring(p, oring)) {
                hit_any = true;
                break;
            }
        }
        if !hit_any {
            for (_, pbb, pring) in &all_non_oxbow_polys {
                if bbs_overlap(*obb, *pbb)
                    && (rings_edges_intersect_sweep(oring, pring)
                        || point_in_ring(oring[0], pring)
                        || point_in_ring(pring[0], oring))
                {
                    hit_any = true;
                    break;
                }
            }
        }
        if !hit_any {
            for (oj, (_, obb2, oring2)) in oxbow_rings.iter().enumerate() {
                if oj > oi
                    && bbs_overlap(*obb, *obb2)
                    && (rings_edges_intersect_sweep(oring, oring2)
                        || point_in_ring(oring[0], oring2)
                        || point_in_ring(oring2[0], oring))
                {
                    hit_any = true;
                    break;
                }
            }
        }
        if hit_any {
            rep.oxbow_river_intersections += 1;
        }
        if oring.iter().any(|&p| ocean_mouths.iter().any(|&mp| dist_m(state, p, mp) < 1500.0)) {
            rep.oxbow_near_mouth_violations += 1;
        }
        if let Some(medial) = extract_oxbow_medial_axis(state, oring) {
            let arc_len = polyline_len_m(state, &medial).max(1.0);
            let chord = dist_m(state, medial[0], *medial.last().unwrap());
            let cr = chord / arc_len;
            let max_t = max_turn_angle_deg(state, &medial);
            if !(0.16..=0.62).contains(&cr) || max_t > 30.0 {
                rep.oxbow_shape_violations += 1;
            }
        } else {
            rep.oxbow_shape_violations += 1;
        }
    }

    // 3. Braid containment, coastal lassos, and delta arm finite-width clearance per river.
    for (ri, r) in state.rivers.iter().enumerate() {
        let pts = &stem_pts_all[ri];
        let vc = pts.len();

        // 3a. 100% of RiverChannelKind::Braid vertices & segment midpoints strictly inside river's water_polygons!
        if let Some(ref chs) = r.channels {
            let river_rings: Vec<Vec<Point2D>> = r
                .water_polygons
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .map(|wp| unpack_pts(&wp.outer_ring))
                .filter(|ring| ring.len() >= 3)
                .collect();
            for ch in chs {
                if ch.kind != fmg_worldgen::core::RiverChannelKind::Braid {
                    continue;
                }
                let cpts = unpack_pts(&ch.coordinates);
                let mut bad = false;
                for (k, &p) in cpts.iter().enumerate() {
                    if !river_rings.iter().any(|ring| point_in_ring(p, ring)) {
                        bad = true;
                        break;
                    }
                    if k + 1 < cpts.len() {
                        let mid = [(p[0] + cpts[k + 1][0]) * 0.5, (p[1] + cpts[k + 1][1]) * 0.5];
                        if !river_rings.iter().any(|ring| point_in_ring(mid, ring)) {
                            bad = true;
                            break;
                        }
                    }
                }
                if bad {
                    rep.braid_outside_poly_violations += 1;
                }
            }
        }

        // 3b. Coastal lassos: non-delta ocean rivers over final 8 km (downstream of last_conf).
        if r.mouth_waterbody_id == 0 && r.mouth_kind != Some(RiverMouthKind::Delta) && vc >= 6 {
            let last_conf = last_conf_by_river.get(&ri).copied().map(|c| c + 2).unwrap_or(1);
            let mut db = vec![0.0_f64; vc];
            for k in (0..vc - 1).rev() {
                db[k] = db[k + 1] + dist_m(state, pts[k], pts[k + 1]);
            }
            let anc = db.iter().position(|&d| d <= 8_000.0).unwrap_or(vc - 1).max(last_conf);
            if anc + 2 < vc {
                let slice = &pts[anc..];
                let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
                let mut cum_turn = 0.0_f64;
                for i in 1..slice.len() - 1 {
                    let a = slice[i - 1];
                    let b = slice[i];
                    let c = slice[i + 1];
                    let m_lon = m_lat * (b[1] * std::f64::consts::PI / 180.0).cos().max(0.15);
                    let ax = (b[0] - a[0]) * m_lon;
                    let ay = (b[1] - a[1]) * m_lat;
                    let bx = (c[0] - b[0]) * m_lon;
                    let by = (c[1] - b[1]) * m_lat;
                    let la = ax.hypot(ay);
                    let lb = bx.hypot(by);
                    if la >= 2.0 && lb >= 2.0 {
                        cum_turn += ((ax * bx + ay * by) / (la * lb)).clamp(-1.0, 1.0).acos().to_degrees();
                    }
                }
                let plen = polyline_len_m(state, slice);
                let chord = dist_m(state, slice[0], *slice.last().unwrap()).max(1.0);
                if cum_turn > 155.0 || plen / chord > 1.65 {
                    rep.coastal_lasso_violations += 1;
                }
            }
        }

        // 3c. Delta arm finite-width clearance: 0 non-collar sibling delta arm re-touches!
        if r.mouth_kind == Some(RiverMouthKind::Delta) {
            if let Some(ref chs) = r.channels {
                let mut arms: Vec<(Vec<Point2D>, Vec<f64>)> = Vec::new();
                let mut apex_v = vc.saturating_sub(1);
                for ch in chs {
                    if ch.kind != fmg_worldgen::core::RiverChannelKind::Delta {
                        continue;
                    }
                    let cpts = unpack_pts(&ch.coordinates);
                    if cpts.len() >= 2 {
                        if let Some((bk, _)) = pts
                            .iter()
                            .enumerate()
                            .min_by(|(_, a), (_, b)| dist_m(state, **a, cpts[0]).total_cmp(&dist_m(state, **b, cpts[0])))
                        {
                            apex_v = apex_v.min(bk);
                        }
                        let ws: Vec<f64> = ch.width_meters_at_vertex.iter().map(|&w| w as f64).collect();
                        arms.push((cpts, ws));
                    }
                }
                if apex_v + 2 < vc {
                    let tail_pts = pts[apex_v..].to_vec();
                    let tail_ws: Vec<f64> = (apex_v..vc).map(|k| river_vertex_width_meters(r, k, map_w_km)).collect();
                    arms.insert(0, (tail_pts, tail_ws));
                }
                for ai in 0..arms.len() {
                    for bi in (ai + 1)..arms.len() {
                        let (ref pa, ref wa) = arms[ai];
                        let (ref pb, ref wb) = arms[bi];
                        // Collect all candidate shared fork points between arm A and arm B.
                        let mut forks: Vec<Point2D> = Vec::new();
                        for &ep in &[pa[0], *pa.last().unwrap()] {
                            if pb.iter().any(|&q| dist_m(state, ep, q) < 120.0) {
                                forks.push(ep);
                            }
                        }
                        for &ep in &[pb[0], *pb.last().unwrap()] {
                            if pa.iter().any(|&q| dist_m(state, ep, q) < 120.0) {
                                forks.push(ep);
                            }
                        }
                        'arm_pair: for i in 0..pa.len().saturating_sub(1) {
                            let a0 = pa[i];
                            let a1 = pa[i + 1];
                            let w_a = 0.5 * (wa.get(i).copied().unwrap_or(60.0) + wa.get(i + 1).copied().unwrap_or(60.0));
                            let mid_a = [(a0[0] + a1[0]) * 0.5, (a0[1] + a1[1]) * 0.5];
                            for j in 0..pb.len().saturating_sub(1) {
                                let b0 = pb[j];
                                let b1 = pb[j + 1];
                                let w_b = 0.5 * (wb.get(j).copied().unwrap_or(60.0) + wb.get(j + 1).copied().unwrap_or(60.0));
                                let collar_r = (w_a.max(w_b) * 3.0).max(650.0);
                                let in_collar = forks.iter().any(|&fp| {
                                    dist_m(state, mid_a, fp) <= collar_r
                                        || dist_m(state, a1, fp) <= collar_r
                                        || dist_m(state, b0, fp) <= collar_r
                                        || dist_m(state, b1, fp) <= collar_r
                                });
                                if in_collar {
                                    continue;
                                }
                                let q = closest_point_on_segment(mid_a, b0, b1);
                                let d = dist_m(state, mid_a, q);
                                if segments_cross(a0, a1, b0, b1) || d < (w_a + w_b) * 0.5 {
                                    rep.delta_arm_retouch_violations += 1;
                                    break 'arm_pair;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Recovers the medial centerline of a swept crescent oxbow ring by locating its two narrow
/// end-cap edges (where the bank reverses direction across the cap: `dot(prev_edge, next_edge) ≈ -1`)
/// and averaging the two opposing bank sides uniformly from horn 0 to horn 1.
fn extract_oxbow_medial_axis(state: &WorldState, ring: &[Point2D]) -> Option<Vec<Point2D>> {
    let n = ring.len();
    if n < 8 {
        return None;
    }
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let edge_dir = |i: usize| -> [f64; 2] {
        let a = ring[i % n];
        let b = ring[(i + 1) % n];
        let m_lon = m_lat * ((a[1] + b[1]) * 0.5 * std::f64::consts::PI / 180.0).cos().max(0.15);
        let dx = (b[0] - a[0]) * m_lon;
        let dy = (b[1] - a[1]) * m_lat;
        let l = dx.hypot(dy).max(1e-6);
        [dx / l, dy / l]
    };
    let mut cap_scores: Vec<(usize, f64)> = (0..n)
        .map(|i| {
            let prev_d = edge_dir(i + n - 1);
            let next_d = edge_dir(i + 1);
            let rev_dot = prev_d[0] * next_d[0] + prev_d[1] * next_d[1];
            (i, rev_dot)
        })
        .collect();
    cap_scores.sort_by(|u, v| u.1.total_cmp(&v.1));
    let e0 = cap_scores[0].0;
    let min_sep = (n / 3).max(3);
    let e1 = cap_scores.iter().find(|&&(idx, _)| {
        let d = idx.abs_diff(e0).min(n - idx.abs_diff(e0));
        d >= min_sep
    })?.0;

    let cap0_mid = [(ring[e0][0] + ring[(e0 + 1) % n][0]) * 0.5, (ring[e0][1] + ring[(e0 + 1) % n][1]) * 0.5];
    let cap1_mid = [(ring[e1][0] + ring[(e1 + 1) % n][0]) * 0.5, (ring[e1][1] + ring[(e1 + 1) % n][1]) * 0.5];

    let mut side_a: Vec<Point2D> = vec![cap0_mid];
    let mut k = (e0 + 1) % n;
    while k != e1 {
        side_a.push(ring[k]);
        k = (k + 1) % n;
    }
    side_a.push(ring[e1]);
    side_a.push(cap1_mid);

    let mut side_b: Vec<Point2D> = vec![cap1_mid];
    let mut k = (e1 + 1) % n;
    while k != e0 {
        side_b.push(ring[k]);
        k = (k + 1) % n;
    }
    side_b.push(ring[e0]);
    side_b.push(cap0_mid);
    side_b.reverse();

    let resample = |poly: &[Point2D], count: usize| -> Vec<Point2D> {
        let mut cum = vec![0.0_f64; poly.len()];
        for i in 1..poly.len() {
            cum[i] = cum[i - 1] + dist_m(state, poly[i - 1], poly[i]);
        }
        let tot = *cum.last().unwrap_or(&1.0);
        let mut out = Vec::with_capacity(count);
        let mut j = 0usize;
        for s in 0..count {
            let target = tot * (s as f64 / (count - 1) as f64);
            while j + 2 < poly.len() && cum[j + 1] < target {
                j += 1;
            }
            let span = (cum[j + 1] - cum[j]).max(1e-6);
            let u = ((target - cum[j]) / span).clamp(0.0, 1.0);
            out.push([poly[j][0] + (poly[j + 1][0] - poly[j][0]) * u, poly[j][1] + (poly[j + 1][1] - poly[j][1]) * u]);
        }
        out
    };

    let samples = 20usize;
    let ra = resample(&side_a, samples);
    let rb = resample(&side_b, samples);
    let medial: Vec<Point2D> = (0..samples)
        .map(|i| [(ra[i][0] + rb[i][0]) * 0.5, (ra[i][1] + rb[i][1]) * 0.5])
        .collect();
    Some(medial)
}
