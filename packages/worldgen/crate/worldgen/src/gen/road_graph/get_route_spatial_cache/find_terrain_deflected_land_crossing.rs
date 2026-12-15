//! Port of packages/generator/src/road-graph/get-route-spatial-cache/find-terrain-deflected-land-crossing.ts.

use crate::core::{Settlement, WorldState};
use crate::gen::road_graph::lake_dry_index::get_lake_polygon_index;
use crate::gen::road_graph::river_crossing_index::get_river_crossing_index;
use crate::gen::road_graph::smooth_single_road_chain_coords::compute_dry_step_waypoints;
use crate::gen::spline::{sample_centripetal_catmull_rom_spans, Point2D};
use crate::gen::voronoi_geom::{get_shared_voronoi_edge, NearestCellIndex};
use fmg_js::fround;
use fmg_js::jsb::Float32Array;
use rustc_hash::FxHashMap;
use std::cell::RefCell;

pub const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

#[inline]
pub fn is_dry_land_cell(state: &WorldState, c: usize) -> bool {
    state.cells.elevation_meters[c] >= 0.0 && state.cells.waterbody_id[c] == -1
}

#[inline]
pub fn is_ocean_cell(state: &WorldState, c: usize) -> bool {
    state.cells.waterbody_id[c] == 0 && state.cells.elevation_meters[c] < 0.0
}

pub fn segment_stays_dry_land(state: &WorldState, p0: Point2D, p1: Point2D, hint_cell: usize) -> bool {
    // Pure in its arguments for a fixed world: memoised while a `MemoScope` is open.
    crate::memo::memo_bool(|m| &mut m.segment_stays_dry_land, crate::memo::seg_key(p0, p1, hint_cell), || {
        segment_stays_dry_land_uncached(state, p0, p1, hint_cell)
    })
}

fn segment_stays_dry_land_uncached(state: &WorldState, p0: Point2D, p1: Point2D, hint_cell: usize) -> bool {
    let x0 = fround(p0[0]);
    let y0 = fround(p0[1]);
    let x1 = fround(p1[0]);
    let y1 = fround(p1[1]);
    let lake_idx = get_lake_polygon_index(state);
    if lake_idx.segment_crosses_any_lake([x0, y0], [x1, y1]) {
        return false;
    }
    let nearest = NearestCellIndex::new(&state.mesh);
    // Fast path: if both endpoints fall in deep-dry cells that are identical or 1-ring neighbors,
    // every Voronoi cell along the segment is guaranteed dry land (skips 27 redundant nearest walks).
    let spatial = super::get_route_spatial_cache(state);
    let c0 = nearest.find(x0, y0, hint_cell as f64);
    if !is_dry_land_cell(state, c0) {
        return false;
    }
    let c1 = nearest.find(x1, y1, c0 as f64);
    if !is_dry_land_cell(state, c1) {
        return false;
    }
    if spatial.deep_dry[c0] == 1 && spatial.deep_dry[c1] == 1 {
        if c0 == c1 {
            return true;
        }
        let s = state.mesh.cell_neighbor_offsets[c0] as usize;
        let e = state.mesh.cell_neighbor_offsets[c0 + 1] as usize;
        if state.mesh.cell_neighbor_ids[s..e].contains(&(c1 as u32)) {
            return true;
        }
    }
    let eps = 2.5e-5;
    let mut hint = c0;
    for s in 1..16 {
        let t = s as f64 / 16.0;
        let lon = fround(x0 + (x1 - x0) * t);
        let lat = fround(y0 + (y1 - y0) * t);
        hint = nearest.find(lon, lat, hint as f64);
        if !is_dry_land_cell(state, hint) {
            return false;
        }
        if s == 4 || s == 8 || s == 12 {
            let h = hint as f64;
            if !is_dry_land_cell(state, nearest.find(lon + eps, lat, h))
                || !is_dry_land_cell(state, nearest.find(lon - eps, lat, h))
                || !is_dry_land_cell(state, nearest.find(lon, lat + eps, h))
                || !is_dry_land_cell(state, nearest.find(lon, lat - eps, h))
            {
                return false;
            }
        }
    }
    true
}

pub fn find_terrain_deflected_land_crossing(state: &WorldState, u: usize, v: usize, p_u: Point2D, p_v: Point2D) -> Option<Point2D> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let edge = get_shared_voronoi_edge(mesh, u, v)?;

    let s_u = mesh.cell_neighbor_offsets[u] as usize;
    let e_u = mesh.cell_neighbor_offsets[u + 1] as usize;
    let s_v = mesh.cell_neighbor_offsets[v] as usize;
    let e_v = mesh.cell_neighbor_offsets[v + 1] as usize;
    let base_pair_h = fmg_js::max_n(&[0.0, cells.elevation_meters[u] as f64, cells.elevation_meters[v] as f64]);
    let mut dry0 = true;
    let mut dry1 = true;
    let mut h0 = base_pair_h;
    let mut h1 = base_pair_h;

    for i in s_u..e_u {
        let w = mesh.cell_neighbor_ids[i] as usize;
        if w == v {
            continue;
        }
        let mut is_common = false;
        for j in s_v..e_v {
            if mesh.cell_neighbor_ids[j] as usize == w {
                is_common = true;
                break;
            }
        }
        if !is_common {
            continue;
        }
        let wx = mesh.cell_lon[w] as f64;
        let wy = mesh.cell_lat[w] as f64;
        let dx0 = wx - edge.v0[0];
        let dy0 = wy - edge.v0[1];
        let d0 = dx0 * dx0 + dy0 * dy0;
        let dx1 = wx - edge.v1[0];
        let dy1 = wy - edge.v1[1];
        let d1 = dx1 * dx1 + dy1 * dy1;
        let w_dry = is_dry_land_cell(state, w);
        let w_h = if w_dry { fmg_js::max(0.0, cells.elevation_meters[w] as f64) } else { 99_999.0 };
        if d0 <= d1 {
            dry0 = w_dry;
            h0 = w_h;
        } else {
            dry1 = w_dry;
            h1 = w_h;
        }
    }

    let preferred_alpha = if !dry0 && dry1 {
        0.68
    } else if dry0 && !dry1 {
        0.32
    } else if h0 > h1 + 220.0 {
        0.78
    } else if h1 > h0 + 220.0 {
        0.22
    } else if h0 > h1 + 55.0 {
        0.65
    } else if h1 > h0 + 55.0 {
        0.35
    } else {
        0.5
    };

    let edge_weight = if (h0 - h1).abs() > 180.0 { 0.86 } else { 0.72 };
    let center_weight = 1.0 - edge_weight;
    let hydro = get_river_crossing_index(state);
    // Prefer candidates that stay clear of waterfalls and do not land inside wide river polygons.
    let mut fallback_dry: Option<Point2D> = None;
    for alpha in [preferred_alpha, 0.5, 0.38, 0.62, 0.25, 0.75, 0.15, 0.85] {
        let ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha;
        let ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha;
        let cand: Point2D = [
            fround(ex * edge_weight + (p_u[0] + p_v[0]) * 0.5 * center_weight),
            fround(ey * edge_weight + (p_u[1] + p_v[1]) * 0.5 * center_weight),
        ];
        if segment_stays_dry_land(state, p_u, cand, u) && segment_stays_dry_land(state, cand, p_v, v) {
            let wf_clear = !hydro.near_waterfall(cand[0], cand[1], 0.0)
                && !hydro.segment_near_waterfall(p_u, cand, 0.0)
                && !hydro.segment_near_waterfall(cand, p_v, 0.0);
            let out_of_river = hydro.query_river_water(cand[0], cand[1], 12.0, 22.0).is_none();
            if wf_clear && out_of_river {
                return Some(cand);
            }
            if fallback_dry.is_none() && wf_clear {
                fallback_dry = Some(cand);
            }
        }
    }
    if let Some(cand) = fallback_dry {
        return Some(cand);
    }

    for alpha in [0.5, 0.35, 0.65, 0.2, 0.8] {
        let cand: Point2D = [
            fround(edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha),
            fround(edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha),
        ];
        if segment_stays_dry_land(state, p_u, cand, u) && segment_stays_dry_land(state, cand, p_v, v) {
            return Some(cand);
        }
    }

    if segment_stays_dry_land(state, p_u, p_v, u) {
        return None;
    }

    Some([fround(edge.midpoint[0]), fround(edge.midpoint[1])])
}

pub fn build_safe_land_coordinates(
    state: &WorldState,
    cell_path: &[usize],
    from_settlement: &Settlement,
    to_settlement: &Settlement,
) -> Float32Array {
    let mesh = &state.mesh;
    let cell_pt = |idx: usize| -> Point2D {
        if idx == 0 {
            return [fround(from_settlement.lon), fround(from_settlement.lat)];
        }
        if idx == cell_path.len() - 1 {
            return [fround(to_settlement.lon), fround(to_settlement.lat)];
        }
        let c = cell_path[idx];
        [mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64]
    };

    let mut anchors: Vec<Point2D> = vec![cell_pt(0)];
    let mut hints: Vec<usize> = vec![cell_path[0]];

    for i in 0..cell_path.len().saturating_sub(1) {
        let u = cell_path[i];
        let v = cell_path[i + 1];
        let p_u = cell_pt(i);
        let p_v = cell_pt(i + 1);
        if let Some(waypoints) = compute_dry_step_waypoints(state, u, v, p_u, p_v) {
            for wp in waypoints {
                anchors.push(wp.pt);
                hints.push(wp.hint);
            }
        }
        anchors.push(p_v);
        hints.push(v);
    }

    let spans = sample_centripetal_catmull_rom_spans(&anchors, 4.0);
    let mut out: Vec<f32> = vec![anchors[0][0] as f32, anchors[0][1] as f32];

    for (k, span) in spans.iter().enumerate() {
        let hint = hints[k];
        let mut span_dry = true;
        for s in 0..span.len() - 1 {
            let q0: Point2D = [fround(span[s][0]), fround(span[s][1])];
            let q1: Point2D = [fround(span[s + 1][0]), fround(span[s + 1][1])];
            if !segment_stays_dry_land(state, q0, q1, hint) {
                span_dry = false;
                break;
            }
        }
        if span_dry {
            for p in &span[1..] {
                out.push(p[0] as f32);
                out.push(p[1] as f32);
            }
        } else {
            let a0 = anchors[k];
            let a1 = anchors[k + 1];
            if segment_stays_dry_land(state, a0, a1, hint) {
                for s in 1..=4 {
                    let u = s as f64 / 4.0;
                    out.push((a0[0] + (a1[0] - a0[0]) * u) as f32);
                    out.push((a0[1] + (a1[1] - a0[1]) * u) as f32);
                }
            } else {
                out.push(a1[0] as f32);
                out.push(a1[1] as f32);
            }
        }
    }
    Float32Array::from(out)
}

/// Scratch buffers for the A* searches (`gen` stamps validity per search).
#[derive(Clone, Debug)]
pub struct RouteSearchScratch {
    pub g_score: Vec<f64>,
    pub raw_meters: Vec<f64>,
    pub came_from: Vec<i32>,
    pub closed: Vec<u8>,
    pub stamp: Vec<u32>,
    pub gen: u32,
    /// findMeshPath's straight way on from each cell to the goal, for the search whose `gen` is in
    /// `to_goal_stamp` (made when first wanted).
    pub to_goal: Option<Vec<f64>>,
    pub to_goal_stamp: Option<Vec<u32>>,
    /// The open set of the searches that can use a decrease-key heap (see `OpenSet`).
    pub heap: crate::indexed_heap::IndexedHeap,
}

pub fn create_route_search_scratch(cell_count: usize) -> RouteSearchScratch {
    RouteSearchScratch {
        g_score: vec![0.0; cell_count],
        raw_meters: vec![0.0; cell_count],
        came_from: vec![0; cell_count],
        closed: vec![0; cell_count],
        stamp: vec![0; cell_count],
        gen: 0,
        to_goal: None,
        to_goal_stamp: None,
        heap: crate::indexed_heap::IndexedHeap::new(),
    }
}

/// `Point2D | 'direct'` of `RouteSpatialCache.oceanCrossings` (`null` is `None` around it).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum OceanCrossing {
    Point(Point2D),
    Direct,
}

pub struct RouteSpatialCache {
    pub stamp_values: [f64; 7],
    /// Memo of `findSafeOceanCrossing` by `(lo, hi)` cell pair (lookups only).
    pub ocean_crossings: RefCell<FxHashMap<(usize, usize), Option<OceanCrossing>>>,
    pub deep_ocean: Vec<u8>,
    pub deep_dry: Vec<u8>,
    pub is_coastal_land: Vec<u8>,
    pub peak_class: Vec<u8>,
    pub cell_visual_elev: Vec<f32>,
    pub half_edge_dist_meters: Vec<f32>,
    pub half_edge_eff_elev: Vec<f32>,
    /// Per mesh half-edge `cur -> nb`: whether a sea search may step along it, i.e.
    /// `isOceanCell(nb) && findSafeOceanCrossing(cur, nb) !== null` (both pure for the cache's
    /// world): 0 not yet known, 1 yes, -1 no.
    pub sea_step: Vec<std::cell::Cell<i8>>,
}
