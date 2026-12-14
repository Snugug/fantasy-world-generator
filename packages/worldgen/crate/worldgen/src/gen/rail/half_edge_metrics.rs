//! Port of packages/generator/src/rail/half-edge-metrics.ts.
//!
//! The per-half-edge figures the planner prices steps with, worked out as they are asked for.

use super::dry_land::is_dry_land_cell;
use super::plan_memo::{EARTHWORKS_METERS, GROUND_PROFILE_OPTS};
use super::rules::RAILWAY_ENGINEERING_RULES;
use super::step_ground::{
    elevation_penalty_of, step_static_multiplier, HalfEdgeMetrics, HalfEdgeProfiles, RAIL_HEIGHT_CUTOFF_METERS,
};
use crate::core::{Biome, WorldState, BIOMES};
use crate::gen::det_geo::haversine_meters;
use crate::gen::rail_economics::stage1_grade_penalty;
use crate::gen::rail_ground::{ground_profile_of_piece, GroundProfile};
use crate::gen::road_graph::lake_dry_index::get_lake_polygon_index;
use crate::gen::road_graph::river_crossing_index::get_river_crossing_index;
use crate::gen::terrain_ground::{ground_elevation_at, TerrainGround};
use crate::gen::voronoi_geom::get_shared_voronoi_edge;
use fmg_js::{max, min};
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::LazyLock;

/// Points along the shared edge a step may cross at, as shares of the edge.
const STEP_CROSSINGS: [f64; 3] = [0.22, 0.5, 0.78];

fn step_rank(p: &GroundProfile) -> f64 {
    let r = &RAILWAY_ENGINEERING_RULES;
    let steep = p.sustained_grade > r.ruling_gradient;
    let open = p.length_meters
        * elevation_penalty_of(p.highest_meters)
        * stage1_grade_penalty(min(p.sustained_grade, r.ruling_gradient), r.steep_grade_onset)
        + p.climb_meters * r.climb_cost_meters_per_meter;
    if steep {
        1e15 + p.tunnel_meters * 1e6 + open
    } else {
        open
    }
}

/// `halfEdgeProfile(state, he, cu, cv)`: the ground profile of the best way across the cells'
/// shared edge, kept in `profiles` (the TS `halfEdgeProfiles` entry of the world).
pub fn half_edge_profile(tg: &TerrainGround, state: &WorldState, profiles: &mut HalfEdgeProfiles, _he: u32, cu: u32, cv: u32) -> GroundProfile {
    // The same either way along the step: kept once per pair of cells, read from the lower cell.
    let u = cu.min(cv);
    let v = cu.max(cv);
    let mesh = &state.mesh;
    let key = u as u64 * mesh.cell_count as u64 + v as u64;
    if let Some(p) = profiles.get(&key) {
        return p.clone();
    }
    let lu = mesh.cell_lon[u as usize] as f64;
    let au = mesh.cell_lat[u as usize] as f64;
    let lv = mesh.cell_lon[v as usize] as f64;
    let av = mesh.cell_lat[v as usize] as f64;
    let mut p = ground_profile_of_piece(tg, state, lu, au, lv, av, &GROUND_PROFILE_OPTS);
    // Same evaluation order as the TS: the ground at v, then at u.
    let gv = ground_elevation_at(tg, state, lv, av);
    let gu = ground_elevation_at(tg, state, lu, au);
    let rise = (gv - gu).abs();
    let edge = if p.sustained_grade > RAILWAY_ENGINEERING_RULES.steep_grade_onset || p.climb_meters > 1.5 * rise + 2.0 * EARTHWORKS_METERS {
        get_shared_voronoi_edge(mesh, u as usize, v as usize)
    } else {
        None
    };
    if let Some(edge) = edge {
        let mut best = step_rank(&p);
        for t in STEP_CROSSINGS {
            let gx = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * t;
            let gy = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * t;
            let a = ground_profile_of_piece(tg, state, lu, au, gx, gy, &GROUND_PROFILE_OPTS);
            let b = ground_profile_of_piece(tg, state, gx, gy, lv, av, &GROUND_PROFILE_OPTS);
            // A tunnel at the crossing is one tunnel through both halves.
            let both = GroundProfile {
                length_meters: a.length_meters + b.length_meters,
                climb_meters: a.climb_meters + b.climb_meters,
                sustained_grade: max(a.sustained_grade, b.sustained_grade),
                highest_meters: max(a.highest_meters, b.highest_meters),
                tunnel_meters: a.tunnel_meters + b.tunnel_meters,
                samples: None,
            };
            let r = step_rank(&both);
            if r < best {
                best = r;
                p = both;
            }
        }
    }
    profiles.insert(key, p.clone());
    p
}

/// What `HalfEdgeMetrics::ensure` reads of each step on the ground, kept from one plan to the next
/// (memo.ground). `profiles` stands in for the TS `halfEdgeProfiles` WeakMap entry of the world
/// (a pure cache).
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

/// `createHalfEdgeGround(total)`.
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

static ICE_BIOME_IDX: LazyLock<i32> = LazyLock::new(|| BIOMES.iter().position(|b| *b == Biome::Ice).map_or(-1, |i| i as i32));

/// `precomputeHalfEdgeMetrics(state, riverThreshold, barred = new Set(), kept?)`. `tg` is the
/// world's ground; `barred` the half-edges barred; `kept` is memo.ground (shared with the memo).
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
    }
}

impl HalfEdgeMetrics<'_> {
    /// `halfEdgeProfile(state, he, u, v)` with the world's kept profiles.
    pub fn half_edge_profile(&self, he: u32, cu: u32, cv: u32) -> GroundProfile {
        let mut g = self.ground.borrow_mut();
        half_edge_profile(self.tg, self.state, &mut g.profiles, he, cu, cv)
    }

    #[inline]
    fn call_on_fill(&mut self, he: usize) {
        if let Some(f) = self.on_fill.as_mut() {
            f.fill(self.state, he as u32, self.origin[he], self.steep[he], self.tunnel_meters[he]);
        }
    }

    /// `ensure(he)`: fills the half-edge's metrics if not yet done and returns its `validDry` code (0 = not buildable).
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
        let state = self.state;
        // What an earlier plan read of this step on the ground, where one did: the same but for the barred steps.
        if self.has_kept {
            let kept = self.ground.borrow();
            let known = kept.stage[h];
            if known != 0 {
                if known == 1 || self.barred[h] == 1 {
                    return 0;
                }
                self.raw_slope[h] = kept.raw_slope[h];
                self.climb_meters[h] = kept.climb_meters[h];
                self.highest_meters[h] = kept.highest_meters[h];
                self.tunnel_meters[h] = kept.tunnel_meters[h];
                if known == 2 {
                    return 0;
                }
                self.valid_dry[h] = kept.valid_dry[h];
                self.dist_meters[h] = kept.dist_meters[h];
                self.steep[h] = kept.steep[h];
                self.static_multiplier[h] = kept.static_multiplier[h];
                drop(kept);
                self.call_on_fill(h);
                return self.valid_dry[h];
            }
        }
        let mesh = &state.mesh;
        let u = self.origin[h];
        let v = mesh.cell_neighbor_ids[h];
        let shared_edge = get_shared_voronoi_edge(mesh, u as usize, v as usize);
        if !is_dry_land_cell(state, u) || !is_dry_land_cell(state, v) || shared_edge.is_none() {
            if self.has_kept {
                self.ground.borrow_mut().stage[h] = 1;
            }
            return 0;
        }
        // Forbid rail steps whose direct and shared-edge crossings cut across any smoothed lake polygon.
        let p_u = [mesh.cell_lon[u as usize] as f64, mesh.cell_lat[u as usize] as f64];
        let p_v = [mesh.cell_lon[v as usize] as f64, mesh.cell_lat[v as usize] as f64];
        if self.lake_idx.segment_crosses_any_lake(p_u, p_v) {
            let edge = shared_edge.unwrap();
            let has_dry_gate = STEP_CROSSINGS.iter().any(|&t| {
                let g = [edge.v0[0] + (edge.v1[0] - edge.v0[0]) * t, edge.v0[1] + (edge.v1[1] - edge.v0[1]) * t];
                !self.lake_idx.segment_crosses_any_lake(p_u, g) && !self.lake_idx.segment_crosses_any_lake(g, p_v)
            });
            if !has_dry_gate {
                if self.has_kept {
                    self.ground.borrow_mut().stage[h] = 1;
                }
                return 0;
            }
        }
        // A step the drawn line could not keep within the ruling grade on the ground.
        if self.barred[h] == 1 {
            return 0;
        }
        let ice = *ICE_BIOME_IDX;
        if state.cells.biome_id[u as usize] as i32 == ice || state.cells.biome_id[v as usize] as i32 == ice {
            if self.has_kept {
                self.ground.borrow_mut().stage[h] = 1;
            }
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
        let raw_elev = p.highest_meters;
        if raw_elev > RAIL_HEIGHT_CUTOFF_METERS {
            if self.has_kept {
                self.ground.borrow_mut().stage[h] = 2;
            }
            return 0;
        }
        // 1 = standard civil pass/base-tunnel envelope (<= 2200m); 2 = emergency continental-divide saddle only
        self.valid_dry[h] = if raw_elev <= RAILWAY_ENGINEERING_RULES.max_base_tunnel_elev_meters { 1 } else { 2 };
        let (ui, vi) = (u as usize, v as usize);
        let dist = haversine_meters(
            mesh.cell_lon[ui] as f64,
            mesh.cell_lat[ui] as f64,
            mesh.cell_lon[vi] as f64,
            mesh.cell_lat[vi] as f64,
            state.meta.planet_radius_meters,
        );
        // The step is as long as the way it crosses (never shorter than the straight piece).
        self.dist_meters[h] = max(dist, p.length_meters) as f32;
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
        let v_in_river = hydro.channel_count > 0
            || (flux_v > 3.0
                && flux_v <= self.river_threshold
                && self.river_idx.seg_bbox_hits_hydro(p_v, p_v, 45.0, 10.0)
                && self.river_idx.query_river_water(p_v[0], p_v[1], 45.0, 10.0).is_some());
        self.static_multiplier[h] =
            (step_static_multiplier(state, u, v, self.river_threshold, elevation_penalty_of(raw_elev), v_in_river) * hydro_mult) as f32;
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
}
