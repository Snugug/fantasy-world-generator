//! The Wave 1 hydrology audit of a world: river shape, mouths, elevation, channels, confluences,
//! waterfalls, lakes and the Wave 6A systemic checks, with the report and its assertions.

mod channels;
mod confluences;
mod elevation;
mod geometry;
mod lakes;
mod mouths;
pub mod report;
mod river_shape;
mod wave6a;
mod wave6a_rivers;

use fmg_worldgen::core::{LandmassTemplate, WorldGenerationOverrides, WorldState};
use fmg_worldgen::gen::biomes::generate_biomes;
use fmg_worldgen::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use fmg_worldgen::gen::hydrology::terrain_surface::segments_cross;
use fmg_worldgen::gen::hydrology::water_boundary_index::WaterBoundaryIndex;
use fmg_worldgen::gen::polities::generate_settlements_and_polities::generate_settlements_and_polities;
use fmg_worldgen::gen::spline::Point2D;
use fmg_worldgen::gen::terrain_ground::TerrainGround;
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;
use rustc_hash::FxHashMap;

pub fn build_hydro_world(seed: u32, template: LandmassTemplate, target_cell_count: u32) -> WorldState {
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

pub(crate) fn dist_m(state: &WorldState, a: Point2D, b: Point2D) -> f64 {
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let mid_lat = (a[1] + b[1]) * 0.5;
    let m_lon = m_lat * (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
    fmg_worldgen::math::len2((b[0] - a[0]) * m_lon, (b[1] - a[1]) * m_lat)
}

pub(crate) fn unpack_pts(coords: &[f32]) -> Vec<Point2D> {
    (0..coords.len() / 2)
        .map(|i| [coords[i * 2] as f64, coords[i * 2 + 1] as f64])
        .collect()
}

pub(crate) fn count_polyline_self_crossings(pts: &[Point2D]) -> usize {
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

pub(crate) fn max_turn_angle_deg(state: &WorldState, pts: &[Point2D]) -> f64 {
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
        let la = fmg_worldgen::math::len2(ax, ay);
        let lb = fmg_worldgen::math::len2(bx, by);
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

pub(crate) fn polyline_len_m(state: &WorldState, pts: &[Point2D]) -> f64 {
    pts.windows(2).map(|w| dist_m(state, w[0], w[1])).sum()
}

#[derive(Default)]
pub struct WorldAuditReport {
    pub poly_si_count: usize,
    pub island_si_count: usize,
    pub centerline_si_count: usize,
    pub sharp_bend_violations: usize,
    pub max_sharp_deg: f64,
    pub cross_river_delta_hits: usize,
    pub overlapping_mouth_spans: usize,
    pub missing_blend_end: usize,
    pub cell_uphill_violations: usize,
    pub max_cell_uphill_m: f64,
    pub ground_uphill_violations: usize,
    pub max_ground_uphill_m: f64,
    pub mouth_reentry_violations: usize,
    pub dry_mouth_stubs: usize,
    pub confluence_flare_violations: usize,
    pub confluence_inversion_violations: usize,
    pub confluence_parent_pinch_violations: usize,
    pub confluence_angle_violations: usize,
    pub max_conf_width_ratio: f64,
    pub max_inland_width_m: f64,
    pub median_inland_width_m: f64,
    pub estuary_ratio_violations: usize,
    pub oxbow_count: usize,
    pub oxbow_vkink_violations: usize,
    pub island_hole_count: usize,
    pub wf_kinds: FxHashMap<String, usize>,
    pub wf_crest_errors: usize,
    pub lake_count: usize,
    pub lake_si_count: usize,
    pub lake_frame_edge_count: usize,
    pub lake_flat_wall_count: usize,
    pub bad_tarn_count: usize,
    pub outflowing_lakes_without_inflow: usize,
    pub non_monotonic_discharge: usize,
    pub mouth_graze_count: usize,
    pub braid_zone_count: usize,
    pub ria_count: usize,
    pub delta_count: usize,
    pub delta_straight_arm_count: usize,
    pub delta_acute_mouth_count: usize,
    pub delta_width_step_violations: usize,
    pub delta_corrugation_violations: usize,
    pub delta_low_mouth_count: usize,
    pub delta_mouths_per_delta: Vec<usize>,
    pub delta_fan_spreads_deg: Vec<f64>,
    pub delta_min_sinu: f64,
    pub delta_max_sinu: f64,
    pub delta_max_rev_per_10km: f64,
    pub orphan_confluence_count: usize,
    pub confluence_endpoint_gap_count: usize,
    pub river_river_x_crossings: usize,
    pub oxbow_river_intersections: usize,
    pub oxbow_near_mouth_violations: usize,
    pub oxbow_shape_violations: usize,
    pub freshwater_lakes_missing_outlet: usize,
    pub braid_outside_poly_violations: usize,
    pub coastal_lasso_violations: usize,
    pub delta_arm_retouch_violations: usize,
}

/// What every river audit reads: the world, its ground and water-boundary indexes, the map scale,
/// and every river's stem points by index and id.
pub(crate) struct World<'a> {
    pub state: &'a WorldState,
    pub tg: TerrainGround,
    pub m_lat: f64,
    pub wb_index: WaterBoundaryIndex,
    pub map_w_km: f64,
    pub area_factor: f64,
    pub river_by_id: FxHashMap<u32, usize>,
    pub stem_pts_all: Vec<Vec<Point2D>>,
}

fn world_of(state: &WorldState) -> World<'_> {
    let tg = TerrainGround::new();
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let wb_index = WaterBoundaryIndex::new(state, m_lat);
    let map_w_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let area_factor = ((map_w_km / 3200.0).powi(2)).clamp(0.25, 2.25);
    let mut river_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    let mut stem_pts_all: Vec<Vec<Point2D>> = Vec::with_capacity(state.rivers.len());
    for (ri, r) in state.rivers.iter().enumerate() {
        river_by_id.insert(r.id, ri);
        stem_pts_all.push(unpack_pts(&r.coordinates));
    }
    World { state, tg, m_lat, wb_index, map_w_km, area_factor, river_by_id, stem_pts_all }
}

pub fn audit_world(state: &WorldState) -> WorldAuditReport {
    let w = world_of(state);
    let mut rep = WorldAuditReport { delta_min_sinu: f64::INFINITY, ..Default::default() };
    let mut river_median_widths: Vec<f64> = Vec::new();
    for ri in 0..state.rivers.len() {
        if w.stem_pts_all[ri].len() < 2 {
            continue;
        }
        river_shape::audit_river_shape(&w, ri, &mut rep);
        mouths::audit_mouth_and_widths(&w, ri, &mut rep, &mut river_median_widths);
        elevation::check_elev_mono(&w, state.rivers[ri].id, &w.stem_pts_all[ri], &mut rep);
        channels::audit_channels(&w, ri, &mut rep);
        confluences::audit_confluence(&w, ri, &mut rep);
    }
    lakes::audit_waterfalls(&w, &mut rep);
    lakes::audit_lakes(&w, &mut rep);
    // 10. Wave 6A systemic invariants: global river-river X-crossings, oxbow geometry/disjointness,
    //     braid containment, coastal lassos, and delta sibling arm finite-width clearance.
    wave6a::audit_wave6a_hydro_invariants(&w, &mut rep);

    if !river_median_widths.is_empty() {
        river_median_widths.sort_by(|a, b| a.total_cmp(b));
        rep.median_inland_width_m = river_median_widths[river_median_widths.len() / 2];
    }

    rep
}
