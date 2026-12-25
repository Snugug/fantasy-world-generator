//! Find terrain deflected land crossing (`RouteSearchScratch`, `OceanCrossing`, `is_dry_land_cell`, `is_ocean_cell`) for get route spatial cache.

use crate::core::WorldState;
use crate::gen::road_graph::lake_dry_index::get_lake_polygon_index;
use crate::gen::road_graph::river_crossing_index::get_river_crossing_index;
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::{get_shared_voronoi_edge, SharedVoronoiEdge};
use rustc_hash::FxHashMap;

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
    let x0 = p0[0] as f32 as f64;
    let y0 = p0[1] as f32 as f64;
    let x1 = p1[0] as f32 as f64;
    let y1 = p1[1] as f32 as f64;
    let lake_idx = get_lake_polygon_index(state);
    if lake_idx.segment_crosses_any_lake([x0, y0], [x1, y1]) {
        return false;
    }
    let mesh = &state.mesh;
    // Fast path: if both endpoints fall in deep-dry cells that are identical or 1-ring neighbors,
    // every Voronoi cell along the segment is guaranteed dry land (skips 27 redundant nearest walks).
    let spatial = super::get_route_spatial_cache(state);
    let c0 = mesh.nearest_cell(x0, y0, hint_cell);
    if !is_dry_land_cell(state, c0) {
        return false;
    }
    let c1 = mesh.nearest_cell(x1, y1, c0);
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
        let lon = (x0 + (x1 - x0) * t) as f32 as f64;
        let lat = (y0 + (y1 - y0) * t) as f32 as f64;
        hint = mesh.nearest_cell(lon, lat, hint);
        if !is_dry_land_cell(state, hint) {
            return false;
        }
        if s == 4 || s == 8 || s == 12 {
            if !is_dry_land_cell(state, mesh.nearest_cell(lon + eps, lat, hint))
                || !is_dry_land_cell(state, mesh.nearest_cell(lon - eps, lat, hint))
                || !is_dry_land_cell(state, mesh.nearest_cell(lon, lat + eps, hint))
                || !is_dry_land_cell(state, mesh.nearest_cell(lon, lat - eps, hint))
            {
                return false;
            }
        }
    }
    true
}

/// The two cells flanking the edge between a pair of cells, one toward each end of the edge:
/// whether each is dry and how high it stands (99 999 when not dry).
struct EdgeFlanks {
    dry0: bool,
    dry1: bool,
    h0: f64,
    h1: f64,
}

impl EdgeFlanks {
    fn of(state: &WorldState, u: usize, v: usize, edge: &SharedVoronoiEdge) -> Self {
        let mesh = &state.mesh;
        let cells = &state.cells;
        let s_u = mesh.cell_neighbor_offsets[u] as usize;
        let e_u = mesh.cell_neighbor_offsets[u + 1] as usize;
        let s_v = mesh.cell_neighbor_offsets[v] as usize;
        let e_v = mesh.cell_neighbor_offsets[v + 1] as usize;
        let base_pair_h = [0.0, cells.elevation_meters[u] as f64, cells.elevation_meters[v] as f64].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let mut flanks = Self { dry0: true, dry1: true, h0: base_pair_h, h1: base_pair_h };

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
            let w_h = if w_dry { f64::max(0.0, cells.elevation_meters[w] as f64) } else { 99_999.0 };
            if d0 <= d1 {
                flanks.dry0 = w_dry;
                flanks.h0 = w_h;
            } else {
                flanks.dry1 = w_dry;
                flanks.h1 = w_h;
            }
        }
        flanks
    }

    /// How far along the edge (from its first end) to cross: away from a wet flank, else away
    /// from the higher one.
    fn preferred_alpha(&self) -> f64 {
        let (dry0, dry1, h0, h1) = (self.dry0, self.dry1, self.h0, self.h1);
        if !dry0 && dry1 {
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
        }
    }
}

/// A dry crossing point pulled from the edge toward the line between the two points, clear of
/// waterfalls: preferring candidates that do not land inside wide river polygons.
fn waterfall_clear_crossing(state: &WorldState, edge: &SharedVoronoiEdge, flanks: &EdgeFlanks, (u, v): (usize, usize), (p_u, p_v): (Point2D, Point2D)) -> Option<Point2D> {
    let (h0, h1) = (flanks.h0, flanks.h1);
    let edge_weight = if (h0 - h1).abs() > 180.0 { 0.86 } else { 0.72 };
    let center_weight = 1.0 - edge_weight;
    let hydro = get_river_crossing_index(state);
    // Prefer candidates that stay clear of waterfalls and do not land inside wide river polygons.
    let mut fallback_dry: Option<Point2D> = None;
    for alpha in [flanks.preferred_alpha(), 0.5, 0.38, 0.62, 0.25, 0.75, 0.15, 0.85] {
        let ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha;
        let ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha;
        let cand: Point2D = [
            ((ex * edge_weight + (p_u[0] + p_v[0]) * 0.5 * center_weight) as f32 as f64),
            ((ey * edge_weight + (p_u[1] + p_v[1]) * 0.5 * center_weight) as f32 as f64),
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
    fallback_dry
}

pub fn find_terrain_deflected_land_crossing(state: &WorldState, u: usize, v: usize, p_u: Point2D, p_v: Point2D) -> Option<Point2D> {
    let mesh = &state.mesh;
    let edge = get_shared_voronoi_edge(mesh, u, v)?;
    let flanks = EdgeFlanks::of(state, u, v, &edge);
    if let Some(cand) = waterfall_clear_crossing(state, &edge, &flanks, (u, v), (p_u, p_v)) {
        return Some(cand);
    }

    for alpha in [0.5, 0.35, 0.65, 0.2, 0.8] {
        let cand: Point2D = [
            ((edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha) as f32 as f64),
            ((edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha) as f32 as f64),
        ];
        if segment_stays_dry_land(state, p_u, cand, u) && segment_stays_dry_land(state, cand, p_v, v) {
            return Some(cand);
        }
    }

    if segment_stays_dry_land(state, p_u, p_v, u) {
        return None;
    }

    Some([(edge.midpoint[0] as f32 as f64), (edge.midpoint[1] as f32 as f64)])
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
    pub ocean_crossings: std::sync::Mutex<FxHashMap<(usize, usize), Option<OceanCrossing>>>,
    /// The index over the world's drawn landmass, built on first use and shared by every thread
    /// (see `landmass_index_of`).
    pub landmass_index: std::sync::Mutex<Option<std::sync::Arc<crate::gen::routes::land_clearance_at::LandmassPolygonIndex>>>,
    /// The world's ocean clearance grid, built on first use and shared by every thread (see
    /// `ocean_clearance_of`).
    pub ocean_clearance: std::sync::OnceLock<std::sync::Arc<crate::gen::routes::land_clearance_at::OceanClearance>>,
    pub deep_ocean: Vec<u8>,
    pub deep_dry: Vec<u8>,
    pub is_coastal_land: Vec<u8>,
    pub peak_class: Vec<u8>,
    pub cell_visual_elev: Vec<f32>,
    pub half_edge_dist_meters: Vec<f32>,
    pub max_half_edge_dist_meters: f32,
    pub half_edge_eff_elev: Vec<f32>,
    /// Unit-sphere Cartesian coordinates of each cell centre for fast trig-free chord lower bounds.
    pub unit_xyz: Vec<[f64; 3]>,
    /// Per mesh half-edge `cur -> nb`: whether a sea search may step along it, i.e.
    /// `isOceanCell(nb) && findSafeOceanCrossing(cur, nb) !== null` (both pure for the cache's
    /// world): 0 not yet known, 1 yes, -1 no.
    pub sea_step: Vec<std::sync::atomic::AtomicI8>,
    /// Lock-free shared per-half-edge pure cost memos (`HE_ROAD_EFFECTIVE_KM`, `HE_BUILD_COST`, `HE_TRAIL_BASE`).
    pub half_edge_memo: [std::sync::OnceLock<(u64, Vec<std::sync::atomic::AtomicU64>)>; crate::memo::HE_SLOTS],
}

impl RouteSpatialCache {
    /// Straight-line chord length on a sphere of radius `radius_m` (always <= geodesic arc length).
    #[inline]
    pub fn chord_meters(&self, a: usize, b: usize, radius_m: f64) -> f64 {
        let p = self.unit_xyz[a];
        let q = self.unit_xyz[b];
        let dx = p[0] - q[0];
        let dy = p[1] - q[1];
        let dz = p[2] - q[2];
        (dx * dx + dy * dy + dz * dz).sqrt() * radius_m
    }

    /// Lock-free shared memo of a pure per-half-edge `f64` across all Rayon threads.
    #[inline]
    pub fn memo_half_edge(&self, slot: usize, key: u64, i: usize, n: usize, f: impl FnOnce() -> f64) -> f64 {
        use std::sync::atomic::{AtomicU64, Ordering};
        const UNSET: u64 = u64::MAX;
        let (stored_key, vals) = self.half_edge_memo[slot]
            .get_or_init(|| (key, (0..n).map(|_| AtomicU64::new(UNSET)).collect()));
        if *stored_key != key || i >= vals.len() {
            return f();
        }
        let bits = vals[i].load(Ordering::Relaxed);
        if bits != UNSET {
            return f64::from_bits(bits);
        }
        let v = f();
        let out_bits = v.to_bits();
        if out_bits != UNSET {
            vals[i].store(out_bits, Ordering::Relaxed);
        }
        v
    }
}
