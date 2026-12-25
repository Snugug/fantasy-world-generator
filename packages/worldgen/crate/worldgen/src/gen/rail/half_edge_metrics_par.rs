//! Parallel reading of `HalfEdgeGround` (`best_step_profile` + hydro/static multipliers) across
//! Rayon threads: once per world near the stations of active paved landmasses, then around each
//! step a search asks for that no plan has read, so `LegSearch` does not profile terrain one step
//! at a time on its own thread.

use super::dry_land::is_dry_land_cell;
use super::half_edge_metrics::{best_step_profile, HalfEdgeGround, ICE_BIOME_IDX, STEP_CROSSINGS};
use super::rail_water::lerp;
use super::rules::RAILWAY_ENGINEERING_RULES;
use super::step_ground::{elevation_penalty_of, step_static_multiplier, HalfEdgeMetrics, RAIL_HEIGHT_CUTOFF_METERS};
use crate::core::geo::haversine_meters;
use crate::core::WorldState;
use crate::gen::rail_ground::GroundProfile;
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use crate::gen::terrain_ground::TerrainGround;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;
use rayon::prelude::*;
use rustc_hash::FxHashSet;

struct PrewarmedEdge {
    he_uv: u32,
    he_vu: u32,
    /// The step's cells, the lower first.
    u: u32,
    v: u32,
    stage: u8,
    valid_dry: u8,
    steep: u8,
    dist_meters: f32,
    raw_slope: f32,
    climb_meters: f32,
    highest_meters: f32,
    tunnel_meters: f32,
    mult_uv: f32,
    mult_vu: f32,
    /// The step's ground profile, where it was read.
    profile: Option<GroundProfile>,
}

fn empty_prewarmed((he_uv, he_vu, u, v): (u32, u32, u32, u32), stage: u8) -> PrewarmedEdge {
    PrewarmedEdge {
        he_uv,
        he_vu,
        u,
        v,
        stage,
        valid_dry: 0,
        steep: 0,
        dist_meters: 0.0,
        raw_slope: 0.0,
        climb_meters: 0.0,
        highest_meters: 0.0,
        tunnel_meters: 0.0,
        mult_uv: 0.0,
        mult_vu: 0.0,
        profile: None,
    }
}

fn can_build_dry_edge(state: &WorldState, lake_idx: &LakePolygonIndex, ui: usize, vi: usize) -> bool {
    let mesh = &state.mesh;
    let Some(edge) = get_shared_voronoi_edge(mesh, ui, vi) else {
        return false;
    };
    let p_u = [mesh.cell_lon[ui] as f64, mesh.cell_lat[ui] as f64];
    let p_v = [mesh.cell_lon[vi] as f64, mesh.cell_lat[vi] as f64];
    if !lake_idx.segment_crosses_any_lake(p_u, p_v) {
        return true;
    }
    STEP_CROSSINGS.iter().any(|&t| {
        let g = lerp(edge.v0, edge.v1, t);
        !lake_idx.segment_crosses_any_lake(p_u, g) && !lake_idx.segment_crosses_any_lake(g, p_v)
    })
}

#[allow(clippy::too_many_arguments)]
fn eval_undirected_edge(
    state: &WorldState,
    tg: &TerrainGround,
    lake_idx: &LakePolygonIndex,
    river_idx: &RiverCrossingIndex,
    river_threshold: f64,
    pair: (u32, u32, u32, u32),
) -> PrewarmedEdge {
    let (he_uv, _, u, v) = pair;
    let (ui, vi) = (u as usize, v as usize);
    if !can_build_dry_edge(state, lake_idx, ui, vi) {
        return empty_prewarmed(pair, 1);
    }
    let p = best_step_profile(tg, state, u, v);
    let mut out = empty_prewarmed(pair, 2);
    out.raw_slope = p.sustained_grade as f32;
    out.climb_meters = p.climb_meters as f32;
    out.highest_meters = p.highest_meters as f32;
    out.tunnel_meters = p.tunnel_meters as f32;
    out.profile = Some(p.clone());
    if p.highest_meters > RAIL_HEIGHT_CUTOFF_METERS {
        return out;
    }
    let mesh = &state.mesh;
    let p_u = [mesh.cell_lon[ui] as f64, mesh.cell_lat[ui] as f64];
    let p_v = [mesh.cell_lon[vi] as f64, mesh.cell_lat[vi] as f64];
    out.stage = 3;
    out.valid_dry = if p.highest_meters <= RAILWAY_ENGINEERING_RULES.max_base_tunnel_elev_meters { 1 } else { 2 };
    let dist = haversine_meters(p_u[0], p_u[1], p_v[0], p_v[1], state.meta.planet_radius_meters);
    out.dist_meters = f64::max(dist, p.length_meters) as f32;
    out.steep = u8::from(p.sustained_grade > RAILWAY_ENGINEERING_RULES.ruling_gradient);
    let hydro = river_idx.edge_hydro_cost_cached(state, ui, vi, he_uv as usize);
    let mut hydro_mult = if hydro.near_waterfall { 3.0 } else { 1.0 };
    if hydro.channel_count > 0 {
        hydro_mult *= 1.0 + (hydro.channel_count as f64) * 0.22 + (hydro.max_width_m / 240.0).min(1.2);
    }
    let elev_pen = elevation_penalty_of(p.highest_meters);
    let in_river = |idx: usize, pt: [f64; 2]| -> bool {
        let flux = state.cells.runoff_flux[idx] as f64;
        hydro.channel_count > 0
            || (flux > 3.0
                && flux <= river_threshold
                && river_idx.seg_bbox_hits_hydro(pt, pt, 45.0, 10.0)
                && river_idx.query_river_water(pt[0], pt[1], 45.0, 10.0).is_some())
    };
    out.mult_uv = (step_static_multiplier(state, u, v, river_threshold, elev_pen, in_river(vi, p_v)) * hydro_mult) as f32;
    out.mult_vu = (step_static_multiplier(state, v, u, river_threshold, elev_pen, in_river(ui, p_u)) * hydro_mult) as f32;
    out
}

/// Writes one evaluated half-edge slot into `kept`.
#[inline]
fn write_slot(kept: &mut HalfEdgeGround, h: usize, e: &PrewarmedEdge, mult: f32) {
    kept.stage[h] = e.stage;
    if e.stage >= 2 {
        kept.raw_slope[h] = e.raw_slope;
        kept.climb_meters[h] = e.climb_meters;
        kept.highest_meters[h] = e.highest_meters;
        kept.tunnel_meters[h] = e.tunnel_meters;
    }
    if e.stage == 3 {
        kept.valid_dry[h] = e.valid_dry;
        kept.dist_meters[h] = e.dist_meters;
        kept.steep[h] = e.steep;
        kept.static_multiplier[h] = mult;
    }
}

/// Marks dry cells on `active` landmasses within `max_hops` of any seed cell.
fn near_settlement_mask(
    state: &WorldState,
    land_comp: &[i32],
    active: &FxHashSet<i32>,
    seed_cells: &[u32],
    max_hops: u8,
) -> Vec<u8> {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let mut dist = vec![u8::MAX; n];
    let mut queue: Vec<u32> = Vec::with_capacity(seed_cells.len() * 8);
    for &c in seed_cells {
        let cu = c as usize;
        if cu < n && dist[cu] == u8::MAX && active.contains(&land_comp[cu]) {
            dist[cu] = 0;
            queue.push(c);
        }
    }
    let mut head = 0usize;
    while head < queue.len() {
        let u = queue[head] as usize;
        head += 1;
        let d = dist[u];
        if d >= max_hops {
            continue;
        }
        let lu = land_comp[u];
        for he in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
            let v = mesh.cell_neighbor_ids[he] as usize;
            if dist[v] == u8::MAX && land_comp[v] == lu {
                dist[v] = d + 1;
                queue.push(v as u32);
            }
        }
    }
    dist
}

/// Parallel pre-warm of `HalfEdgeGround` for dry-land edges near rail-eligible stations on active paved landmasses.
pub(crate) fn prewarm_half_edge_ground(
    metrics: &HalfEdgeMetrics<'_>,
    land_comp: &[i32],
    lands: &[i32],
    station_cells: &[u32],
) {
    if !metrics.has_kept || lands.is_empty() || station_cells.is_empty() {
        return;
    }
    let state = metrics.state;
    let mesh = &state.mesh;
    let _ = metrics.tg.get(state);
    let active: FxHashSet<i32> = lands.iter().copied().collect();
    let near = near_settlement_mask(state, land_comp, &active, station_cells, 2);
    let ice = *ICE_BIOME_IDX;
    let n = mesh.cell_count as usize;
    let mut pairs: Vec<(u32, u32, u32, u32)> = Vec::with_capacity(station_cells.len() * 24);
    {
        let kept = metrics.ground.borrow();
        for u in 0..n {
            if near[u] == u8::MAX || state.cells.biome_id[u] as i32 == ice {
                continue;
            }
            let lu = land_comp[u];
            for he_uv in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
                let v = mesh.cell_neighbor_ids[he_uv] as usize;
                if v <= u || near[v] == u8::MAX || land_comp[v] != lu || state.cells.biome_id[v] as i32 == ice || kept.stage[he_uv] != 0 {
                    continue;
                }
                let (v0, v1) = (mesh.cell_neighbor_offsets[v] as usize, mesh.cell_neighbor_offsets[v + 1] as usize);
                if let Some(off) = mesh.cell_neighbor_ids[v0..v1].iter().position(|&nb| nb as usize == u) {
                    pairs.push((he_uv as u32, (v0 + off) as u32, u as u32, v as u32));
                }
            }
        }
    }
    if pairs.len() < 64 {
        return;
    }
    let (tg, lake_idx, river_idx, river_threshold) = (metrics.tg, &metrics.lake_idx, &metrics.river_idx, metrics.river_threshold);
    let evaluated: Vec<PrewarmedEdge> = pairs
        .par_iter()
        .map(|&p| eval_undirected_edge(state, tg, lake_idx, river_idx, river_threshold, p))
        .collect();
    keep_evaluated(&mut metrics.ground.borrow_mut(), evaluated, mesh.cell_count as u64);
}

/// Writes the evaluated steps into `kept`, each way along each that is not read yet, with their
/// profiles (by `u * cells + v`, `u` the lower cell).
fn keep_evaluated(kept: &mut HalfEdgeGround, evaluated: Vec<PrewarmedEdge>, cells: u64) {
    for mut e in evaluated {
        for (he, mult) in [(e.he_uv as usize, e.mult_uv), (e.he_vu as usize, e.mult_vu)] {
            if kept.stage[he] == 0 {
                write_slot(kept, he, &e, mult);
            }
        }
        if let Some(p) = e.profile.take() {
            kept.profiles.insert(e.u as u64 * cells + e.v as u64, p);
        }
    }
}

/// How far (in cells) around a step first asked for the unread steps are read with it.
const WARM_HOPS: u32 = 4;

/// Fewest unread steps worth sharing out over the thread pool.
const WARM_SHARED_FROM: usize = 24;

/// The cells a warm-up has reached and the steps it reads, kept between warm-ups.
#[derive(Default)]
pub struct WarmScratch {
    /// The warm-up that last reached each cell.
    stamp: Vec<u32>,
    round: u32,
    reached: Vec<u32>,
    pairs: Vec<(u32, u32, u32, u32)>,
}

impl WarmScratch {
    /// Starts a warm-up over `cells` cells: nothing reached yet.
    fn start(&mut self, cells: usize) {
        if self.stamp.len() != cells || self.round == u32::MAX {
            self.stamp.clear();
            self.stamp.resize(cells, 0);
            self.round = 0;
        }
        self.round += 1;
        self.reached.clear();
        self.pairs.clear();
    }
}

impl HalfEdgeMetrics<'_> {
    /// Reads, into the kept ground, every unread step between two dry cells within [`WARM_HOPS`]
    /// cells of half-edge `h`'s origin, over the thread pool where there are enough of them. A
    /// search that needs one unread step soon needs those around it; each is read from the world
    /// alone, so reading them together changes nothing but when.
    pub(super) fn warm_around(&mut self, h: usize) {
        if !self.open_cell(self.state.mesh.cell_neighbor_ids[h]) {
            return;
        }
        let mut scratch = std::mem::take(&mut self.warm);
        self.reach_dry_cells(&mut scratch, self.origin[h]);
        self.unread_pairs(&mut scratch);
        let pairs = scratch.pairs.as_slice();
        let (state, tg, lake_idx, river_idx, river_threshold) = (self.state, self.tg, &*self.lake_idx, &*self.river_idx, self.river_threshold);
        // The ground is made ready before the threads share it.
        let _ = tg.get(state);
        let eval = |&p: &(u32, u32, u32, u32)| eval_undirected_edge(state, tg, lake_idx, river_idx, river_threshold, p);
        let evaluated: Vec<PrewarmedEdge> =
            if pairs.len() >= WARM_SHARED_FROM { pairs.par_iter().map(eval).collect() } else { pairs.iter().map(eval).collect() };
        keep_evaluated(&mut self.ground.borrow_mut(), evaluated, state.mesh.cell_count as u64);
        self.warm = scratch;
    }

    /// Whether cell `c` is dry land off the ice.
    fn open_cell(&self, c: u32) -> bool {
        is_dry_land_cell(self.state, c) && self.state.cells.biome_id[c as usize] as i32 != *ICE_BIOME_IDX
    }

    /// The dry cells off the ice within [`WARM_HOPS`] cells of `from` (by dry cells), into `scratch.reached`.
    fn reach_dry_cells(&self, scratch: &mut WarmScratch, from: u32) {
        let mesh = &self.state.mesh;
        let open = |c: u32| self.open_cell(c);
        scratch.start(mesh.cell_count as usize);
        if !open(from) {
            return;
        }
        scratch.stamp[from as usize] = scratch.round;
        scratch.reached.push(from);
        let mut ring_start = 0;
        for _hop in 0..WARM_HOPS {
            let ring_end = scratch.reached.len();
            for i in ring_start..ring_end {
                let u = scratch.reached[i] as usize;
                for he in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
                    let v = mesh.cell_neighbor_ids[he];
                    if scratch.stamp[v as usize] != scratch.round && open(v) {
                        scratch.stamp[v as usize] = scratch.round;
                        scratch.reached.push(v);
                    }
                }
            }
            ring_start = ring_end;
        }
    }

    /// The steps between two reached cells not read either way yet, each once (from its lower
    /// cell), into `scratch.pairs`.
    fn unread_pairs(&self, scratch: &mut WarmScratch) {
        let mesh = &self.state.mesh;
        let kept = self.ground.borrow();
        for &u in &scratch.reached {
            for he_uv in mesh.cell_neighbor_offsets[u as usize] as usize..mesh.cell_neighbor_offsets[u as usize + 1] as usize {
                let v = mesh.cell_neighbor_ids[he_uv];
                if v <= u || scratch.stamp[v as usize] != scratch.round {
                    continue;
                }
                let (v0, v1) = (mesh.cell_neighbor_offsets[v as usize] as usize, mesh.cell_neighbor_offsets[v as usize + 1] as usize);
                let Some(off) = mesh.cell_neighbor_ids[v0..v1].iter().position(|&nb| nb == u) else { continue };
                if kept.stage[he_uv] == 0 || kept.stage[v0 + off] == 0 {
                    scratch.pairs.push((he_uv as u32, (v0 + off) as u32, u, v));
                }
            }
        }
    }
}
