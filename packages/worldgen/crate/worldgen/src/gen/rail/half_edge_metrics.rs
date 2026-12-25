//! The per-half-edge figures the planner prices steps with, worked out as they are asked for.

use super::dry_land::is_dry_land_cell;
use super::plan_memo::{EARTHWORKS_METERS, GROUND_PROFILE_OPTS};
use super::rules::RAILWAY_ENGINEERING_RULES;
use super::rail_water::lerp;
use super::step_ground::{elevation_penalty_of, step_static_multiplier, HalfEdgeMetrics, HalfEdgeProfiles, RAIL_HEIGHT_CUTOFF_METERS};
use crate::core::{Biome, WorldState, BIOMES};
use crate::core::geo::haversine_meters;
use crate::gen::rail_economics::stage1_grade_penalty;
use crate::gen::rail_ground::{ground_profile_of_piece, GroundProfile};
use crate::gen::road_graph::lake_dry_index::get_lake_polygon_index;
use crate::gen::road_graph::river_crossing_index::get_river_crossing_index;
use crate::gen::terrain_ground::{ground_elevation_at, TerrainGround};
use crate::gen::voronoi_geom::get_shared_voronoi_edge;

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::LazyLock;

/// Points along the shared edge a step may cross at, as shares of the edge.
pub(super) const STEP_CROSSINGS: [f64; 3] = [0.22, 0.5, 0.78];

fn step_rank(p: &GroundProfile) -> f64 {
    let r = &RAILWAY_ENGINEERING_RULES;
    let steep = p.sustained_grade > r.ruling_gradient;
    let open = p.length_meters
        * elevation_penalty_of(p.highest_meters)
        * stage1_grade_penalty(f64::min(p.sustained_grade, r.ruling_gradient), r.steep_grade_onset)
        + p.climb_meters * r.climb_cost_meters_per_meter;
    if steep {
        1e15 + p.tunnel_meters * 1e6 + open
    } else {
        open
    }
}

/// The ground profile of the best way from cell `u` to `v`: straight, or (where that is steep or
/// climbs much more than the rise) through the best of a few points on their shared edge.
pub(super) fn best_step_profile(tg: &TerrainGround, state: &WorldState, u: u32, v: u32) -> GroundProfile {
    let mesh = &state.mesh;
    let pu = [mesh.cell_lon[u as usize] as f64, mesh.cell_lat[u as usize] as f64];
    let pv = [mesh.cell_lon[v as usize] as f64, mesh.cell_lat[v as usize] as f64];
    let piece = |a: [f64; 2], b: [f64; 2]| ground_profile_of_piece(tg, state, a[0], a[1], b[0], b[1], &GROUND_PROFILE_OPTS);
    let mut p = piece(pu, pv);
    // The ground at v, then at u.
    let gv = ground_elevation_at(tg, state, pv[0], pv[1]);
    let gu = ground_elevation_at(tg, state, pu[0], pu[1]);
    let rise = (gv - gu).abs();
    if !(p.sustained_grade > RAILWAY_ENGINEERING_RULES.steep_grade_onset || p.climb_meters > 1.5 * rise + 2.0 * EARTHWORKS_METERS) {
        return p;
    }
    let Some(edge) = get_shared_voronoi_edge(mesh, u as usize, v as usize) else { return p };
    let mut best = step_rank(&p);
    for t in STEP_CROSSINGS {
        let g = lerp(edge.v0, edge.v1, t);
        let (a, b) = (piece(pu, g), piece(g, pv));
        // A tunnel at the crossing is one tunnel through both halves.
        let both = GroundProfile {
            length_meters: a.length_meters + b.length_meters,
            climb_meters: a.climb_meters + b.climb_meters,
            sustained_grade: f64::max(a.sustained_grade, b.sustained_grade),
            highest_meters: f64::max(a.highest_meters, b.highest_meters),
            tunnel_meters: a.tunnel_meters + b.tunnel_meters,
            samples: None,
        };
        let r = step_rank(&both);
        if r < best {
            best = r;
            p = both;
        }
    }
    p
}

/// What `HalfEdgeMetrics::ensure` reads of each step on the ground, kept from one plan to the next
/// (memo.ground), with the world's step profiles (a pure cache).
#[derive(Clone, Debug, Default)]
pub struct HalfEdgeGround {
    /// 0 not yet read; 1 no step can be built (water, no shared edge, ice); 2 read, but too high; 3 read in full.
    pub stage: Vec<u8>,
    pub valid_dry: Vec<u8>,
    pub dist_meters: Vec<f32>,
    pub static_multiplier: Vec<f32>,
    pub raw_slope: Vec<f32>,
    pub steep: Vec<u8>,
    pub climb_meters: Vec<f32>,
    pub highest_meters: Vec<f32>,
    pub tunnel_meters: Vec<f32>,
    pub profiles: HalfEdgeProfiles,
    pub origin: Rc<Vec<u32>>,
}

/// An empty ground record for `total` half-edges.
pub fn create_half_edge_ground(total: usize) -> HalfEdgeGround {
    HalfEdgeGround {
        stage: vec![0; total],
        valid_dry: vec![0; total],
        dist_meters: vec![0.0; total],
        static_multiplier: vec![0.0; total],
        raw_slope: vec![0.0; total],
        steep: vec![0; total],
        climb_meters: vec![0.0; total],
        highest_meters: vec![0.0; total],
        tunnel_meters: vec![0.0; total],
        profiles: HalfEdgeProfiles::default(),
        origin: Rc::new(Vec::new()),
    }
}

pub(super) static ICE_BIOME_IDX: LazyLock<i32> = LazyLock::new(|| BIOMES.iter().position(|b| *b == Biome::Ice).map_or(-1, |i| i as i32));

/// The metrics of every half-edge, to be filled as asked for. `tg` is the world's ground; `barred`
/// the half-edges barred; `kept` is memo.ground (shared with the memo), when given.
pub fn precompute_half_edge_metrics<'a>(
    tg: &'a TerrainGround,
    state: &'a WorldState,
    river_threshold: f64,
    barred: impl IntoIterator<Item = u32>,
    kept: Option<Rc<RefCell<HalfEdgeGround>>>,
) -> HalfEdgeMetrics<'a> {
    let mesh = &state.mesh;
    let total = mesh.cell_neighbor_ids.len();
    let has_kept = kept.is_some();
    let ground = kept.unwrap_or_else(|| Rc::new(RefCell::new(HalfEdgeGround::default())));
    let origin = {
        let mut g = ground.borrow_mut();
        if g.origin.len() != total {
            let mut orig = vec![0u32; total];
            for u in 0..mesh.cell_count as usize {
                for he in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
                    orig[he] = u as u32;
                }
            }
            g.origin = Rc::new(orig);
        }
        g.origin.clone()
    };
    let mut barred_flag = vec![0u8; total];
    for he in barred {
        if let Some(f) = barred_flag.get_mut(he as usize) {
            *f = 1;
        }
    }
    HalfEdgeMetrics {
        state,
        tg,
        river_threshold,
        barred: barred_flag,
        ground,
        has_kept,
        filled: vec![0; total],
        origin,
        valid_dry: vec![0; total],
        dist_meters: vec![0.0; total],
        static_multiplier: vec![0.0; total],
        raw_slope: vec![0.0; total],
        steep: vec![0; total],
        climb_meters: vec![0.0; total],
        highest_meters: vec![0.0; total],
        tunnel_meters: vec![0.0; total],
        river_idx: get_river_crossing_index(state),
        lake_idx: get_lake_polygon_index(state),
        on_fill: None,
        warm: Default::default(),
    }
}

impl HalfEdgeMetrics<'_> {
    /// The ground profile of the best way across cells `cu` and `cv`'s shared edge: the same either
    /// way along the step, so kept once per pair of cells for the world.
    pub fn half_edge_profile(&self, _he: u32, cu: u32, cv: u32) -> GroundProfile {
        let (u, v) = (cu.min(cv), cu.max(cv));
        let key = u as u64 * self.state.mesh.cell_count as u64 + v as u64;
        if let Some(p) = self.ground.borrow().profiles.get(&key) {
            return p.clone();
        }
        let p = best_step_profile(self.tg, self.state, u, v);
        self.ground.borrow_mut().profiles.insert(key, p.clone());
        p
    }

    #[inline]
    fn call_on_fill(&mut self, he: usize) {
        if let Some(f) = self.on_fill.as_mut() {
            f.fill(self.state, he as u32, self.origin[he], self.steep[he], self.tunnel_meters[he]);
        }
    }

    /// Fills the half-edge's metrics if not yet done and returns its `valid_dry` code (0 = not buildable).
    #[inline]
    pub fn ensure(&mut self, he: u32) -> u8 {
        let h = he as usize;
        if self.filled[h] == 1 {
            return self.valid_dry[h];
        }
        self.ensure_fill(h)
    }

    fn ensure_fill(&mut self, h: usize) -> u8 {
        self.filled[h] = 1;
        if let Some(code) = self.from_kept(h) {
            return code;
        }
        // A step no plan has read: those around it are read with it (and kept), where the ground is kept.
        if self.has_kept {
            self.warm_around(h);
            if let Some(code) = self.from_kept(h) {
                return code;
            }
        }
        let (u, v) = (self.origin[h], self.state.mesh.cell_neighbor_ids[h]);
        if !self.can_build(h, u, v) {
            return 0;
        }
        let p = self.half_edge_profile(h as u32, u, v);
        self.raw_slope[h] = p.sustained_grade as f32;
        self.climb_meters[h] = p.climb_meters as f32;
        self.highest_meters[h] = p.highest_meters as f32;
        self.tunnel_meters[h] = p.tunnel_meters as f32;
        if self.has_kept {
            let mut kept = self.ground.borrow_mut();
            kept.raw_slope[h] = self.raw_slope[h];
            kept.climb_meters[h] = self.climb_meters[h];
            kept.highest_meters[h] = self.highest_meters[h];
            kept.tunnel_meters[h] = self.tunnel_meters[h];
        }
        if p.highest_meters > RAIL_HEIGHT_CUTOFF_METERS {
            self.mark_stage(h, 2);
            return 0;
        }
        self.fill_costs(h, u, v, &p);
        if self.has_kept {
            let mut kept = self.ground.borrow_mut();
            kept.valid_dry[h] = self.valid_dry[h];
            kept.dist_meters[h] = self.dist_meters[h];
            kept.steep[h] = self.steep[h];
            kept.static_multiplier[h] = self.static_multiplier[h];
            kept.stage[h] = 3;
        }
        self.call_on_fill(h);
        self.valid_dry[h]
    }

    /// What an earlier plan read of this step on the ground, where one did (the same but for the
    /// barred steps): its `valid_dry` code, else None.
    fn from_kept(&mut self, h: usize) -> Option<u8> {
        if !self.has_kept {
            return None;
        }
        let kept = self.ground.borrow();
        let known = kept.stage[h];
        if known == 0 {
            return None;
        }
        if known == 1 || self.barred[h] == 1 {
            return Some(0);
        }
        self.raw_slope[h] = kept.raw_slope[h];
        self.climb_meters[h] = kept.climb_meters[h];
        self.highest_meters[h] = kept.highest_meters[h];
        self.tunnel_meters[h] = kept.tunnel_meters[h];
        if known == 2 {
            return Some(0);
        }
        self.valid_dry[h] = kept.valid_dry[h];
        self.dist_meters[h] = kept.dist_meters[h];
        self.steep[h] = kept.steep[h];
        self.static_multiplier[h] = kept.static_multiplier[h];
        drop(kept);
        self.call_on_fill(h);
        Some(self.valid_dry[h])
    }

    /// Records how far the step was read (1 never buildable, 2 too high, 3 in full) for later plans.
    fn mark_stage(&self, h: usize, stage: u8) {
        if self.has_kept {
            self.ground.borrow_mut().stage[h] = stage;
        }
    }

    /// Whether a step from `u` to `v` can be built at all: both dry land with a shared edge, with a
    /// way across it clear of any lake, not barred (the drawn line could not keep it within the
    /// ruling grade), and off the ice.
    fn can_build(&self, h: usize, u: u32, v: u32) -> bool {
        let (state, mesh) = (self.state, &self.state.mesh);
        let Some(edge) = get_shared_voronoi_edge(mesh, u as usize, v as usize).filter(|_| is_dry_land_cell(state, u) && is_dry_land_cell(state, v)) else {
            self.mark_stage(h, 1);
            return false;
        };
        let p_u = [mesh.cell_lon[u as usize] as f64, mesh.cell_lat[u as usize] as f64];
        let p_v = [mesh.cell_lon[v as usize] as f64, mesh.cell_lat[v as usize] as f64];
        let lakes = &self.lake_idx;
        if lakes.segment_crosses_any_lake(p_u, p_v) {
            let dry_gate = |&t: &f64| {
                let g = lerp(edge.v0, edge.v1, t);
                !lakes.segment_crosses_any_lake(p_u, g) && !lakes.segment_crosses_any_lake(g, p_v)
            };
            if !STEP_CROSSINGS.iter().any(dry_gate) {
                self.mark_stage(h, 1);
                return false;
            }
        }
        if self.barred[h] == 1 {
            return false;
        }
        let ice = *ICE_BIOME_IDX;
        if state.cells.biome_id[u as usize] as i32 == ice || state.cells.biome_id[v as usize] as i32 == ice {
            self.mark_stage(h, 1);
            return false;
        }
        true
    }

    /// Fills the step's `valid_dry` code, length, steepness and cost multiplier from its profile `p`.
    fn fill_costs(&mut self, h: usize, u: u32, v: u32, p: &GroundProfile) {
        let state = self.state;
        let mesh = &state.mesh;
        let (ui, vi) = (u as usize, v as usize);
        // 1 = standard civil pass/base-tunnel envelope (<= 2200m); 2 = emergency continental-divide saddle only
        self.valid_dry[h] = if p.highest_meters <= RAILWAY_ENGINEERING_RULES.max_base_tunnel_elev_meters { 1 } else { 2 };
        let dist = haversine_meters(mesh.cell_lon[ui] as f64, mesh.cell_lat[ui] as f64, mesh.cell_lon[vi] as f64, mesh.cell_lat[vi] as f64, state.meta.planet_radius_meters);
        // The step is as long as the way it crosses (never shorter than the straight piece).
        self.dist_meters[h] = f64::max(dist, p.length_meters) as f32;
        if p.sustained_grade > RAILWAY_ENGINEERING_RULES.ruling_gradient {
            self.steep[h] = 1;
        }
        let hydro = self.river_idx.edge_hydro_cost_cached(state, ui, vi, h);
        let mut hydro_mult = 1.0;
        if hydro.near_waterfall {
            hydro_mult *= 3.0;
        }
        if hydro.channel_count > 0 {
            hydro_mult *= 1.0 + (hydro.channel_count as f64) * 0.22 + (hydro.max_width_m / 240.0).min(1.2);
        }
        let flux_v = state.cells.runoff_flux[vi] as f64;
        let p_v = [mesh.cell_lon[vi] as f64, mesh.cell_lat[vi] as f64];
        let v_in_river = hydro.channel_count > 0
            || (flux_v > 3.0
                && flux_v <= self.river_threshold
                && self.river_idx.seg_bbox_hits_hydro(p_v, p_v, 45.0, 10.0)
                && self.river_idx.query_river_water(p_v[0], p_v[1], 45.0, 10.0).is_some());
        let elev_penalty = elevation_penalty_of(p.highest_meters);
        self.static_multiplier[h] = (step_static_multiplier(state, u, v, self.river_threshold, elev_penalty, v_in_river) * hydro_mult) as f32;
    }
}
