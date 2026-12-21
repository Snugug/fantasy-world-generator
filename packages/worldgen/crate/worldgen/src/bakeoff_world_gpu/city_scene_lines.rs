//! City-local RTC line segment compilers (`city_streets`, `city_rail_tracks`, `city_walls`,
//! and city-adjusted macro `city_routes`, `city_rails`, `city_rails_through` overrides) for
//! `CityGpuScene`. All coordinates, widths (`scalar_a`), and distances are in city-local meters
//! (Y-down, centered at the settlement origin).

use crate::bakeoff_tiles::cache::{IndexedSettlement, SliceTileCache};
use crate::bakeoff_tiles::city_codes::{
    project_quantized_into, street_draw_order, street_line_kind, wall_line_kind, LINE_KIND_DIRT_TRACK,
    LINE_KIND_FREIGHT_TRACK, LINE_KIND_RAIL_BRIDGE_DECK, LINE_KIND_WATER,
};
use crate::bakeoff_tiles::line_extrude::{
    append_run_as_clipped_segments, build_line_pts, clip_tile_polyline_with_phase, TileLineRun, DEFAULT_MAX_MITER,
};
use crate::bakeoff_tiles::macro_adjust::{adjust_rail_runs, adjust_road_runs, poly_bbox};
use crate::bakeoff_tiles::macro_lines::{ActiveCityFootprint, RailThroatFrame};
use crate::bakeoff_tiles::macro_prep::STATION_THROUGH_SCALAR_B;
use crate::core::city_geometry::{CityGroundKind, CityStreetTier, RealizedSettlementGeometry};
use crate::tile_clip::ClipBox;
use crate::tile_lines::LinePt;
use std::sync::Arc;

pub(super) struct LocalQueuedLine {
    pub(super) order: u8,
    pub(super) fid: f32,
    pub(super) cat: f32,
    pub(super) width_m: f64,
    pub(super) kind: f64,
    pub(super) pts: Vec<[f64; 2]>,
}

pub(super) fn flush_local_lines(mut queued: Vec<LocalQueuedLine>, sort: bool) -> Vec<f32> {
    if sort && queued.len() > 1 {
        queued.sort_by_key(|q| q.order);
    }
    let mut out = Vec::new();
    let mut scratch = Vec::with_capacity(64);
    for q in queued {
        if q.pts.len() < 2 {
            continue;
        }
        let run = TileLineRun { pts: q.pts, start_dist: 0.0 };
        build_line_pts(&run, q.width_m, q.kind, &mut scratch);
        append_run_as_clipped_segments(&scratch, [q.fid, q.cat], DEFAULT_MAX_MITER as f32, &mut out);
    }
    out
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
        if st.rail_crossing.is_some() {
            continue;
        }
        project_quantized_into(&st.coords[..], 0.0, 0.0, 1.0, buf);
        let (target, order, kind) = if st.rail_bridge.unwrap_or(false) {
            (&mut *rail_tracks, 0u8, LINE_KIND_RAIL_BRIDGE_DECK)
        } else if st.freight.unwrap_or(false) || st.tier == CityStreetTier::RailSpur {
            let k = if st.freight.unwrap_or(false) { LINE_KIND_FREIGHT_TRACK } else { 7.0 };
            (&mut *rail_tracks, 1u8, k)
        } else {
            let k = street_line_kind(st.tier);
            (&mut *streets, street_draw_order(k), k)
        };
        target.push(LocalQueuedLine {
            order,
            fid: st.id as f32,
            cat: street_style as f32,
            width_m: st.width_meters,
            kind: f64::from(kind),
            pts: buf.clone(),
        });
    }
    for w in &geom.walls {
        project_quantized_into(&w.coords[..], 0.0, 0.0, 1.0, buf);
        let kind = wall_line_kind(w.material, w.ruined.unwrap_or(false), w.enclosure_rank);
        walls.push(LocalQueuedLine {
            order: 0,
            fid: w.id as f32,
            cat: w.style_index.unwrap_or(wall_style) as f32,
            width_m: w.thickness_meters,
            kind: f64::from(kind),
            pts: buf.clone(),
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
            order: street_draw_order(LINE_KIND_WATER),
            fid: wl.id as f32,
            cat: wall_style as f32,
            width_m: wl.width_meters,
            kind: f64::from(LINE_KIND_WATER),
            pts: buf.clone(),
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
            order: street_draw_order(LINE_KIND_WATER),
            fid: wl.id as f32,
            cat: style as f32,
            width_m: wl.width_meters.max(1.2),
            kind: f64::from(LINE_KIND_WATER),
            pts: buf.clone(),
        });
    }
    for st in pu.streets.as_deref().unwrap_or(&[]) {
        project_quantized_into(&st.coords[..], 0.0, 0.0, 1.0, buf);
        streets.push(LocalQueuedLine {
            order: 3,
            fid: (1_500_000 + st.id) as f32,
            cat: style as f32,
            width_m: st.width_meters.max(1.2),
            kind: f64::from(LINE_KIND_DIRT_TRACK),
            pts: buf.clone(),
        });
    }
    for w in &pu.enclosures {
        if w.enclosure_rank == 0 {
            continue;
        }
        project_quantized_into(&w.coords[..], 0.0, 0.0, 1.0, buf);
        let kind = wall_line_kind(w.material, w.ruined.unwrap_or(false), w.enclosure_rank);
        walls.push(LocalQueuedLine {
            order: 0,
            fid: w.id as f32,
            cat: w.style_index.unwrap_or(style) as f32,
            width_m: w.thickness_meters,
            kind: f64::from(kind),
            pts: buf.clone(),
        });
    }
}

fn build_meter_footprint(geom: Arc<RealizedSettlementGeometry>) -> ActiveCityFootprint {
    let mut ring_buf = Vec::new();
    let urban_hull = geom
        .ground_areas
        .iter()
        .find(|g| g.kind == CityGroundKind::UrbanPad && g.ring.len() >= 6)
        .map(|g| {
            project_quantized_into(&g.ring[..], 0.0, 0.0, 1.0, &mut ring_buf);
            ring_buf.clone()
        });
    let urban_box = urban_hull.as_deref().map(poly_bbox).unwrap_or([0.0; 4]);
    let (road_handoff_r, station_quad, rail_throat) = match &geom.transit_hubs {
        Some(h) => {
            let quad = h
                .rail_station_outline_m
                .as_ref()
                .and_then(|o| o.as_ref())
                .map(|pts| pts.iter().map(|&[mx, my]| [mx, -my]).collect::<Vec<_>>());
            let throat = h.rail_hub_meters.map(|[hx_m, hy_m]| RailThroatFrame {
                hub_x: hx_m,
                hub_y: -hy_m,
                deflect_r: h.rail_deflect_radius_m,
                ux: h.rail_axis_rad.cos(),
                uy: -h.rail_axis_rad.sin(),
                la: h.rail_throat_ends_m.a,
                lb: h.rail_throat_ends_m.b,
                cut_between: false,
                fade_between: true,
            });
            (h.road_hand_off_radius_m, quad, throat)
        }
        None => (450.0, None, None),
    };
    let station_box = station_quad.as_deref().map(poly_bbox);
    ActiveCityFootprint {
        origin_x: 0.0,
        origin_y: 0.0,
        tu_per_m: 1.0,
        road_handoff_r,
        urban_hull,
        urban_box,
        station_quad,
        station_box,
        rail_throat,
        geom,
    }
}

fn emit_local_override_runs(
    runs: &[Vec<[f64; 2]>],
    clip: ClipBox,
    style: [f32; 2],
    sa: f64,
    sb: f64,
    out: &mut Vec<f32>,
    scratch: &mut Vec<LinePt>,
) {
    for run in runs {
        for clipped in clip_tile_polyline_with_phase(run, clip, 0.0) {
            build_line_pts(&clipped, sa, sb, scratch);
            append_run_as_clipped_segments(scratch, style, DEFAULT_MAX_MITER as f32, out);
        }
    }
}

fn project_override_runs(
    l: &crate::bakeoff_tiles::macro_prep::PreprojectedMacroLine,
    origin_nx: f64,
    origin_ny: f64,
    inv_mpm: f64,
    pre_clip: ClipBox,
) -> Vec<Vec<[f64; 2]>> {
    let local: Vec<[f64; 2]> = l.nx.iter().zip(&l.ny).map(|(&x, &y)| [(x - origin_nx) * inv_mpm, (y - origin_ny) * inv_mpm]).collect();
    clip_tile_polyline_with_phase(&local, pre_clip, 0.0).into_iter().map(|r| r.pts).collect()
}

/// Builds city-adjusted macro road & rail override segments (`city_routes`, `city_rails`,
/// `city_rails_through`) clipped cleanly to the city's override square `[-override_r_m, override_r_m]²`.
#[allow(clippy::too_many_arguments)]
pub(super) fn build_city_macro_overrides(
    slice_cache: &SliceTileCache,
    _s: &IndexedSettlement,
    geom: Arc<RealizedSettlementGeometry>,
    origin_nx: f64,
    origin_ny: f64,
    merc_per_meter: f64,
    override_r_m: f64,
) -> ([f32; 4], Vec<f32>, Vec<f32>, Vec<f32>) {
    let half_merc = override_r_m * merc_per_meter;
    let (lo, hi) = ([origin_nx - half_merc, origin_ny - half_merc], [origin_nx + half_merc, origin_ny + half_merc]);
    let override_box_merc = [lo[0] as f32, lo[1] as f32, hi[0] as f32, hi[1] as f32];
    let inv_mpm = 1.0 / merc_per_meter;
    let out_clip = ClipBox { lo: -override_r_m, hi: override_r_m };
    let pre_clip = ClipBox { lo: -(override_r_m + 512.0), hi: override_r_m + 512.0 };
    let cities = [build_meter_footprint(geom)];
    let (mut city_routes, mut city_rails, mut city_rails_through) = (Vec::new(), Vec::new(), Vec::new());
    let (mut cands, mut scratch, mut through) = (Vec::new(), Vec::with_capacity(128), Vec::new());

    slice_cache.grids.routes.collect_sorted(lo, hi, &mut cands);
    for &idx in &cands {
        let l = &slice_cache.routes[idx as usize];
        if l.max_nx < lo[0] || l.min_nx > hi[0] || l.max_ny < lo[1] || l.min_ny > hi[1] { continue; }
        let pre = project_override_runs(l, origin_nx, origin_ny, inv_mpm, pre_clip);
        if pre.is_empty() { continue; }
        let skip = l.cat > 3.5 || l.scalar_b == 3.0 || l.scalar_b == 4.0;
        let runs = adjust_road_runs(pre, &cities, skip);
        emit_local_override_runs(&runs, out_clip, [l.fid, l.cat], f64::from(l.scalar_a), f64::from(l.scalar_b), &mut city_routes, &mut scratch);
    }

    slice_cache.grids.rails.collect_sorted(lo, hi, &mut cands);
    for &idx in &cands {
        let l = &slice_cache.rails[idx as usize];
        if l.max_nx < lo[0] || l.min_nx > hi[0] || l.max_ny < lo[1] || l.min_ny > hi[1] { continue; }
        let pre = project_override_runs(l, origin_nx, origin_ny, inv_mpm, pre_clip);
        if pre.is_empty() { continue; }
        through.clear();
        let runs = if l.is_tunnel { pre } else { adjust_rail_runs(pre, l.route_id, &cities, &mut through) };
        emit_local_override_runs(&runs, out_clip, [l.fid, l.cat], f64::from(l.scalar_a), f64::from(l.scalar_b), &mut city_rails, &mut scratch);
        emit_local_override_runs(&through, out_clip, [l.fid, l.cat], f64::from(l.scalar_a), f64::from(STATION_THROUGH_SCALAR_B), &mut city_rails_through, &mut scratch);
    }
    (override_box_merc, city_routes, city_rails, city_rails_through)
}
