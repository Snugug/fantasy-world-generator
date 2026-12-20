//! Per-tile compilation of macro `Routes` and `Rails` with city-footprint clipping and rail hub
//! deflection at `z >= 7`, targeting either CPU `LineMesh` or Candidate A's GPU `ClippedSegment`s.

use super::cache::{IndexedSettlement, SliceTileCache};
use super::line_extrude::{clip_tile_polyline_with_phase, LineSink, DEFAULT_MAX_MITER};
use super::macro_adjust::{adjust_rail_runs, adjust_road_runs, poly_bbox};
use super::macro_prep::{PreprojectedMacroLine, STATION_THROUGH_SCALAR_B};
use crate::core::city_geometry::{CityGroundKind, RealizedSettlementGeometry, CITY_METER_SCALE};
use crate::core::geo::{deg_to_rad, lon_lat_to_mercator_normalized, mercator_normalized_to_lon_lat};
use crate::loaded_world::LoadedWorld;
use crate::tile_clip::{ClipBox, TileFrame, TILE_EXTENT};
use crate::tile_lines::LinePt;
use std::sync::Arc;

const MACRO_CLIP: ClipBox = ClipBox::with_buffer(128.0);
const STATION_TRACK_SPACING_M: f64 = 3.4;
const STATION_TRACKS_APART_PX: f64 = 0.125;

/// Active city footprint and rail throat geometry in tile units for `z >= 7` macro-line adjustment.
pub struct ActiveCityFootprint {
    pub origin_x: f64,
    pub origin_y: f64,
    pub tu_per_m: f64,
    pub road_handoff_r: f64,
    pub urban_hull: Option<Vec<[f64; 2]>>,
    pub urban_box: [f64; 4],
    pub station_quad: Option<Vec<[f64; 2]>>,
    pub rail_throat: Option<RailThroatFrame>,
    pub geom: Arc<RealizedSettlementGeometry>,
}

pub struct RailThroatFrame {
    pub hub_x: f64,
    pub hub_y: f64,
    pub deflect_r: f64,
    pub ux: f64,
    pub uy: f64,
    pub la: f64,
    pub lb: f64,
    pub cut_between: bool,
    pub fade_between: bool,
}

fn tile_units_per_meter(lat: f64, z: u32, radius_m: f64) -> f64 {
    let cos_lat = deg_to_rad(lat).cos().max(1e-4);
    (TILE_EXTENT * (1u64 << z.min(30)) as f64) / (2.0 * std::f64::consts::PI * radius_m * cos_lat)
}

fn project_q_ring(ring: &[i16], ox: f64, oy: f64, scale: f64) -> Vec<[f64; 2]> {
    let mut out = Vec::with_capacity(ring.len() / 2);
    for pair in ring.chunks_exact(2) {
        out.push([ox + (pair[0] as f64 / CITY_METER_SCALE) * scale, oy - (pair[1] as f64 / CITY_METER_SCALE) * scale]);
    }
    out
}

fn build_active_city(
    s: &IndexedSettlement,
    geom: Arc<RealizedSettlementGeometry>,
    frame: &TileFrame,
    z: u32,
    radius_m: f64,
) -> ActiveCityFootprint {
    let [origin_x, origin_y] = frame.to_tile(lon_lat_to_mercator_normalized(s.lon, s.lat));
    let tu_per_m = tile_units_per_meter(s.lat, z, radius_m);
    let urban_hull = geom
        .ground_areas
        .iter()
        .find(|g| g.kind == CityGroundKind::UrbanPad && g.ring.len() >= 6)
        .map(|g| project_q_ring(&g.ring[..], origin_x, origin_y, tu_per_m));
    let urban_box = urban_hull.as_deref().map(poly_bbox).unwrap_or([0.0; 4]);

    let (road_handoff_r, station_quad, rail_throat) = match &geom.transit_hubs {
        Some(h) => {
            let quad = h.rail_station_outline_m.as_ref().and_then(|o| o.as_ref()).map(|pts| {
                pts.iter().map(|&[mx, my]| [origin_x + mx * tu_per_m, origin_y - my * tu_per_m]).collect::<Vec<_>>()
            });
            let throat = h.rail_hub_meters.map(|[hx_m, hy_m]| {
                let px_per_m = (256.0 * (1u64 << z.min(30)) as f64)
                    / (2.0 * std::f64::consts::PI * radius_m * deg_to_rad(s.lat).cos().max(1e-4));
                let apart = STATION_TRACK_SPACING_M * px_per_m >= STATION_TRACKS_APART_PX;
                RailThroatFrame {
                    hub_x: origin_x + hx_m * tu_per_m,
                    hub_y: origin_y - hy_m * tu_per_m,
                    deflect_r: h.rail_deflect_radius_m * tu_per_m,
                    ux: h.rail_axis_rad.cos(),
                    uy: -h.rail_axis_rad.sin(),
                    la: h.rail_throat_ends_m.a * tu_per_m,
                    lb: h.rail_throat_ends_m.b * tu_per_m,
                    cut_between: apart,
                    fade_between: !apart && z >= 9,
                }
            });
            (h.road_hand_off_radius_m * tu_per_m, quad, throat)
        }
        None => (450.0 * tu_per_m, None, None),
    };
    ActiveCityFootprint {
        origin_x,
        origin_y,
        tu_per_m,
        road_handoff_r,
        urban_hull,
        urban_box,
        station_quad,
        rail_throat,
        geom,
    }
}

/// Resolves active cities touching tile `(z, x, y)` (empty when `z < 7`).
pub fn resolve_active_cities(
    world: &LoadedWorld,
    cache: &SliceTileCache,
    z: u32,
    x: u32,
    y: u32,
) -> Vec<ActiveCityFootprint> {
    if z < 7 {
        return Vec::new();
    }
    let frame = TileFrame::new(z, x, y);
    let [lo, hi] = frame.normalized(ClipBox::with_buffer(512.0));
    let [min_lon, max_lat] = mercator_normalized_to_lon_lat(lo[0], lo[1]);
    let [max_lon, min_lat] = mercator_normalized_to_lon_lat(hi[0], hi[1]);
    let radius_m = world.state.meta.planet_radius_meters;
    let mut out = Vec::new();
    for s in cache.settlements_in_bounds(min_lon, min_lat, max_lon, max_lat) {
        if let Some(geom) = cache.resolve_settlement_geometry(world, s.index) {
            out.push(build_active_city(s, geom, &frame, z, radius_m));
        }
    }
    out
}

fn emit_runs_clipped(
    runs: &[Vec<[f64; 2]>],
    style: [f32; 2],
    scalar_a: f64,
    scalar_b: f64,
    sink: &mut LineSink<'_>,
    scratch: &mut Vec<LinePt>,
) {
    for run in runs {
        for clipped in clip_tile_polyline_with_phase(run, MACRO_CLIP, 0.0) {
            sink.push_tile_run(&clipped, style, scalar_a, scalar_b, DEFAULT_MAX_MITER, scratch);
        }
    }
}

/// Compiles macro `Routes` or `Rails` for tile `(z, x, y)` into `sink`.
pub fn compile_macro_line_layer(
    lines: &[PreprojectedMacroLine],
    cities: &[ActiveCityFootprint],
    is_rails: bool,
    z: u32,
    x: u32,
    y: u32,
    sink: &mut LineSink<'_>,
) {
    let frame = TileFrame::new(z, x, y);
    let touch_clip = if cities.is_empty() { MACRO_CLIP } else { ClipBox::with_buffer(512.0) };
    let mut scratch = Vec::with_capacity(256);
    let mut through_runs = Vec::new();
    for line in lines.iter().filter(|l| frame.touches(touch_clip, [l.min_nx, l.min_ny], [l.max_nx, l.max_ny])) {
        let proj: Vec<[f64; 2]> = line.nx.iter().zip(&line.ny).map(|(&mx, &my)| frame.to_tile([mx, my])).collect();
        let style = [line.fid, line.cat];
        let (sa, sb) = (f64::from(line.scalar_a), f64::from(line.scalar_b));
        if cities.is_empty() {
            for clipped in clip_tile_polyline_with_phase(&proj, MACRO_CLIP, 0.0) {
                sink.push_tile_run(&clipped, style, sa, sb, DEFAULT_MAX_MITER, &mut scratch);
            }
            continue;
        }
        if is_rails {
            through_runs.clear();
            let runs = if line.is_tunnel {
                vec![proj]
            } else {
                adjust_rail_runs(vec![proj], line.route_id, cities, &mut through_runs)
            };
            emit_runs_clipped(&runs, style, sa, sb, sink, &mut scratch);
            emit_runs_clipped(&through_runs, style, sa, f64::from(STATION_THROUGH_SCALAR_B), sink, &mut scratch);
        } else {
            let skip_handoff = line.cat > 3.5 || line.scalar_b == 3.0 || line.scalar_b == 4.0;
            let runs = adjust_road_runs(vec![proj], cities, skip_handoff);
            emit_runs_clipped(&runs, style, sa, sb, sink, &mut scratch);
        }
    }
}
