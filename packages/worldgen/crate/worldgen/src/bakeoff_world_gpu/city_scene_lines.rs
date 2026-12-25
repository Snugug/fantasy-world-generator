//! City-local RTC line segment compilers (`city_streets`, `city_rail_tracks`, `city_walls`,
//! and city-adjusted macro overrides `city_routes`, `city_rails`, `city_rails_through`,
//! `city_rail_services`, `city_airships`, `city_teleportation`) for `CityGpuScene`.

use super::overlay_lines::{build_city_airships_override, build_city_teleportation_override};
use super::overlay_rail_services::build_rail_service_pieces;
use crate::bakeoff_tiles::cache::{IndexedSettlement, SliceTileCache};
use crate::bakeoff_tiles::city_codes::{
    project_quantized_into, street_draw_order, street_line_kind, wall_line_kind, LINE_KIND_DIRT_TRACK,
    LINE_KIND_FREIGHT_TRACK, LINE_KIND_RAIL_BRIDGE_DECK, LINE_KIND_WATER,
};
use crate::bakeoff_tiles::city_macro_ctx::{build_overlapping_city_ctxs, HubTarget, RailStationLookup};
use crate::bakeoff_tiles::city_rail_overrides::compile_city_rails;
use crate::bakeoff_tiles::city_rail_services::build_city_rail_services_segments;
use crate::bakeoff_tiles::line_extrude::{
    append_run_as_clipped_segments, build_line_pts, clip_tile_polyline_with_phase, TileLineRun, DEFAULT_MAX_MITER,
};
use crate::bakeoff_tiles::macro_adjust::adjust_road_runs_ctx;
use crate::bakeoff_tiles::station_trackwork::compile_settlement_trackwork;
use crate::bakeoff_tiles::station_trackwork_emit::{
    detect_settlement_buffer_stops, rail_track_draw_order, BUFFER_STOP_WIDTH_M, CHECK_RAIL_WIDTH_M,
    LINE_KIND_BUFFER_STOP, LINE_KIND_CHECK_RAIL, LINE_KIND_SWITCH_RAILS, LINE_KIND_SWITCH_TIMBER,
    SWITCH_TIMBER_WIDTH_M,
};
use crate::core::city_geometry::{CityStreetTier, RealizedSettlementGeometry};
use crate::loaded_world::LoadedWorld;
use crate::tile_clip::ClipBox;
use std::sync::Arc;

pub(super) struct LocalQueuedLine {
    pub(super) order: u8,
    pub(super) fid: f32,
    pub(super) cat: f32,
    pub(super) width_m: f64,
    pub(super) kind: f64,
    pub(super) min_zoom: u32,
    pub(super) start_dist_m: f64,
    pub(super) pts: Vec<[f64; 2]>,
}

pub(super) fn flush_local_lines(mut queued: Vec<LocalQueuedLine>, sort: bool) -> Vec<f32> {
    if sort && queued.len() > 1 {
        queued.sort_by_key(|q| q.order);
    }
    let mut out = Vec::new();
    let mut scratch = Vec::with_capacity(64);
    for q in queued {
        if q.pts.len() < 2 { continue; }
        let start_f = out.len();
        let run = TileLineRun { pts: q.pts, start_dist: q.start_dist_m };
        build_line_pts(&run, q.width_m, q.kind, &mut scratch);
        append_run_as_clipped_segments(&scratch, [q.fid, q.cat], DEFAULT_MAX_MITER as f32, &mut out);
        if q.min_zoom > 0 {
            let z_bits = (q.min_zoom.min(31)) << 3;
            for seg in out[start_f..].as_chunks_mut::<16>().0 {
                let base = (seg[14].round() as u32) & 7;
                seg[14] = (base | z_bits) as f32;
            }
        }
    }
    out
}

fn push_track_bars(
    bars: &[[[f64; 2]; 2]],
    id_base: u32,
    street_style: u32,
    width_m: f64,
    kind: f64,
    min_zoom: u32,
    out: &mut Vec<LocalQueuedLine>,
) {
    let order = rail_track_draw_order(kind);
    for (bi, &[a, b]) in bars.iter().enumerate() {
        out.push(LocalQueuedLine {
            order, fid: (id_base + bi as u32) as f32, cat: street_style as f32, width_m, kind,
            min_zoom, start_dist_m: 0.0, pts: vec![[a[0], -a[1]], [b[0], -b[1]]],
        });
    }
}

fn append_station_trackwork_lines(
    geom: &RealizedSettlementGeometry,
    street_style: u32,
    rail_tracks: &mut Vec<LocalQueuedLine>,
) {
    let tw = compile_settlement_trackwork(geom);
    for tr in &tw.tracks {
        let base_kind = if tr.freight { f64::from(LINE_KIND_FREIGHT_TRACK) } else { 7.0 };
        let min_z = tr.min_zoom.saturating_sub(1).max(11);
        for (pieces, kind, id_off) in [(&tr.clear_runs, base_kind, 0u32), (&tr.overlap_runs, LINE_KIND_SWITCH_RAILS, 500_000u32)] {
            let order = rail_track_draw_order(kind);
            for (pi, piece) in pieces.iter().enumerate() {
                rail_tracks.push(LocalQueuedLine {
                    order, fid: (tr.id + id_off + pi as u32) as f32, cat: street_style as f32,
                    width_m: tr.width_meters, kind, min_zoom: min_z, start_dist_m: piece.start_dist_m,
                    pts: piece.pts.iter().map(|&[x, y]| [x, -y]).collect(),
                });
            }
        }
    }
    push_track_bars(&tw.switch_timbers, 1_800_000, street_style, SWITCH_TIMBER_WIDTH_M, LINE_KIND_SWITCH_TIMBER, 17, rail_tracks);
    push_track_bars(&tw.check_rails, 1_900_000, street_style, CHECK_RAIL_WIDTH_M, LINE_KIND_CHECK_RAIL, 17, rail_tracks);
    let stop_bars: Vec<[[f64; 2]; 2]> = detect_settlement_buffer_stops(geom).into_iter().map(|s| s.bar).collect();
    push_track_bars(&stop_bars, 1_950_000, street_style, BUFFER_STOP_WIDTH_M, LINE_KIND_BUFFER_STOP, 14, rail_tracks);
}

fn append_core_streets_and_walls(
    geom: &RealizedSettlementGeometry,
    street_style: u32,
    wall_style: u32,
    streets: &mut Vec<LocalQueuedLine>,
    rail_tracks: &mut Vec<LocalQueuedLine>,
    walls: &mut Vec<LocalQueuedLine>,
    buf: &mut Vec<[f64; 2]>,
) {
    for st in &geom.streets {
        if st.rail_crossing.is_some() { continue; }
        if st.rail_bridge.unwrap_or(false) {
            project_quantized_into(&st.coords[..], 0.0, 0.0, 1.0, buf);
            rail_tracks.push(LocalQueuedLine {
                order: rail_track_draw_order(f64::from(LINE_KIND_RAIL_BRIDGE_DECK)), fid: st.id as f32,
                cat: street_style as f32, width_m: st.width_meters, kind: f64::from(LINE_KIND_RAIL_BRIDGE_DECK),
                min_zoom: st.min_zoom.saturating_sub(1).max(11), start_dist_m: 0.0, pts: buf.clone(),
            });
            continue;
        }
        if st.freight.unwrap_or(false) || st.tier == CityStreetTier::RailSpur { continue; }
        project_quantized_into(&st.coords[..], 0.0, 0.0, 1.0, buf);
        let k = street_line_kind(st.tier);
        streets.push(LocalQueuedLine {
            order: street_draw_order(k), fid: st.id as f32, cat: street_style as f32,
            width_m: st.width_meters, kind: f64::from(k), min_zoom: st.min_zoom.saturating_sub(1),
            start_dist_m: 0.0, pts: buf.clone(),
        });
    }
    append_station_trackwork_lines(geom, street_style, rail_tracks);
    for w in &geom.walls {
        project_quantized_into(&w.coords[..], 0.0, 0.0, 1.0, buf);
        let kind = wall_line_kind(w.material, w.ruined.unwrap_or(false), w.enclosure_rank);
        walls.push(LocalQueuedLine {
            order: 0, fid: w.id as f32, cat: w.style_index.unwrap_or(wall_style) as f32,
            width_m: w.thickness_meters, kind: f64::from(kind), min_zoom: w.min_zoom.saturating_sub(1),
            start_dist_m: 0.0, pts: buf.clone(),
        });
    }
}

pub(super) fn build_city_local_lines(geom: &RealizedSettlementGeometry) -> (Vec<f32>, Vec<f32>, Vec<f32>) {
    let style = geom.style_index;
    let street_style = geom.street_style_index.unwrap_or(style);
    let wall_style = geom.wall_style_index.unwrap_or(style);
    let (mut streets, mut rail_tracks, mut walls) = (Vec::new(), Vec::new(), Vec::new());
    let mut buf = Vec::with_capacity(64);

    for wl in &geom.water_lines {
        project_quantized_into(&wl.coords[..], 0.0, 0.0, 1.0, &mut buf);
        streets.push(LocalQueuedLine {
            order: street_draw_order(LINE_KIND_WATER), fid: wl.id as f32, cat: wall_style as f32,
            width_m: wl.width_meters, kind: f64::from(LINE_KIND_WATER),
            min_zoom: wl.min_zoom.saturating_sub(1), start_dist_m: 0.0, pts: buf.clone(),
        });
    }
    append_core_streets_and_walls(geom, street_style, wall_style, &mut streets, &mut rail_tracks, &mut walls, &mut buf);
    if let Some(ref pu) = geom.peri_urban {
        append_peri_urban_lines(pu, style, &mut streets, &mut walls, &mut buf);
    }
    (flush_local_lines(streets, true), flush_local_lines(rail_tracks, true), flush_local_lines(walls, false))
}

fn append_peri_urban_lines(
    pu: &crate::core::city_geometry::CityPeriUrbanBelt,
    style: u32,
    streets: &mut Vec<LocalQueuedLine>,
    walls: &mut Vec<LocalQueuedLine>,
    buf: &mut Vec<[f64; 2]>,
) {
    for wl in &pu.water_lines {
        project_quantized_into(&wl.coords[..], 0.0, 0.0, 1.0, buf);
        streets.push(LocalQueuedLine {
            order: street_draw_order(LINE_KIND_WATER), fid: wl.id as f32, cat: style as f32,
            width_m: wl.width_meters.max(1.2), kind: f64::from(LINE_KIND_WATER),
            min_zoom: wl.min_zoom.saturating_sub(1), start_dist_m: 0.0, pts: buf.clone(),
        });
    }
    for st in pu.streets.as_deref().unwrap_or(&[]) {
        project_quantized_into(&st.coords[..], 0.0, 0.0, 1.0, buf);
        streets.push(LocalQueuedLine {
            order: 3, fid: (1_500_000 + st.id) as f32, cat: style as f32,
            width_m: st.width_meters.max(1.2), kind: f64::from(LINE_KIND_DIRT_TRACK),
            min_zoom: st.min_zoom.saturating_sub(1), start_dist_m: 0.0, pts: buf.clone(),
        });
    }
    for w in &pu.enclosures {
        project_quantized_into(&w.coords[..], 0.0, 0.0, 1.0, buf);
        let kind = wall_line_kind(w.material, w.ruined.unwrap_or(false), w.enclosure_rank);
        walls.push(LocalQueuedLine {
            order: 0, fid: w.id as f32, cat: w.style_index.unwrap_or(style) as f32,
            width_m: w.thickness_meters, kind: f64::from(kind),
            min_zoom: w.min_zoom.saturating_sub(1), start_dist_m: 0.0, pts: buf.clone(),
        });
    }
}

pub(super) struct CityMacroOverrides {
    pub(super) override_box_merc: [f64; 4],
    pub(super) city_routes: Vec<f32>,
    pub(super) city_rails: Vec<f32>,
    pub(super) city_rails_through: Vec<f32>,
    pub(super) city_rail_services: Vec<f32>,
    pub(super) city_airships: Vec<f32>,
    pub(super) city_teleportation: Vec<f32>,
}

fn project_to_local(nx: &[f64], ny: &[f64], origin_nx: f64, origin_ny: f64, inv_mpm: f64) -> Vec<[f64; 2]> {
    nx.iter().zip(ny).map(|(&x, &y)| [(x - origin_nx) * inv_mpm, (y - origin_ny) * inv_mpm]).collect()
}

/// Builds ALL city-adjusted macro transit overrides (`routes`, `rails`, `rails_through`,
/// `rail_services`, `airships`, `teleportation`) with exact `f64` override bounds.
#[allow(clippy::too_many_arguments)]
pub(super) fn build_city_macro_overrides(
    world: &LoadedWorld,
    slice_cache: &SliceTileCache,
    s: &IndexedSettlement,
    geom: Arc<RealizedSettlementGeometry>,
    origin_nx: f64,
    origin_ny: f64,
    merc_per_meter: f64,
    override_r_m: f64,
) -> CityMacroOverrides {
    let half_merc = override_r_m * merc_per_meter;
    let (lo, hi) = ([origin_nx - half_merc, origin_ny - half_merc], [origin_nx + half_merc, origin_ny + half_merc]);
    let override_box_merc = [lo[0], lo[1], hi[0], hi[1]];
    let inv_mpm = 1.0 / merc_per_meter;
    let out_clip = ClipBox { lo: -override_r_m, hi: override_r_m };
    let lookup = RailStationLookup::build(&world.state);

    let road_cities = build_overlapping_city_ctxs(
        world, slice_cache, s, &geom, lo, hi, origin_nx, origin_ny, merc_per_meter, HubTarget::Road, &lookup.nodes_lon_lat,
    );
    let mut city_routes = Vec::new();
    let (mut cands, mut scratch) = (Vec::new(), Vec::with_capacity(128));
    slice_cache.grids.routes.collect_sorted(lo, hi, &mut cands);
    for &idx in &cands {
        let l = &slice_cache.routes[idx as usize];
        if l.max_nx < lo[0] || l.min_nx > hi[0] || l.max_ny < lo[1] || l.min_ny > hi[1] { continue; }
        let local = project_to_local(&l.nx, &l.ny, origin_nx, origin_ny, inv_mpm);
        let skip = l.cat > 3.5 || l.scalar_b == 3.0 || l.scalar_b == 4.0;
        let runs = adjust_road_runs_ctx(vec![local], &road_cities, skip);
        for run in &runs {
            for clipped in clip_tile_polyline_with_phase(run, out_clip, 0.0) {
                build_line_pts(&clipped, f64::from(l.scalar_a), f64::from(l.scalar_b), &mut scratch);
                append_run_as_clipped_segments(&scratch, [l.fid, l.cat], DEFAULT_MAX_MITER as f32, &mut city_routes);
            }
        }
    }

    let rail_cities = build_overlapping_city_ctxs(
        world, slice_cache, s, &geom, lo, hi, origin_nx, origin_ny, merc_per_meter, HubTarget::Rail, &lookup.nodes_lon_lat,
    );
    let (city_rails, city_rails_through) =
        compile_city_rails(world, slice_cache, &rail_cities, &lookup, lo, hi, origin_nx, origin_ny, inv_mpm, out_clip);
    let pieces = build_rail_service_pieces(&world.state);
    let city_rail_services = build_city_rail_services_segments(
        &world.state, &pieces, &rail_cities, &lookup, lo, hi, origin_nx, origin_ny, merc_per_meter, out_clip,
    );

    let air_cities = build_overlapping_city_ctxs(
        world, slice_cache, s, &geom, lo, hi, origin_nx, origin_ny, merc_per_meter, HubTarget::Airship, &lookup.nodes_lon_lat,
    );
    let city_airships = build_city_airships_override(&world.state, &air_cities, lo, hi, origin_nx, origin_ny, inv_mpm, out_clip);

    let tp_cities = build_overlapping_city_ctxs(
        world, slice_cache, s, &geom, lo, hi, origin_nx, origin_ny, merc_per_meter, HubTarget::Teleport, &lookup.nodes_lon_lat,
    );
    let city_teleportation = build_city_teleportation_override(&world.state, &tp_cities, lo, hi, origin_nx, origin_ny, inv_mpm, out_clip);

    CityMacroOverrides {
        override_box_merc, city_routes, city_rails, city_rails_through,
        city_rail_services, city_airships, city_teleportation,
    }
}
