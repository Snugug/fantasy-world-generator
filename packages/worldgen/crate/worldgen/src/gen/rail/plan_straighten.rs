//! A laid line straightened: detours skipped and the path pulled tight where the ground allows.
//! The graph `g` the methods take is the caller's (planBuilt makes one per line, holding every
//! line but its own).

use crate::core::{AdministrativeTier, Settlement};
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_legs::COS_OWN_CELL;
use crate::gen::rail::rules::{COS_MAX_STATION, RAILWAY_ENGINEERING_RULES, RAIL_PLAN_RULES};
use crate::gen::rail::search_types::REFUSED;
use crate::gen::rail::step_ground::elevation_penalty_of;
use crate::gen::rail_economics::stage1_grade_penalty;
use crate::gen::rail_ground::GroundProfile;
use crate::gen::voronoi_geom::find_nearest_cell;
use crate::math::dot;
use rustc_hash::FxHashSet;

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

/// The square search's scratch (cost so far, half-edge before, stamp) and the drawn river of each cell.
#[derive(Default)]
pub struct PlanStraighten {
    pub sq_g: Vec<f64>,
    pub sq_prev: Vec<i32>,
    pub sq_stamp: Vec<u32>,
    pub sq_gen: u32,
    /// The drawn river each cell holds (-1: none).
    pub river_of_cell: Vec<i32>,
}

/// The first track rule a straight piece breaks, at cell `.0` where it names one.
enum PieceFault {
    Gap,
    OffLand(u32),
    Steep(u32),
    Crosses(u32),
    Through(u32),
    OntoTrack(u32),
    OverItself,
    Beside(u32),
    NextToTown,
}

/// The cost on the ground of open line along a piece, m of level line (Infinity where too steep
/// to climb in the open).
pub fn ground_cost_of(p: &GroundProfile) -> f64 {
    let r = &RAILWAY_ENGINEERING_RULES;
    if p.sustained_grade > r.ruling_gradient {
        f64::INFINITY
    } else {
        p.length_meters * elevation_penalty_of(p.highest_meters) * stage1_grade_penalty(p.sustained_grade, r.steep_grade_onset)
            + p.climb_meters * r.climb_cost_meters_per_meter
    }
}

/// How near a line must pass `x`, km, before it has to call there.
pub fn call_limit(water_port_ids: &rustc_hash::FxHashSet<u32>, x: &Settlement) -> f64 {
    if x.administrative_tier == AdministrativeTier::Capital
        || (x.population >= RULES.major_population && (x.administrative_tier == AdministrativeTier::Provincial || water_port_ids.contains(&x.id)))
    {
        RULES.major_call_km
    } else {
        RULES.call_plan_km
    }
}

impl<'a> Plan<'a> {
    /// The straighten part: reuses `memo.straighten` across replan rounds (the rivers never move).
    pub fn plan_straighten(&mut self) {
        if let Some(mut kept) = self.args.memo.straighten.take() {
            if kept.sq_gen == u32::MAX {
                kept.sq_stamp.fill(0);
                kept.sq_gen = 0;
            }
            self.straighten = kept;
            return;
        }
        let state = self.args.state;
        let mesh = &state.mesh;
        let total = mesh.cell_neighbor_ids.len();
        let mut river_of_cell = vec![-1i32; mesh.cell_count as usize];
        for rv in &state.rivers {
            let mut hint = 0usize;
            for p in rv.coordinates.as_chunks::<2>().0 {
                hint = find_nearest_cell(mesh, p[0] as f64, p[1] as f64, hint as f64);
                river_of_cell[hint] = rv.id as i32;
            }
        }
        self.straighten = PlanStraighten { sq_g: vec![0.0; total], sq_prev: vec![0; total], sq_stamp: vec![0; total], sq_gen: 0, river_of_cell };
    }

    /// The first rule the straight piece `cells_p` breaks on `g` (`own` and `extra_own`: the line's
    /// other cells); `town_rule`: a piece may not pass next to a settlement that is not a station.
    fn piece_fault(
        &mut self,
        cells_p: &[u32],
        own: &FxHashSet<u32>,
        extra_own: &[u32],
        land: i32,
        g: &mut PlanarRailGraphState<'a>,
        town_rule: bool,
    ) -> Option<PieceFault> {
        let mesh = &self.args.state.mesh;
        for k in 1..cells_p.len() {
            let (u, v) = (cells_p[k - 1], cells_p[k]);
            let Some(he) = self.world.half_edge_of(u, v) else { return Some(PieceFault::Gap) };
            if self.world.land_comp[v as usize] != land || self.world.he_metrics.ensure(he) != 1 {
                return Some(PieceFault::OffLand(v));
            }
            if self.world.he_metrics.steep[he as usize] == 1 {
                return Some(PieceFault::Steep(v));
            }
            if g.would_cross_existing(he, u, v) {
                return Some(PieceFault::Crosses(v));
            }
            if k == cells_p.len() - 1 {
                continue;
            }
            if self.world.settlement_cells.contains(&v) {
                return Some(PieceFault::Through(v));
            }
            if g.has_node(v) {
                return Some(PieceFault::OntoTrack(v));
            }
            if own.contains(&v) || extra_own.contains(&v) {
                return Some(PieceFault::OverItself);
            }
            // No track within two cells of other track away from stations, and none next to a
            // settlement that is not a station.
            if g.rail_ring_dist[v as usize] <= 2 && g.station_ring[v as usize] != 1 {
                return Some(PieceFault::Beside(v));
            }
            let mut nbs = (mesh.cell_neighbor_offsets[v as usize]..mesh.cell_neighbor_offsets[v as usize + 1]).map(|he2| mesh.cell_neighbor_ids[he2 as usize]);
            if town_rule && nbs.any(|nb| self.world.settlement_cells.contains(&nb) && !self.through_running.station_cells_all.contains(&nb)) {
                return Some(PieceFault::NextToTown);
            }
        }
        None
    }

    /// Whether the straight piece `cells_p` keeps every track rule on `g`.
    pub fn piece_ok(&mut self, cells_p: &[u32], own: &FxHashSet<u32>, land: i32, g: &mut PlanarRailGraphState<'a>) -> bool {
        self.piece_fault(cells_p, own, &[], land, g, true).is_none()
    }

    /// Whether the straight piece `cells_p` keeps every track rule on `g` against `own ∪ extra_own` without cloning `own`.
    pub(super) fn piece_ok_with(
        &mut self,
        cells_p: &[u32],
        own: &FxHashSet<u32>,
        extra_own: &[u32],
        land: i32,
        g: &mut PlanarRailGraphState<'a>,
    ) -> bool {
        self.piece_fault(cells_p, own, extra_own, land, g, true).is_none()
    }

    /// Which track rule a straight piece breaks first, for reports.
    pub fn piece_why(&mut self, cells_p: &[u32], own: &FxHashSet<u32>, land: i32, g: &mut PlanarRailGraphState<'a>) -> String {
        let fault = self.piece_fault(cells_p, own, &[], land, g, false);
        let name = |c: u32| self.world.settlement_by_cell.get(&c).map_or_else(|| format!("cell {c}"), |s| s.name.clone());
        match fault {
            Some(PieceFault::Gap) => "a gap".to_string(),
            Some(PieceFault::OffLand(v)) => format!("off dry land at {}", name(v)),
            Some(PieceFault::Steep(v)) => format!("too steep at {}", name(v)),
            Some(PieceFault::Crosses(v)) => format!("crosses track at {}", name(v)),
            Some(PieceFault::Through(v)) => format!("through {}", name(v)),
            Some(PieceFault::OntoTrack(v)) => format!("onto other track at {}", name(v)),
            Some(PieceFault::OverItself) => "over itself".to_string(),
            Some(PieceFault::Beside(v)) => format!("beside other track at {}", name(v)),
            Some(PieceFault::NextToTown) | None => "next to a town".to_string(),
        }
    }

    /// Whether a step from station cell `st` to `nb` may leave it (`prev`: the cell before `st`, or -1).
    pub fn leaves_station(&self, st: u32, nb: u32, prev: i32, g: &PlanarRailGraphState<'a>) -> bool {
        let tracks = g.node_neighbors.get(&st);
        if let Some(tracks) = tracks {
            if tracks.contains(&nb) {
                return false;
            }
            let d = self.world.dir_of(st, nb);
            if tracks.iter().any(|&t| dot(d, self.world.dir_of(st, t)) > *COS_OWN_CELL) {
                return false;
            }
        }
        if prev >= 0 {
            return dot(self.world.dir_of(prev as u32, st), self.world.dir_of(st, nb)) >= *COS_MAX_STATION;
        }
        if tracks.is_some_and(|t| !t.is_empty()) {
            return self.world.admit(g, st, nb) != REFUSED;
        }
        true
    }

    /// A line that doubles back at a station to call at a place on no other line runs straight
    /// past instead, where a straight piece keeps every rule.
    pub fn skip_detours(&mut self, path: &[u32], g: &mut PlanarRailGraphState<'a>) -> Vec<u32> {
        let mut cur: Vec<u32> = path.to_vec();
        let land = self.world.land_comp[cur[0] as usize];
        for _guard in 0..16 {
            let ranges = self.world.split_ranges_at_stations(&cur);
            let Some(next) = (0..ranges.len().saturating_sub(1)).find_map(|ii| self.skip_detour_at(&cur, &ranges, ii, land, g)) else { break };
            cur = next;
        }
        cur
    }

    /// `cur` with the detour through the station between stretches `ii` and `ii + 1` skipped, if it can be.
    fn skip_detour_at(&mut self, cur: &[u32], ranges: &[(usize, usize)], ii: usize, land: i32, g: &mut PlanarRailGraphState<'a>) -> Option<Vec<u32>> {
        let (lo0, hi0) = ranges[ii];
        let (_lo1, hi1) = ranges[ii + 1];
        let (a, b, c) = (cur[lo0], cur[hi0], cur[hi1]);
        if dot(self.world.dir_of(a, b), self.world.dir_of(b, c)) >= 0.0 {
            return None;
        }
        if g.has_node(b) && !reaches_line(g, cur, b) {
            return None;
        }
        let r = self.raster_line(a, c).filter(|r| r.len() >= 2)?;
        let before = &cur[..=lo0];
        let after = &cur[hi1 + 1..];
        let mut own: FxHashSet<u32> = before.iter().chain(after.iter()).copied().collect();
        own.remove(&a);
        own.remove(&c);
        if !self.piece_ok(&r, &own, land, g) {
            return None;
        }
        let into_a = if before.len() >= 2 { before[before.len() - 2] as i32 } else { -1 };
        let out_c = after.first().map_or(-1, |&x| x as i32);
        if !self.leaves_station(a, r[1], into_a, g) || !self.leaves_station(c, r[r.len() - 2], out_c, g) {
            return None;
        }
        let mut next: Vec<u32> = Vec::with_capacity(before.len() + r.len() + after.len());
        next.extend_from_slice(before);
        next.extend_from_slice(&r[1..]);
        next.extend_from_slice(after);
        all_distinct(&next).then_some(next)
    }
}

/// Whether the track on `g` from station `b` reaches another cell of the line `cur`.
fn reaches_line(g: &PlanarRailGraphState<'_>, cur: &[u32], b: u32) -> bool {
    let mut mine: FxHashSet<u32> = cur.iter().copied().collect();
    mine.remove(&b);
    let mut seen: FxHashSet<u32> = FxHashSet::default();
    seen.insert(b);
    let mut stack = vec![b];
    while let Some(u) = stack.pop() {
        for &w in g.node_neighbors.get(&u).into_iter().flatten() {
            if mine.contains(&w) {
                return true;
            }
            if seen.insert(w) {
                stack.push(w);
            }
        }
    }
    false
}
