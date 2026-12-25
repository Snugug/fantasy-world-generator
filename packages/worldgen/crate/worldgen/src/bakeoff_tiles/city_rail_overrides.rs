//! City-local macro rail override compiler (`compile_city_rails`): runs `apply_solved_approach`
//! BEFORE shared-stem physical-segment deduplication, tags post-warp river bridges (`scalar_b = 5/6`),
//! includes passing loops (`scalar_b = -2`), and emits tunnel portals (`scalar_b = 1..4`).

use super::cache::SliceTileCache;
use super::city_macro_ctx::{dedup_local_runs, emit_local_rail_runs, OverrideWindow, RailStationLookup, RailRunLook};
use super::macro_adjust::{adjust_rail_runs_full, CityHubAdjustCtx};
use super::macro_prep::{
    build_station_zones, rail_route_mode_runs, SINGLE_TRACK_BRIDGE_SCALAR_B, SINGLE_TRACK_RAIL_SCALAR_B,
    STATION_THROUGH_SCALAR_B,
};
use super::warped_rail_bridges::{tag_warped_rail_bridges, RAIL_BRIDGE_SCALAR_B};
use crate::core::rail_stations::{rail_stretch_capacities, VICTORIAN_RAIL_PARAMS};
use crate::core::{Route, RouteMedium};
use crate::loaded_world::LoadedWorld;
use rustc_hash::FxHashSet;

fn project_to_local(nx: &[f64], ny: &[f64], origin_nx: f64, origin_ny: f64, inv_mpm: f64) -> Vec<[f64; 2]> {
    nx.iter().zip(ny).map(|(&x, &y)| [(x - origin_nx) * inv_mpm, (y - origin_ny) * inv_mpm]).collect()
}

/// What one city's rail runs are written to and deduplicated against: the segments already drawn,
/// the scratch for through runs and line points, and the open-line and through-station outputs.
struct RailRunSinks<'a> {
    seen_local: &'a mut FxHashSet<(i64, i64, i64, i64)>,
    through: &'a mut Vec<Vec<[f64; 2]>>,
    scratch: &'a mut Vec<crate::tile_lines::LinePt>,
    city_rails: &'a mut Vec<f32>,
    city_rails_through: &'a mut Vec<f32>,
}

fn emit_route_mode_run(
    run_spec: super::macro_prep::RawRailModeRun,
    drawn_for: &[u32],
    rail_cities: &[CityHubAdjustCtx],
    window: OverrideWindow,
    sinks: RailRunSinks<'_>,
) {
    let OverrideWindow { origin_nx, origin_ny, inv_mpm, out_clip, .. } = window;
    let RailRunSinks { seen_local, through, scratch, city_rails, city_rails_through } = sinks;
    let local = project_to_local(&run_spec.nx, &run_spec.ny, origin_nx, origin_ny, inv_mpm);
    if local.len() < 2 { return; }
    through.clear();
    let adjusted = adjust_rail_runs_full(
        vec![local], run_spec.route_id, None, drawn_for, run_spec.is_tunnel, rail_cities, through,
    );
    let deduped = dedup_local_runs(adjusted, seen_local);
    let can_tag_bridges = !run_spec.is_tunnel
        && (run_spec.scalar_b == 0.0 || run_spec.scalar_b == SINGLE_TRACK_RAIL_SCALAR_B);
    let (plain_runs, bridge_runs) = if can_tag_bridges {
        tag_warped_rail_bridges(&deduped, rail_cities)
    } else {
        (deduped, Vec::new())
    };
    emit_local_rail_runs(
        &plain_runs, out_clip,
        RailRunLook {
            style: [run_spec.fid, 5.0], sa: f64::from(run_spec.scalar_a), sb: f64::from(run_spec.scalar_b),
            is_tunnel: run_spec.is_tunnel, portal_start: run_spec.portal_start, portal_end: run_spec.portal_end,
            is_passing_loop: false,
        },
        city_rails, scratch,
    );
    if !bridge_runs.is_empty() {
        let bridge_sb = if run_spec.is_single_track { SINGLE_TRACK_BRIDGE_SCALAR_B } else { RAIL_BRIDGE_SCALAR_B };
        emit_local_rail_runs(
            &bridge_runs, out_clip,
            RailRunLook {
                style: [run_spec.fid, 5.0], sa: f64::from(run_spec.scalar_a), sb: f64::from(bridge_sb),
                is_tunnel: false, portal_start: false, portal_end: false, is_passing_loop: false,
            },
            city_rails, scratch,
        );
    }
    if !through.is_empty() {
        let through_dedup = dedup_local_runs(std::mem::take(through), seen_local);
        emit_local_rail_runs(
            &through_dedup, out_clip,
            RailRunLook {
                style: [run_spec.fid, 5.0], sa: f64::from(run_spec.scalar_a), sb: f64::from(STATION_THROUGH_SCALAR_B),
                is_tunnel: false, portal_start: false, portal_end: false, is_passing_loop: false,
            },
            city_rails_through, scratch,
        );
    }
}

pub fn compile_city_rails(
    world: &LoadedWorld,
    slice_cache: &SliceTileCache,
    rail_cities: &[CityHubAdjustCtx],
    lookup: &RailStationLookup,
    window: OverrideWindow,
) -> (Vec<f32>, Vec<f32>) {
    let OverrideWindow { lo, hi, origin_nx, origin_ny, inv_mpm, out_clip, .. } = window;
    let mut cands = Vec::new();
    slice_cache.grids.rails.collect_sorted(lo, hi, &mut cands);
    let mut route_ids = FxHashSet::default();
    let (mut city_rails, mut city_rails_through) = (Vec::new(), Vec::new());
    let (mut scratch, mut through) = (Vec::with_capacity(128), Vec::new());

    for &idx in &cands {
        let l = &slice_cache.rails[idx as usize];
        if l.max_nx < lo[0] || l.min_nx > hi[0] || l.max_ny < lo[1] || l.min_ny > hi[1] { continue; }
        if l.is_passing_loop {
            let local = project_to_local(&l.nx, &l.ny, origin_nx, origin_ny, inv_mpm);
            emit_local_rail_runs(
                &[local], out_clip,
                RailRunLook {
                    style: [l.fid, l.cat], sa: f64::from(l.scalar_a), sb: f64::from(l.scalar_b), is_tunnel: false,
                    portal_start: false, portal_end: false, is_passing_loop: true,
                },
                &mut city_rails, &mut scratch,
            );
        } else {
            route_ids.insert(l.route_id);
        }
    }
    if route_ids.is_empty() { return (city_rails, city_rails_through); }
    let caps = rail_stretch_capacities(&world.state, &VICTORIAN_RAIL_PARAMS);
    let is_single = |r: &Route| caps.get(&r.id).is_some_and(|c| c.single_track);
    let mut routes: Vec<&Route> = world
        .state
        .routes
        .iter()
        .filter(|r| r.medium == RouteMedium::Rail && route_ids.contains(&r.id))
        .collect();
    routes.sort_by(|a, b| is_single(a).cmp(&is_single(b)).then_with(|| a.id.cmp(&b.id)));
    let (m_per_deg_lat, zones) = build_station_zones(&world.state);
    let mut seen_local = FxHashSet::default();

    for r in routes {
        let drawn_for = lookup.route_settlements.get(&r.id).map(Vec::as_slice).unwrap_or(&[]);
        for run_spec in rail_route_mode_runs(r, is_single(r), m_per_deg_lat, &zones) {
            let sinks = RailRunSinks {
                seen_local: &mut seen_local,
                through: &mut through,
                scratch: &mut scratch,
                city_rails: &mut city_rails,
                city_rails_through: &mut city_rails_through,
            };
            emit_route_mode_run(run_spec, drawn_for, rail_cities, window, sinks);
        }
    }
    (city_rails, city_rails_through)
}
