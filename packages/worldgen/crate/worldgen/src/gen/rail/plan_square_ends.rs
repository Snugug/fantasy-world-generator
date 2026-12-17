//! A line squared up to the stations it ends at and runs through. What squaring a line reads
//! is the plan and the caller's graph `g` only, so the tests are methods of [`SquareLine`] taking both.

use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_straighten::{all_distinct, SQUARE_DEG};
use crate::gen::rail::rules::DEG_TO_RAD;
use crate::gen::rail::square_segment_args::SquareSegmentArgs;
use crate::math::dot;

/// What squaring one line reads at its stations.
pub struct SquareLine<'p> {
    pub path: &'p [u32],
    /// Index in `line_paths` of the line whose path this is, if it is one.
    pub own_line: Option<usize>,
    pub cos_sq: f64,
    pub land: i32,
    pub segs: Vec<Vec<u32>>,
    /// A re-route keeps a hanging spur's way on: they part by at least this cosine.
    pub spur_way_on_cos: f64,
    /// A line runs through a station on its own track within this cosine.
    pub own_through_cos: f64,
}

/// The number of tracks at `st` on `g`.
fn tracks_at(g: &PlanarRailGraphState<'_>, st: u32) -> usize {
    g.node_neighbors.get(&st).map_or(0, |s| s.len())
}

/// The first of `cells` at least `meters` from `st`, else the last of them.
fn sight_of(p: &Plan<'_>, st: u32, cells: impl Iterator<Item = u32>, meters: f64) -> Option<u32> {
    let mut last = None;
    for c in cells {
        if p.world.cell_meters(st, c) >= meters {
            return Some(c);
        }
        last = Some(c);
    }
    last
}

impl SquareLine<'_> {
    /// Whether leaving station `st` to cell `nb` is within the square limit of its axis.
    pub fn square_at(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, nb: u32) -> bool {
        let Some(axis) = g.station_axis.get(&st) else { return true };
        tracks_at(g, st) == 0 || dot(p.world.dir_of(st, nb), *axis).abs() >= self.cos_sq
    }

    /// The end of station `st` a stretch heading for `sight` is drawn leaving by.
    pub fn drawn_end(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, sight: u32) -> i32 {
        let Some(axis) = g.station_axis.get(&st) else { return 0 };
        let d = p.world.dir_of(st, sight);
        let along = dot(d, *axis);
        if along.abs() >= 0.5 {
            return if along >= 0.0 { 1 } else { -1 };
        }
        // The track it runs on from: the one most nearly straight ahead.
        let mut partner: Option<u32> = None;
        let mut best_cos = f64::NEG_INFINITY;
        for &t in g.node_neighbors.get(&st).into_iter().flatten() {
            let c = -dot(d, p.world.dir_of(st, t));
            if c > best_cos {
                best_cos = c;
                partner = Some(t);
            }
        }
        match partner {
            Some(t) => -g.side_of(st, t),
            None if along >= 0.0 => 1,
            None => -1,
        }
    }

    /// Whether another line comes into `st` nearly square to its axis.
    pub fn side_on_other(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32) -> bool {
        let Some(axis) = g.station_axis.get(&st) else { return false };
        for (li, l) in p.route_line.line_paths.iter().enumerate() {
            if self.own_line == Some(li) {
                continue;
            }
            let Some(i) = l.path.iter().position(|&c| c == st) else { continue };
            let after = sight_of(p, st, l.path[i + 1..].iter().copied(), 30_000.0);
            let before = sight_of(p, st, l.path[..i].iter().rev().copied(), 30_000.0);
            if [after, before].into_iter().flatten().any(|sight| dot(p.world.dir_of(st, sight), *axis).abs() < 0.5) {
                return true;
            }
        }
        false
    }

    /// The sight cell of another line's dead-end spur hanging at `st`.
    pub fn spur_at(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32) -> Option<u32> {
        // Only where the spur's one way on is this line (it is the station's only other track).
        let tracks = g.node_neighbors.get(&st).filter(|s| s.len() == 1)?;
        let (mut prev, mut cur) = (st, *tracks.iter().next()?);
        let mut sight: Option<u32> = None;
        for _k in 0..64 {
            if sight.is_none() && p.world.cell_meters(st, cur) >= 15_000.0 {
                sight = Some(cur);
            }
            if p.world.settlement_cells.contains(&cur) {
                let spur_end = cur != st && tracks_at(g, cur) == 1 && !self.path.contains(&cur);
                return spur_end.then_some(sight.unwrap_or(cur));
            }
            let nbs = g.node_neighbors.get(&cur).filter(|n| n.len() == 2)?;
            let nx = nbs.iter().copied().find(|&x| x != prev)?;
            (prev, cur) = (cur, nx);
        }
        None
    }

    /// Whether, 15 km out, this stretch (`cells_out` from `st`) and a hanging spur stay at least 100° apart.
    pub fn keeps_spur(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, cells_out: &[u32]) -> bool {
        let Some(sp) = self.spur_at(p, g, st) else { return true };
        let mine = sight_of(p, st, cells_out.iter().copied(), 15_000.0).unwrap();
        dot(p.world.dir_of(st, mine), p.world.dir_of(st, sp)) <= self.spur_way_on_cos
    }

    /// Square at `st` toward `nb`, leaving by its end `end` (0: either).
    pub fn square_same_end(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, nb: u32, end: i32) -> bool {
        self.square_at(p, g, st, nb) && (end == 0 || g.side_of(st, nb) == end)
    }

    /// The line's own tracks at `st`: one where it ends there, two where it runs through.
    pub fn own_tracks_at(&self, st: u32) -> usize {
        if st == self.path[0] || st == self.path[self.path.len() - 1] {
            1
        } else {
            2
        }
    }

    /// Whether `st` then has just two tracks in all.
    pub fn two_track(&self, g: &PlanarRailGraphState<'_>, st: u32) -> bool {
        tracks_at(g, st) + self.own_tracks_at(st) == 2
    }

    /// Whether a train runs straight through `st` from `nb` onto the other track there (or onto
    /// `other`, the line's own cell beyond, when `st` has no track; -1: none).
    pub fn through_own(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, nb: u32, other: i32) -> bool {
        let tr = g.node_neighbors.get(&st);
        let o: Option<u32> = match tr.map_or(0, |s| s.len()) {
            0 => u32::try_from(other).ok(),
            1 if other < 0 => tr.and_then(|s| s.iter().next().copied()),
            _ => None,
        };
        o.is_none_or(|o| -dot(p.world.dir_of(st, nb), p.world.dir_of(st, o)) >= self.own_through_cos)
    }

    /// The end test a segment uses: through-running where `st` has two tracks, else square.
    pub fn end_fits(&self, p: &Plan<'_>, g: &PlanarRailGraphState<'_>, st: u32, nb: u32, other: i32) -> bool {
        if self.two_track(g, st) {
            self.through_own(p, g, st, nb, other)
        } else {
            self.square_at(p, g, st, nb)
        }
    }
}

impl<'a> Plan<'a> {
    /// What squaring the line `path` reads (`own_line`: its index in `line_paths`, if it is one).
    pub fn square_line<'p>(&self, path: &'p [u32], own_line: Option<usize>) -> SquareLine<'p> {
        SquareLine {
            path,
            own_line,
            cos_sq: f64::cos(SQUARE_DEG * DEG_TO_RAD),
            land: self.world.land_comp[path[0] as usize],
            segs: self.world.split_at_stations(path),
            spur_way_on_cos: f64::cos(100.0 * DEG_TO_RAD),
            own_through_cos: f64::cos(45.0 * DEG_TO_RAD),
        }
    }

    /// `path` squared up to its stations on `g`, segment by segment (unchanged if that would visit
    /// a cell twice). `own_line`: the index in `line_paths` of the line `path` is, skipped when
    /// reading the other lines.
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
