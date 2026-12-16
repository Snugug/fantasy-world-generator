//! Port of packages/generator/src/rail/plan-straighten.ts.
//!
//! A laid line straightened: detours skipped and the path pulled tight where the ground allows.
//! The graph `g` the closures take is the caller's (planBuilt makes one per line, holding every
//! line but its own), passed as `&mut PlanarRailGraphState`.

use crate::core::{AdministrativeTier, Settlement};
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_legs::COS_OWN_CELL;
use crate::math::dot;
use crate::gen::rail::rules::{COS_MAX_STATION, RAILWAY_ENGINEERING_RULES, RAIL_PLAN_RULES};
use crate::gen::rail::search_types::REFUSED;
use crate::gen::rail::step_ground::elevation_penalty_of;
use crate::gen::rail_economics::stage1_grade_penalty;
use crate::gen::rail_ground::GroundProfile;
use crate::gen::voronoi_geom::find_nearest_cell;
use rustc_hash::FxHashSet;
use std::marker::PhantomData;

pub(crate) use super::plan_straighten_pull::all_distinct;

const RULES: &crate::gen::rail::rules::RailPlanRules = &RAIL_PLAN_RULES;

/// A line meets a station along its axis within this many degrees.
pub const SQUARE_DEG: f64 = 30.0;
/// A stretch is routed again square to its stations where that costs at most this share as much on the ground.
pub const SQUARE_COST_SHARE: f64 = 1.25;
/// Running on along another line's track to its end is priced at this share of new line.
pub const RUN_ON_SHARED_SHARE: f64 = 0.6;
/// What a step into a river's cell costs on top of the ground: a bridge, m.
pub const RIVER_CELL_COST_M: f64 = 5_000.0;

/// planStraighten's state: the square search's scratch (`sqG`, `sqPrev`, `sqStamp`, `sqGen.now`) and
/// the drawn river of each cell.
#[derive(Default)]
pub struct PlanStraighten<'a> {
    pub sq_g: Vec<f64>,
    pub sq_prev: Vec<i32>,
    pub sq_stamp: Vec<u32>,
    pub sq_gen: u32,
    /// The drawn river each cell holds (-1: none).
    pub river_of_cell: Vec<i32>,
    _p: PhantomData<&'a ()>,
}

/// `groundCostOf(p)`: cost on the ground of open line along a piece, m of level line (Infinity
/// where too steep to climb in the open).
pub fn ground_cost_of(p: &GroundProfile) -> f64 {
    let r = &RAILWAY_ENGINEERING_RULES;
    if p.sustained_grade > r.ruling_gradient {
        f64::INFINITY
    } else {
        p.length_meters * elevation_penalty_of(p.highest_meters) * stage1_grade_penalty(p.sustained_grade, r.steep_grade_onset)
            + p.climb_meters * r.climb_cost_meters_per_meter
    }
}

/// `callLimit(x)` of pullTight / squareWatch.
pub fn call_limit(water_port_ids: &fmg_js::JsSet<u32>, x: &Settlement) -> f64 {
    if x.administrative_tier == AdministrativeTier::Capital
        || (x.population >= RULES.major_population
            && (x.administrative_tier == AdministrativeTier::Provincial || water_port_ids.contains(&x.id)))
    {
        RULES.major_call_km
    } else {
        RULES.call_plan_km
    }
}

impl<'a> Plan<'a> {
    /// `planStraighten(...)`: the square search's scratch and the rivers' cells.
    pub fn plan_straighten(&mut self) {
        let state = self.args.state;
        let mesh = &state.mesh;
        let total = mesh.cell_neighbor_ids.len();
        let mut river_of_cell = vec![-1i32; mesh.cell_count as usize];
        for rv in &state.rivers {
            let c = &rv.coordinates;
            let mut hint = 0usize;
            let mut k = 0;
            while k + 1 < c.len() {
                hint = find_nearest_cell(mesh, c[k] as f64, c[k + 1] as f64, hint as f64);
                river_of_cell[hint] = rv.id as i32;
                k += 2;
            }
        }
        self.straighten = PlanStraighten {
            sq_g: vec![0.0; total],
            sq_prev: vec![0; total],
            sq_stamp: vec![0; total],
            sq_gen: 0,
            river_of_cell,
            _p: PhantomData,
        };
    }

    /// `pieceOk(cellsP, own, land, g)`.
    pub fn piece_ok(&mut self, cells_p: &[u32], own: &FxHashSet<u32>, land: i32, g: &mut PlanarRailGraphState<'a>) -> bool {
        let mesh = &self.args.state.mesh;
        for k in 1..cells_p.len() {
            let u = cells_p[k - 1];
            let v = cells_p[k];
            let he = self.world.half_edge_of(u, v);
            if he < 0 {
                return false;
            }
            let he = he as u32;
            if self.world.land_comp[v as usize] != land || self.world.he_metrics.ensure(he) != 1 {
                return false;
            }
            if self.world.he_metrics.steep[he as usize] == 1 {
                return false;
            }
            if g.would_cross_existing(he, u, v) {
                return false;
            }
            if k < cells_p.len() - 1 {
                if self.world.settlement_cells.contains(&v) {
                    return false;
                }
                if g.has_node(v) {
                    return false;
                }
                if own.contains(&v) {
                    return false;
                }
                // No track within two cells of other track away from stations, and none next to a
                // settlement that is not a station.
                if g.rail_ring_dist[v as usize] <= 2 && g.station_ring[v as usize] != 1 {
                    return false;
                }
                let s = mesh.cell_neighbor_offsets[v as usize] as usize;
                let e = mesh.cell_neighbor_offsets[v as usize + 1] as usize;
                for he2 in s..e {
                    let nb = mesh.cell_neighbor_ids[he2];
                    if self.world.settlement_cells.contains(&nb) && !self.through_running.station_cells_all.contains(&nb) {
                        return false;
                    }
                }
            }
        }
        true
    }

    /// `pieceWhy(...)`: which track rule a straight piece breaks first, for reports.
    pub fn piece_why(&mut self, cells_p: &[u32], own: &FxHashSet<u32>, land: i32, g: &mut PlanarRailGraphState<'a>) -> String {
        for k in 1..cells_p.len() {
            let u = cells_p[k - 1];
            let v = cells_p[k];
            let he = self.world.half_edge_of(u, v);
            let name = match self.world.settlement_by_cell.get(&v) {
                Some(s) => s.name.clone(),
                None => format!("cell {v}"),
            };
            if he < 0 {
                return "a gap".to_string();
            }
            let he = he as u32;
            if self.world.land_comp[v as usize] != land || self.world.he_metrics.ensure(he) != 1 {
                return format!("off dry land at {name}");
            }
            if self.world.he_metrics.steep[he as usize] == 1 {
                return format!("too steep at {name}");
            }
            if g.would_cross_existing(he, u, v) {
                return format!("crosses track at {name}");
            }
            if k < cells_p.len() - 1 {
                if self.world.settlement_cells.contains(&v) {
                    return format!("through {name}");
                }
                if g.has_node(v) {
                    return format!("onto other track at {name}");
                }
                if own.contains(&v) {
                    return "over itself".to_string();
                }
                if g.rail_ring_dist[v as usize] <= 2 && g.station_ring[v as usize] != 1 {
                    return format!("beside other track at {name}");
                }
            }
        }
        "next to a town".to_string()
    }

    /// `leavesStation(st, nb, prev, g)`: whether a step from station cell `st` to `nb` may leave it.
    pub fn leaves_station(&self, st: u32, nb: u32, prev: i32, g: &PlanarRailGraphState<'a>) -> bool {
        let tracks = g.node_neighbors.get(&st);
        if let Some(tracks) = tracks {
            if tracks.contains(&nb) {
                return false;
            }
            let d = self.dir_of(st, nb);
            for &t in tracks.iter() {
                if dot(d, self.dir_of(st, t)) > *COS_OWN_CELL {
                    return false;
                }
            }
        }
        if prev >= 0 {
            return dot(self.dir_of(prev as u32, st), self.dir_of(st, nb)) >= *COS_MAX_STATION;
        }
        if let Some(tracks) = tracks {
            if !tracks.is_empty() {
                return self.admit_in(g, st, nb) != REFUSED;
            }
        }
        true
    }

    /// `skipDetours(path, g)`: a line that doubles back at a station to call at a place on no other
    /// line runs straight past instead, where a straight piece keeps every rule.
    pub fn skip_detours(&mut self, path: &[u32], g: &mut PlanarRailGraphState<'a>) -> Vec<u32> {
        let mut cur: Vec<u32> = path.to_vec();
        let land = self.world.land_comp[cur[0] as usize];
        for _guard in 0..16 {
            let segs = self.world.split_at_stations(&cur);
            let mut changed = false;
            let mut i = 0;
            while i + 1 < segs.len() && !changed {
                let ii = i;
                i += 1;
                let sa = &segs[ii];
                let a = sa[0];
                let b = sa[sa.len() - 1];
                let sc = &segs[ii + 1];
                let c = sc[sc.len() - 1];
                if dot(self.dir_of(a, b), self.dir_of(b, c)) >= 0.0 {
                    continue;
                }
                if g.has_node(b) {
                    let mut mine: FxHashSet<u32> = cur.iter().copied().collect();
                    mine.remove(&b);
                    let mut seen: FxHashSet<u32> = FxHashSet::default();
                    seen.insert(b);
                    let mut stack = vec![b];
                    let mut reaches = false;
                    while !stack.is_empty() && !reaches {
                        let u = stack.pop().unwrap();
                        if let Some(nbs) = g.node_neighbors.get(&u) {
                            for &w in nbs.iter() {
                                if mine.contains(&w) {
                                    reaches = true;
                                }
                                if seen.insert(w) {
                                    stack.push(w);
                                }
                            }
                        }
                    }
                    if !reaches {
                        continue;
                    }
                }
                let Some(r) = self.raster_line(a, c, 0) else { continue };
                if r.len() < 2 {
                    continue;
                }
                let mut before: Vec<u32> = Vec::new();
                for (k, sg) in segs[..ii].iter().enumerate() {
                    before.extend_from_slice(if k == 0 { &sg[..] } else { &sg[1..] });
                }
                let mut after: Vec<u32> = Vec::new();
                for sg in &segs[ii + 2..] {
                    after.extend_from_slice(&sg[1..]);
                }
                let mut own: FxHashSet<u32> = before.iter().chain(after.iter()).copied().collect();
                own.remove(&a);
                own.remove(&c);
                if !self.piece_ok(&r, &own, land, g) {
                    continue;
                }
                let into_a = if before.len() >= 2 { before[before.len() - 2] as i32 } else { -1 };
                let out_c = if !after.is_empty() { after[0] as i32 } else { -1 };
                if !self.leaves_station(a, r[1], into_a, g) {
                    continue;
                }
                if !self.leaves_station(c, r[r.len() - 2], out_c, g) {
                    continue;
                }
                let mut next: Vec<u32> = if before.is_empty() { vec![a] } else { before.clone() };
                next.extend_from_slice(&r[1..]);
                next.extend_from_slice(&after);
                if !all_distinct(&next) {
                    continue;
                }
                cur = next;
                changed = true;
            }
            if !changed {
                break;
            }
        }
        cur
    }
}
