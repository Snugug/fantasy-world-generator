//! Port of packages/generator/src/land-network/edge-surfaces.ts.

use crate::core::{Biome, LandRouteSurface, WorldState};
use crate::gen::road_graph::{get_route_spatial_cache, PlanarRoadGraphState, RoadEdgeKey, RouteSpatialCache};
use fmg_js::JsMap;
use std::ops::Deref;
use std::rc::Rc;

/// `'trail' | 'unpaved-road' | 'paved-road'`.
pub type RoadSurface = LandRouteSurface;

/// Absolute grade limit per buildable tier (`MAX_GRADE[tier]`).
pub fn max_grade(tier: RoadSurface) -> f64 {
    match tier {
        RoadSurface::PavedRoad => 0.03,
        _ => 0.05,
    }
}

/// Switchback grade per tier (`SWITCHBACK_GRADE[tier]`).
pub fn switchback_grade(tier: RoadSurface) -> f64 {
    match tier {
        RoadSurface::PavedRoad => 0.005,
        _ => 0.012,
    }
}

pub const RISE_AND_FALL_KM_PER_METER: f64 = 0.08;

/// Yearly build + upkeep cost per km (`BUILD_COST_PER_KM[tier]`).
pub fn build_cost_per_km(tier: RoadSurface) -> f64 {
    match tier {
        RoadSurface::PavedRoad => 1300.0,
        _ => 550.0,
    }
}

pub const GRADE_MIN_RUN_METERS: f64 = 120.0;
pub const GRADE_MAX_RUN_METERS: f64 = 38_000.0;
pub const TRAIL_GRADE_FACTOR: f64 = 180.0;
pub const TRAIL_ALTITUDE_FREE_METERS: f64 = 300.0;
pub const TRAIL_ALTITUDE_SCALE_METERS: f64 = 1500.0;
/// `TRAIL_BIOME_FACTOR` = `{ ice: 60, alpine: 3, wetland: 1.6 }`.
pub const TRAIL_BIOME_FACTOR_ICE: f64 = 60.0;
pub const TRAIL_BIOME_FACTOR_ALPINE: f64 = 3.0;
pub const TRAIL_BIOME_FACTOR_WETLAND: f64 = 1.6;
pub const TRAIL_SUMMIT_FACTOR: f64 = 20.0;
pub const TRAIL_SUB_SUMMIT_FACTOR: f64 = 6.0;
pub const TRAIL_FORD_FACTOR: f64 = 1.8;
pub const TRAIL_REUSE_FACTOR: f64 = 0.5;
pub const BUILD_WETLAND_FACTOR: f64 = 1.3;
pub const BUILD_FOREST_FACTOR: f64 = 1.1;
pub const RIVER_CROSSING_BASE_COST: f64 = 20.0;
pub const RIVER_CROSSING_REFERENCE_PER_KM: f64 = 400.0;
pub const RIVER_CROSSING_MAX_FLUX_RATIO: f64 = 5.0;
pub const DELAUNAY_DETOUR_RATIO: f64 = 2.0;

fn biome_index(b: Biome) -> u8 {
    Biome::ALL.iter().position(|&x| x == b).unwrap() as u8
}

#[inline]
fn ice_biome() -> u8 {
    biome_index(Biome::Ice)
}

#[inline]
fn alpine_biome() -> u8 {
    biome_index(Biome::Alpine)
}

#[inline]
fn wetland_biome() -> u8 {
    biome_index(Biome::Wetland)
}

/// `FOREST_BIOMES.has(biomeId)`: biomes whose name contains `forest`.
fn is_forest_biome(biome_id: u8) -> bool {
    Biome::ALL.get(biome_id as usize).is_some_and(|b| b.as_str().contains("forest"))
}

/// Climb plus descent (metres) over a half-edge's effective crossing height.
pub fn half_edge_rise_fall_meters(state: &WorldState, u: usize, v: usize, half_edge_index: usize) -> f64 {
    rise_fall_on(&get_route_spatial_cache(state), u, v, half_edge_index)
}

fn rise_fall_on(spatial: &RouteSpatialCache, u: usize, v: usize, half_edge_index: usize) -> f64 {
    let eff = spatial.half_edge_eff_elev[half_edge_index] as f64;
    let elev_u = fmg_js::max(0.0, spatial.cell_visual_elev[u] as f64);
    let elev_v = fmg_js::max(0.0, spatial.cell_visual_elev[v] as f64);
    fmg_js::max(0.0, eff - elev_u) + fmg_js::max(0.0, eff - elev_v)
}

/// Mesh-scale ruggedness of a half-edge.
pub fn half_edge_grade(state: &WorldState, u: usize, v: usize, half_edge_index: usize) -> f64 {
    grade_on(&get_route_spatial_cache(state), u, v, half_edge_index)
}

fn grade_on(spatial: &RouteSpatialCache, u: usize, v: usize, half_edge_index: usize) -> f64 {
    let run = fmg_js::min(GRADE_MAX_RUN_METERS, fmg_js::max(GRADE_MIN_RUN_METERS, spatial.half_edge_dist_meters[half_edge_index] as f64));
    rise_fall_on(spatial, u, v, half_edge_index) / run
}

/// Switchback lengthening of a road at `tier` on `grade`.
pub fn switchback_factor(grade: f64, tier: RoadSurface) -> f64 {
    let r = grade / switchback_grade(tier);
    (1.0 + r * r).sqrt()
}

/// Effective length (km) of a road at `tier` along a half-edge.
pub fn road_effective_km(state: &WorldState, u: usize, v: usize, half_edge_index: usize, tier: RoadSurface) -> f64 {
    if !is_step(state, u, v, half_edge_index) {
        return road_effective_km_uncached(state, u, v, half_edge_index, tier);
    }
    // Pure in (world, half-edge, tier): memoised while a `MemoScope` is open.
    let n = state.mesh.cell_neighbor_ids.len();
    crate::memo::memo_half_edge(crate::memo::HE_ROAD_EFFECTIVE_KM + surface_slot(tier), 0, half_edge_index, n, || {
        road_effective_km_uncached(state, u, v, half_edge_index, tier)
    })
}

/// True when half-edge `i` is the step from `u` to `v`.
#[inline]
fn is_step(state: &WorldState, u: usize, v: usize, i: usize) -> bool {
    let mesh = &state.mesh;
    u + 1 < mesh.cell_neighbor_offsets.len()
        && i >= mesh.cell_neighbor_offsets[u] as usize
        && i < mesh.cell_neighbor_offsets[u + 1] as usize
        && mesh.cell_neighbor_ids[i] as usize == v
}

#[inline]
fn surface_slot(s: RoadSurface) -> usize {
    match s {
        RoadSurface::Trail => 0,
        RoadSurface::UnpavedRoad => 1,
        RoadSurface::PavedRoad => 2,
    }
}

fn road_effective_km_uncached(state: &WorldState, u: usize, v: usize, half_edge_index: usize, tier: RoadSurface) -> f64 {
    let spatial = get_route_spatial_cache(state);
    let km = spatial.half_edge_dist_meters[half_edge_index] as f64 / 1000.0;
    let grade = grade_on(&spatial, u, v, half_edge_index);
    km * switchback_factor(grade, tier) + RISE_AND_FALL_KM_PER_METER * rise_fall_on(&spatial, u, v, half_edge_index)
}

/// True for a cell a new trail may enter only as a last resort: ice, or a summit (peakClass 4).
pub fn is_trail_forbidden_cell(state: &WorldState, c: usize) -> bool {
    state.cells.biome_id[c] == ice_biome() || get_route_spatial_cache(state).peak_class[c] == 4
}

/// `trailCostPerMeter`'s `context`.
#[derive(Clone, Copy, Default)]
pub struct TrailCostContext<'g> {
    pub road_graph: Option<&'g PlanarRoadGraphState>,
    pub goal_cell: Option<usize>,
    pub forbid_ice_and_summits: bool,
}

/// Per-metre travel cost for a trail stepping from `u` into `v`.
pub fn trail_cost_per_meter(
    state: &WorldState,
    u: usize,
    v: usize,
    half_edge_index: usize,
    river_threshold: f64,
    context: &TrailCostContext,
) -> f64 {
    let cells = &state.cells;
    let spatial = get_route_spatial_cache(state);
    if context.forbid_ice_and_summits && Some(v) != context.goal_cell && is_trail_forbidden_cell(state, v) {
        return f64::INFINITY;
    }
    // `(1 + G * grade) * (1 + altitude) * biome`: the leading products of the TS expression (same
    // order), pure in (world, half-edge), memoised while a `MemoScope` is open.
    let step = is_step(state, u, v, half_edge_index);
    let base = if step {
        let n = state.mesh.cell_neighbor_ids.len();
        crate::memo::memo_half_edge(crate::memo::HE_TRAIL_BASE, 0, half_edge_index, n, || trail_base_cost(state, &spatial, u, v, half_edge_index))
    } else {
        trail_base_cost(state, &spatial, u, v, half_edge_index)
    };
    let peak = if Some(v) == context.goal_cell { 0 } else { spatial.peak_class[v] };
    let summit = if peak == 4 {
        TRAIL_SUMMIT_FACTOR
    } else if peak == 3 {
        TRAIL_SUB_SUMMIT_FACTOR
    } else {
        1.0
    };
    let ford = if cells.runoff_flux[v] as f64 > river_threshold { TRAIL_FORD_FACTOR } else { 1.0 };
    let reuse = if context.road_graph.is_some_and(|g| {
        if step {
            g.edge_by_half_edge[half_edge_index]
        } else {
            g.edges.contains(&crate::gen::road_graph::road_edge_key(u, v))
        }
    }) {
        TRAIL_REUSE_FACTOR
    } else {
        1.0
    };
    base * summit * ford * reuse
}

fn trail_base_cost(state: &WorldState, spatial: &RouteSpatialCache, u: usize, v: usize, half_edge_index: usize) -> f64 {
    let grade = grade_on(spatial, u, v, half_edge_index);
    let eff_elev = spatial.half_edge_eff_elev[half_edge_index] as f64;
    let biome_id = state.cells.biome_id[v];
    let biome = if biome_id == ice_biome() {
        TRAIL_BIOME_FACTOR_ICE
    } else if biome_id == alpine_biome() {
        TRAIL_BIOME_FACTOR_ALPINE
    } else if biome_id == wetland_biome() {
        TRAIL_BIOME_FACTOR_WETLAND
    } else {
        1.0
    };
    (1.0 + TRAIL_GRADE_FACTOR * grade) * (1.0 + fmg_js::max(0.0, eff_elev - TRAIL_ALTITUDE_FREE_METERS) / TRAIL_ALTITUDE_SCALE_METERS) * biome
}

/// Yearly cost to build this edge at `tier`.
pub fn build_cost(state: &WorldState, u: usize, v: usize, half_edge_index: usize, tier: RoadSurface, river_threshold: f64) -> f64 {
    if !is_step(state, u, v, half_edge_index) {
        return build_cost_uncached(state, u, v, half_edge_index, tier, river_threshold);
    }
    // Pure in (world, half-edge, tier, river threshold): memoised while a `MemoScope` is open.
    let n = state.mesh.cell_neighbor_ids.len();
    crate::memo::memo_half_edge(crate::memo::HE_BUILD_COST + surface_slot(tier), river_threshold.to_bits(), half_edge_index, n, || {
        build_cost_uncached(state, u, v, half_edge_index, tier, river_threshold)
    })
}

fn build_cost_uncached(state: &WorldState, u: usize, v: usize, half_edge_index: usize, tier: RoadSurface, river_threshold: f64) -> f64 {
    let cells = &state.cells;
    if cells.biome_id[u] == ice_biome() || cells.biome_id[v] == ice_biome() {
        return f64::INFINITY;
    }
    let grade = half_edge_grade(state, u, v, half_edge_index);
    if grade > max_grade(tier) {
        return f64::INFINITY;
    }
    let biome_id = cells.biome_id[v];
    let terrain = if biome_id == wetland_biome() {
        BUILD_WETLAND_FACTOR
    } else if is_forest_biome(biome_id) {
        BUILD_FOREST_FACTOR
    } else {
        1.0
    };
    let flux = cells.runoff_flux[v] as f64;
    let crossing = if flux > river_threshold {
        ((RIVER_CROSSING_BASE_COST * build_cost_per_km(tier)) / RIVER_CROSSING_REFERENCE_PER_KM)
            * fmg_js::min(RIVER_CROSSING_MAX_FLUX_RATIO, flux / river_threshold)
    } else {
        0.0
    };
    road_effective_km(state, u, v, half_edge_index, tier) * build_cost_per_km(tier) * switchback_factor(grade, tier) * terrain + crossing
}

#[derive(Clone, Debug, PartialEq)]
pub struct LandLink {
    pub id: usize,
    pub from_settlement_id: u32,
    pub to_settlement_id: u32,
    pub cells: Vec<usize>,
}

fn surface_code(s: RoadSurface) -> u8 {
    match s {
        RoadSurface::Trail => 1,
        RoadSurface::UnpavedRoad => 2,
        RoadSurface::PavedRoad => 3,
    }
}

fn surface_of_code(c: u8) -> Option<RoadSurface> {
    match c {
        1 => Some(RoadSurface::Trail),
        2 => Some(RoadSurface::UnpavedRoad),
        3 => Some(RoadSurface::PavedRoad),
        _ => None,
    }
}

/// A network's road surfaces by edge key (a JS `Map` subclass), also kept by mesh half-edge.
/// Reads go through `Deref` to the map (insertion order = the TS Map's); writes through
/// `set` / `delete` / `clear`, which keep the half-edge mirror.
#[derive(Clone, Debug)]
pub struct EdgeSurfaces {
    map: JsMap<RoadEdgeKey, RoadSurface>,
    by_half_edge: Vec<u8>,
    offsets: Rc<[u32]>,
    ids: Rc<[u32]>,
    cell_count: usize,
}

impl Deref for EdgeSurfaces {
    type Target = JsMap<RoadEdgeKey, RoadSurface>;
    fn deref(&self) -> &Self::Target {
        &self.map
    }
}

impl EdgeSurfaces {
    pub fn new(mesh: &crate::core::MeshGraph) -> Self {
        EdgeSurfaces {
            map: JsMap::default(),
            by_half_edge: vec![0; mesh.cell_neighbor_ids.len()],
            offsets: Rc::from(&mesh.cell_neighbor_offsets[..]),
            ids: Rc::from(&mesh.cell_neighbor_ids[..]),
            cell_count: mesh.cell_count as usize,
        }
    }

    fn mirror(&mut self, key: RoadEdgeKey, code: u8) {
        let (u, v) = key;
        if !(u < self.cell_count && v < self.cell_count) {
            return;
        }
        for i in self.offsets[u] as usize..self.offsets[u + 1] as usize {
            if self.ids[i] as usize == v {
                self.by_half_edge[i] = code;
            }
        }
        for i in self.offsets[v] as usize..self.offsets[v + 1] as usize {
            if self.ids[i] as usize == u {
                self.by_half_edge[i] = code;
            }
        }
    }

    pub fn set(&mut self, key: RoadEdgeKey, surface: RoadSurface) {
        self.map.insert(key, surface);
        self.mirror(key, surface_code(surface));
    }

    pub fn delete(&mut self, key: RoadEdgeKey) -> bool {
        self.mirror(key, 0);
        self.map.shift_remove(&key).is_some()
    }

    pub fn clear(&mut self) {
        self.by_half_edge.fill(0);
        self.map.clear();
    }

    pub fn has(&self, key: &RoadEdgeKey) -> bool {
        self.map.contains_key(key)
    }

    /// `get(key)` by value. When the key's cells are mesh neighbours the half-edge mirror (kept
    /// equal to the map by `set` / `delete` / `clear`) answers without hashing.
    #[inline]
    pub fn surface_of_key(&self, key: &RoadEdgeKey) -> Option<RoadSurface> {
        let (u, v) = *key;
        // Keys are `roadEdgeKey`s (low, high); only those are answered from the mirror.
        if u < v && v < self.cell_count {
            for i in self.offsets[u] as usize..self.offsets[u + 1] as usize {
                if self.ids[i] as usize == v {
                    return surface_of_code(self.by_half_edge[i]);
                }
            }
        }
        self.map.get(key).copied()
    }

    /// The surface of the edge that half-edge `i` (from `u` to its neighbour `v`) lies on.
    pub fn of_step(&self, u: usize, v: usize, i: usize) -> Option<RoadSurface> {
        if self.ids.get(i).map(|&x| x as usize) != Some(v) || i < self.offsets[u] as usize || i >= self.offsets[u + 1] as usize {
            return self.map.get(&crate::gen::road_graph::road_edge_key(u, v)).copied();
        }
        surface_of_code(self.by_half_edge[i])
    }
}
