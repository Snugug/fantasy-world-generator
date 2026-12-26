//! Per-tile compilation of macro `Routes` and `Rails` with city-footprint clipping and rail hub
//! deflection at `z >= 7`, targeting either CPU `LineMesh` or GPU `ClippedSegment`s.

use super::cache::{IndexedSettlement, SliceTileCache};
use super::line_extrude::{clip_tile_polyline_with_phase, LineSink, TileLineRun, DEFAULT_MAX_MITER};
use super::macro_adjust::{adjust_rail_runs, adjust_road_runs, poly_bbox};
use super::macro_prep::{PreprojectedMacroLine, STATION_THROUGH_SCALAR_B};
use super::spatial_grid::MercatorCsrGrid;
use crate::core::city_geometry::{CityGroundKind, RealizedSettlementGeometry, CITY_METER_SCALE};
use crate::core::geo::{deg_to_rad, lon_lat_to_mercator_normalized, mercator_normalized_to_lon_lat};
use crate::loaded_world::LoadedWorld;
use crate::math::len2;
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
    pub station_box: Option<[f64; 4]>,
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
    for pair in ring.as_chunks::<2>().0 {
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
    let station_box = station_quad.as_deref().map(poly_bbox);
    ActiveCityFootprint {
        origin_x,
        origin_y,
        tu_per_m,
        road_handoff_r,
        urban_hull,
        urban_box,
        station_quad,
        station_box,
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

/// Streams a normalized Mercator polyline directly into tile-space clipped runs (preserving phase)
/// without allocating a full unclipped projected coordinate vector.
fn clip_norm_polyline_with_phase(frame: &TileFrame, nx: &[f64], ny: &[f64], clip: ClipBox) -> Vec<TileLineRun> {
    if nx.len() < 2 {
        return Vec::new();
    }
    let mut runs = Vec::new();
    let mut cur: Vec<[f64; 2]> = Vec::new();
    let mut cur_start = 0.0;
    let mut cum = 0.0;
    let mut a = frame.to_tile([nx[0], ny[0]]);
    for i in 1..nx.len() {
        let b = frame.to_tile([nx[i], ny[i]]);
        let seg_len = len2(b[0] - a[0], b[1] - a[1]);
        if let Some((t0, t1)) = clip.segment(a, b) {
            let p0 = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
            let p1 = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
            if cur.is_empty() || t0 > 1e-6 {
                if cur.len() >= 2 {
                    runs.push(TileLineRun { pts: std::mem::take(&mut cur), start_dist: cur_start });
                } else {
                    cur.clear();
                }
                cur_start = cum + t0 * seg_len;
                cur.push(p0);
            }
            let prev = *cur.last().unwrap();
            if (p1[0] - prev[0]).powi(2) + (p1[1] - prev[1]).powi(2) > 1e-6 {
                cur.push(p1);
            }
            if t1 < 1.0 - 1e-6 {
                if cur.len() >= 2 {
                    runs.push(TileLineRun { pts: std::mem::take(&mut cur), start_dist: cur_start });
                } else {
                    cur.clear();
                }
            }
        } else if cur.len() >= 2 {
            runs.push(TileLineRun { pts: std::mem::take(&mut cur), start_dist: cur_start });
        } else {
            cur.clear();
        }
        cum += seg_len;
        a = b;
    }
    if cur.len() >= 2 {
        runs.push(TileLineRun { pts: cur, start_dist: cur_start });
    }
    runs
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

fn rail_adjust_clip(cities: &[ActiveCityFootprint]) -> ClipBox {
    let mut buf = 512.0_f64;
    for city in cities {
        if let Some(ref th) = city.rail_throat {
            let need = th.deflect_r + 128.0;
            buf = buf.max(need.min(8192.0));
        }
    }
    ClipBox::with_buffer(buf)
}

/// What every macro line of one tile is compiled against: the tile, the cities it touches, and
/// the box lines are clipped to before they are adjusted round those cities.
#[derive(Clone, Copy)]
struct MacroLineTile<'a> {
    frame: &'a TileFrame,
    cities: &'a [ActiveCityFootprint],
    is_rails: bool,
    adjust_clip: ClipBox,
}

fn compile_one_macro_line(
    line: &PreprojectedMacroLine,
    tile: MacroLineTile<'_>,
    sink: &mut LineSink<'_>,
    scratch: &mut Vec<LinePt>,
    through_runs: &mut Vec<Vec<[f64; 2]>>,
) {
    let MacroLineTile { frame, cities, is_rails, adjust_clip } = tile;
    let style = [line.fid, line.cat];
    let (sa, sb) = (f64::from(line.scalar_a), f64::from(line.scalar_b));
    if cities.is_empty() {
        for clipped in clip_norm_polyline_with_phase(frame, &line.nx, &line.ny, MACRO_CLIP) {
            sink.push_tile_run(&clipped, style, sa, sb, DEFAULT_MAX_MITER, scratch);
        }
        return;
    }
    let pre_runs: Vec<Vec<[f64; 2]>> = clip_norm_polyline_with_phase(frame, &line.nx, &line.ny, adjust_clip)
        .into_iter()
        .map(|r| r.pts)
        .collect();
    if pre_runs.is_empty() {
        return;
    }
    if is_rails {
        through_runs.clear();
        let runs = if line.is_tunnel {
            pre_runs
        } else {
            adjust_rail_runs(pre_runs, line.route_id, cities, through_runs)
        };
        emit_runs_clipped(&runs, style, sa, sb, sink, scratch);
        emit_runs_clipped(through_runs, style, sa, f64::from(STATION_THROUGH_SCALAR_B), sink, scratch);
    } else {
        let skip_handoff = line.cat > 3.5 || line.scalar_b == 3.0 || line.scalar_b == 4.0;
        let runs = adjust_road_runs(pre_runs, cities, skip_handoff);
        emit_runs_clipped(&runs, style, sa, sb, sink, scratch);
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
    let adjust_clip = if is_rails && !cities.is_empty() { rail_adjust_clip(cities) } else { touch_clip };
    let tile = MacroLineTile { frame: &frame, cities, is_rails, adjust_clip };
    let mut scratch = Vec::with_capacity(256);
    let mut through_runs = Vec::new();
    for line in lines.iter().filter(|l| frame.touches(touch_clip, [l.min_nx, l.min_ny], [l.max_nx, l.max_ny])) {
        compile_one_macro_line(line, tile, sink, &mut scratch, &mut through_runs);
    }
}

/// CSR-grid accelerated macro `Routes` / `Rails` compiler for the tile `frame`.
pub fn compile_macro_line_layer_indexed(
    lines: &[PreprojectedMacroLine],
    grid: &MercatorCsrGrid,
    cities: &[ActiveCityFootprint],
    is_rails: bool,
    frame: TileFrame,
    sink: &mut LineSink<'_>,
) {
    let touch_clip = if cities.is_empty() { MACRO_CLIP } else { ClipBox::with_buffer(512.0) };
    let adjust_clip = if is_rails && !cities.is_empty() { rail_adjust_clip(cities) } else { touch_clip };
    let [lo, hi] = frame.normalized(touch_clip);
    let mut cands = Vec::new();
    grid.collect_sorted(lo, hi, &mut cands);
    let tile = MacroLineTile { frame: &frame, cities, is_rails, adjust_clip };
    let mut scratch = Vec::with_capacity(256);
    let mut through_runs = Vec::new();
    for &idx in &cands {
        let line = &lines[idx as usize];
        if !frame.touches(touch_clip, [line.min_nx, line.min_ny], [line.max_nx, line.max_ny]) {
            continue;
        }
        compile_one_macro_line(line, tile, sink, &mut scratch, &mut through_runs);
    }
}
