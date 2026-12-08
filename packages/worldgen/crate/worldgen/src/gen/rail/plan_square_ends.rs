//! Port of packages/generator/src/rail/plan-square-ends.ts.
//!
//! A line squared up to the stations it ends at and runs through. `squareLine`'s closures read the
//! plan and the caller's graph `g` only, so they are methods of [`SquareLine`] taking both.

use crate::gen::det_math::det_cos;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_legs::dot;
use crate::gen::rail::plan_straighten::{all_distinct, SQUARE_DEG};
use crate::gen::rail::rules::DEG_TO_RAD;
use crate::gen::rail::square_segment_args::SquareSegmentArgs;
use std::marker::PhantomData;

/// planSquareEnds has no state of its own.
#[derive(Default)]
pub struct PlanSquareEnds<'a> {
    _p: PhantomData<&'a ()>,
}

/// What squaring one line reads at its stations (`squareLine`'s result).
pub struct SquareLine<'p> {
    /// The line's path (`path`).
    pub path: &'p [u32],
    /// Index in `linePaths` of the line whose path this is (TS `l.path === path`), if it is one.
    pub own_line: Option<usize>,
    pub cos_sq: f64,
    pub land: i32,
    pub segs: Vec<Vec<u32>>,
    /// `SPUR_WAY_ON_COS`: a re-route keeps a hanging spur's way on.
    pub spur_way_on_cos: f64,
    /// `OWN_THROUGH_COS`.
    pub own_through_cos: f64,
}

impl SquareLine<'_> {
    /// `squareAt(st, nb)`: leaving station `st` to cell `nb` is within the square limit of its axis.
    pub fn square_at(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, nb: u32) -> bool {
        let Some(axis) = g.station_axis.get(&st) else { return true };
        if g.node_neighbors.get(&st).map_or(0, |s| s.len()) == 0 {
            return true;
        }
        let d = p.dir_of(st, nb);
        (d[0] * axis[0] + d[1] * axis[1]).abs() >= self.cos_sq
    }

    /// `drawnEnd(st, sight)`: the end of station `st` a stretch heading for `sight` is drawn leaving by.
    pub fn drawn_end(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, sight: u32) -> i32 {
        let Some(axis) = g.station_axis.get(&st) else { return 0 };
        let d = p.dir_of(st, sight);
        let along = d[0] * axis[0] + d[1] * axis[1];
        if along.abs() >= 0.5 {
            return if along >= 0.0 { 1 } else { -1 };
        }
        let mut partner: i64 = -1;
        let mut best_cos = f64::NEG_INFINITY;
        if let Some(tracks) = g.node_neighbors.get(&st) {
            for &t in tracks.iter() {
                let c = -dot(d, p.dir_of(st, t));
                if c > best_cos {
                    best_cos = c;
                    partner = t as i64;
                }
            }
        }
        if partner >= 0 {
            -g.side_of(st, partner as u32)
        } else if along >= 0.0 {
            1
        } else {
            -1
        }
    }

    /// `sideOnOther(st)`: whether another line comes into `st` nearly square to its axis.
    pub fn side_on_other(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32) -> bool {
        let Some(axis) = g.station_axis.get(&st) else { return false };
        for (li, l) in p.route_line.line_paths.iter().enumerate() {
            if self.own_line == Some(li) {
                continue;
            }
            let Some(i) = l.path.iter().position(|&c| c == st) else { continue };
            let after: Vec<u32> = l.path[i + 1..].to_vec();
            let before: Vec<u32> = l.path[..i].iter().rev().copied().collect();
            for cells in [after, before] {
                if cells.is_empty() {
                    continue;
                }
                let sight = cells.iter().copied().find(|&c| p.cell_meters(st, c) >= 30_000.0).unwrap_or(cells[cells.len() - 1]);
                let d = p.dir_of(st, sight);
                if (d[0] * axis[0] + d[1] * axis[1]).abs() < 0.5 {
                    return true;
                }
            }
        }
        false
    }

    /// `spurAt(st)`: the sight cell of another line's dead-end spur hanging at `st`, or -1.
    pub fn spur_at(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32) -> i64 {
        // Only where the spur's one way on is this line (it is the station's only other track).
        if g.node_neighbors.get(&st).map_or(0, |s| s.len()) != 1 {
            return -1;
        }
        if let Some(tracks) = g.node_neighbors.get(&st) {
            for &t in tracks.iter() {
                let mut prev = st;
                let mut cur = t;
                let mut sight: i64 = -1;
                for _k in 0..64 {
                    if sight < 0 && p.cell_meters(st, cur) >= 15_000.0 {
                        sight = cur as i64;
                    }
                    if p.world.settlement_cells.contains(&cur) {
                        if cur != st
                            && g.node_neighbors.get(&cur).map_or(0, |s| s.len()) == 1
                            && !self.path.contains(&cur)
                        {
                            return if sight >= 0 { sight } else { cur as i64 };
                        }
                        break;
                    }
                    let Some(nbs) = g.node_neighbors.get(&cur) else { break };
                    if nbs.len() != 2 {
                        break;
                    }
                    let Some(nx) = nbs.iter().copied().find(|&x| x != prev) else { break };
                    prev = cur;
                    cur = nx;
                }
            }
        }
        -1
    }

    /// `keepsSpur(st, cellsOut)`: 15 km out, this stretch and a hanging spur stay at least 100° apart.
    pub fn keeps_spur(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, cells_out: &[u32]) -> bool {
        let sp = self.spur_at(p, g, st);
        if sp < 0 {
            return true;
        }
        let mine = cells_out.iter().copied().find(|&c| p.cell_meters(st, c) >= 15_000.0).unwrap_or(cells_out[cells_out.len() - 1]);
        dot(p.dir_of(st, mine), p.dir_of(st, sp as u32)) <= self.spur_way_on_cos
    }

    /// `squareSameEnd(st, nb, end)`.
    pub fn square_same_end(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, nb: u32, end: i32) -> bool {
        self.square_at(p, g, st, nb) && (end == 0 || g.side_of(st, nb) == end)
    }

    /// `ownTracksAt(st)`: one where the line ends there, two where it runs through.
    pub fn own_tracks_at(&self, st: u32) -> usize {
        if st == self.path[0] || st == self.path[self.path.len() - 1] {
            1
        } else {
            2
        }
    }

    /// `twoTrack(st)`: `st` then has just two tracks in all.
    pub fn two_track(&self, g: &PlanarRailGraphState<'_>, st: u32) -> bool {
        g.node_neighbors.get(&st).map_or(0, |s| s.len()) + self.own_tracks_at(st) == 2
    }

    /// `throughOwn(st, nb, other)`.
    pub fn through_own(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, nb: u32, other: i32) -> bool {
        let tr = g.node_neighbors.get(&st);
        let n0 = tr.map_or(0, |s| s.len());
        let o: i64 = if n0 == 0 {
            other as i64
        } else if n0 == 1 && other < 0 {
            *tr.unwrap().iter().next().unwrap() as i64
        } else {
            -1
        };
        o < 0 || -dot(p.dir_of(st, nb), p.dir_of(st, o as u32)) >= self.own_through_cos
    }

    /// `twoTrack(st) ? throughOwn(st, nb, other) : squareAt(st, nb)`: the end test the segment uses.
    pub fn end_fits(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, nb: u32, other: i32) -> bool {
        if self.two_track(g, st) {
            self.through_own(p, g, st, nb, other)
        } else {
            self.square_at(p, g, st, nb)
        }
    }
}

impl<'a> Plan<'a> {
    /// `planSquareEnds(...)`: nothing kept.
    pub fn plan_square_ends(&mut self) {
        self.square_ends = PlanSquareEnds::default();
    }

    /// `squareLine(...)`.
    pub fn square_line<'p>(&self, path: &'p [u32], own_line: Option<usize>) -> SquareLine<'p> {
        SquareLine {
            path,
            own_line,
            cos_sq: det_cos(SQUARE_DEG * DEG_TO_RAD),
            land: self.world.land_comp[path[0] as usize],
            segs: self.world.split_at_stations(path),
            spur_way_on_cos: det_cos(100.0 * DEG_TO_RAD),
            own_through_cos: det_cos(45.0 * DEG_TO_RAD),
        }
    }

    /// `squareEnds(path, g, runOn = true)`. `own_line`: the index in `linePaths` of the line `path`
    /// is (planBuilt passes `linePaths[li].path`: Some(li)), so `sideOnOther` skips it as the TS
    /// skips `l.path === path`.
    pub fn square_ends(&mut self, path: &[u32], own_line: Option<usize>, g: &mut PlanarRailGraphState<'a>, run_on: bool) -> Vec<u32> {
        let line = self.square_line(path, own_line);
        let mut out: Vec<u32> = vec![path[0]];
        for si in 0..line.segs.len() {
            let given = SquareSegmentArgs { path, run_on, line: &line, si };
            self.square_segment(&given, g, &mut out);
        }
        if !all_distinct(&out) {
            out = path.to_vec();
        }
        out
    }
}
