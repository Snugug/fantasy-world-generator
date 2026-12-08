//! Port of packages/generator/src/rail/plan-paths.ts.
//!
//! A leg searched over the mesh, and a path tidied: loops out, shared station pairs reused, turns
//! and hooks measured.

use std::cell::RefCell;
use std::rc::Rc;

use crate::gen::det_geo::haversine_meters;
use crate::gen::rail::find_path::find_engineered_rail_path;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::rules::RAIL_NETWORK_RULES;
use crate::gen::rail::search_types::{EngineeredPathResult, RailSearchOptions};
use fmg_js::math::hypot2;

/// `HOOK`.
pub const HOOK: &str = "hooks near a station";

/// `planPaths`'s part.
#[derive(Default)]
pub struct PlanPaths {
    /// `memo.stepMeters` (moved out of the memo for the plan, put back at the end; NaN: not yet worked out).
    pub step_meters: RefCell<Vec<f64>>,
}

impl<'a> Plan<'a> {
    /// `planPaths(args, reportPart, worldPart)`.
    pub fn plan_paths(&mut self) {
        let total = self.args.state.mesh.cell_neighbor_ids.len();
        let sm = self.args.memo.step_meters.take().unwrap_or_else(|| vec![f64::NAN; total]);
        self.paths = PlanPaths { step_meters: RefCell::new(sm) };
    }

    /// `routeLeg(a, b, emergency, how)` (never called by the TS planner; ported for completeness).
    /// `how`'s scratch, blockedCell, bentThrough and tunnel are set here, as the TS sets them.
    pub fn route_leg<'s>(&'s mut self, a: u32, b: u32, emergency: bool, how: &mut RailSearchOptions<'s>) -> Option<EngineeredPathResult> {
        let state = self.args.state;
        let w = &mut self.world;
        how.scratch = Some(&mut w.rail_scratch);
        how.blocked_cell = Some(&w.avoid);
        how.bent_through = Some(&w.bent_through);
        how.tunnel = true;
        let mut res = find_engineered_rail_path(state, &mut w.he_metrics, a, b, &mut w.rail_graph, &w.settlement_cells, how, false);
        if res.is_none() && emergency {
            how.allow_emergency_divide = Some(true);
            res = find_engineered_rail_path(state, &mut w.he_metrics, a, b, &mut w.rail_graph, &w.settlement_cells, how, false);
        }
        res
    }

    /// `cosOfTurn(a, b, c)`.
    #[inline]
    pub fn cos_of_turn(&self, a: u32, b: u32, c: u32) -> f64 {
        cos_of_turn(&self.world, a, b, c)
    }

    /// `hookNearStation(path, lo, hi)`: index of the station at fault, or -1.
    pub fn hook_near_station(&self, path: &[u32], lo: usize, hi: usize) -> i32 {
        hook_near_station(&self.world, path, lo, hi)
    }

    /// `joinedStations(id)`: stations joined to `id` by one stretch of track.
    pub fn joined_stations(&self, id: u32) -> Vec<u32> {
        self.world.joined_of.get(&id).cloned().unwrap_or_default()
    }

    /// `cellMeters(u, v)`.
    #[inline]
    pub fn cell_meters(&self, u: u32, v: u32) -> f64 {
        cell_meters(&self.world, &self.paths, u, v)
    }

    /// `meshRing2(c)`: `railGraph.now.ringOf(c)`.
    #[inline]
    pub fn mesh_ring2(&self, c: u32) -> Rc<[u32]> {
        self.world.rail_graph.ring_of(c)
    }
}

/// `cosOfTurn` on the world's nodes.
pub fn cos_of_turn(world: &PlanWorld<'_>, a: u32, b: u32, c: u32) -> f64 {
    let nx = &world.nodes.nx;
    let ny = &world.nodes.ny;
    let (a, b, c) = (a as usize, b as usize, c as usize);
    let v1x = nx[b] - nx[a];
    let v1y = ny[b] - ny[a];
    let v2x = nx[c] - nx[b];
    let v2y = ny[c] - ny[b];
    let l1 = hypot2(v1x, v1y);
    let l2 = hypot2(v2x, v2y);
    if l1 <= 1e-12 || l2 <= 1e-12 {
        return 1.0;
    }
    fmg_js::max(-1.0, fmg_js::min(1.0, (v1x * v2x + v1y * v2y) / (l1 * l2)))
}

/// `hookNearStation` on the world.
pub fn hook_near_station(world: &PlanWorld<'_>, path: &[u32], lo: usize, hi: usize) -> i32 {
    let nx = &world.nodes.nx;
    let ny = &world.nodes.ny;
    let reach = RAIL_NETWORK_RULES.station_approach_cells as i64;
    let mut along: Vec<f64> = Vec::with_capacity(hi - lo + 1);
    along.push(0.0);
    for i in lo..hi {
        let (p, q) = (path[i] as usize, path[i + 1] as usize);
        along.push(along[i - lo] + hypot2(nx[q] - nx[p], ny[q] - ny[p]));
    }
    for k in lo..=hi {
        if k != lo && k != hi && (!world.settlement_cells.contains(&path[k]) || world.bent_through.contains(&path[k])) {
            continue;
        }
        let from = (lo as i64).max(k as i64 - reach) as usize;
        let to = (hi as i64).min(k as i64 + reach) as usize;
        for p in from..=to {
            for q in p + 2..=to {
                let (cp, cq) = (path[p] as usize, path[q] as usize);
                let chord = hypot2(nx[cq] - nx[cp], ny[cq] - ny[cp]);
                if chord < RAIL_NETWORK_RULES.min_approach_chord_to_arc * (along[q - lo] - along[p - lo]) {
                    return k as i32;
                }
            }
        }
    }
    -1
}

/// `cellMeters(u, v)` on the world and the paths part's kept step lengths.
pub fn cell_meters(world: &PlanWorld<'_>, paths: &PlanPaths, u: u32, v: u32) -> f64 {
    let mesh = &world.state.mesh;
    let r = world.r;
    // Between neighbouring cells (nearly every call) the distance is kept by half-edge.
    let e = mesh.cell_neighbor_offsets[u as usize + 1] as usize;
    let mut he = mesh.cell_neighbor_offsets[u as usize] as usize;
    while he < e {
        if mesh.cell_neighbor_ids[he] != v {
            he += 1;
            continue;
        }
        let mut sm = paths.step_meters.borrow_mut();
        let mut m = sm[he];
        if m.is_nan() {
            m = haversine_meters(
                mesh.cell_lon[u as usize] as f64,
                mesh.cell_lat[u as usize] as f64,
                mesh.cell_lon[v as usize] as f64,
                mesh.cell_lat[v as usize] as f64,
                r,
            );
            sm[he] = m;
        }
        return m;
    }
    haversine_meters(
        mesh.cell_lon[u as usize] as f64,
        mesh.cell_lat[u as usize] as f64,
        mesh.cell_lon[v as usize] as f64,
        mesh.cell_lat[v as usize] as f64,
        r,
    )
}
