//! One stretch of a line laid again square to the stations at its ends.

use crate::core::Settlement;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_square_ends::SquareLine;
use crate::gen::rail::plan_straighten::call_limit;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use crate::gen::rail::square_path::SquareCtx;
use rustc_hash::FxHashSet;
use std::collections::BTreeMap;

/// The line's path, whether it may run on past its ends, the line, and which stretch.
pub struct SquareSegmentArgs<'s, 'p> {
    pub path: &'p [u32],
    pub run_on: bool,
    pub line: &'s SquareLine<'p>,
    pub si: usize,
}

/// The stretch and its two stations.
pub struct SquareStretch {
    pub seg: Vec<u32>,
    /// `seg.length - 1`.
    pub n: usize,
    pub a: u32,
    pub b: u32,
    /// The cell before `a` on the line as squared so far, or -1.
    pub into_a: i32,
    /// The first cell after `b` on the next stretch, or -1.
    pub after_b: i32,
}

/// What the stretch was drawn leaving by, the places a new way must not pass, and
/// what the way it has costs.
pub struct SquareWatch<'a> {
    pub into_start: i32,
    pub next_after: i32,
    pub own: FxHashSet<u32>,
    pub was_a: i32,
    pub was_b: i32,
    pub watch: Vec<&'a Settlement>,
    pub old_cost: f64,
}

/// The length of the cell path `p`, m.
pub(crate) fn len_of(plan: &Plan<'_>, p: &[u32]) -> f64 {
    p.windows(2).fold(0.0, |m, w| m + plan.world.cell_meters(w[0], w[1]))
}

impl<'a> Plan<'a> {
    /// One stretch of a line, between two of its stations, laid again square to both where a way
    /// within the cost allows; its cells (after the first) go to `out`.
    pub fn square_segment(&mut self, given: &SquareSegmentArgs<'_, '_>, g: &mut PlanarRailGraphState<'a>, out: &mut Vec<u32>) {
        let st = self.square_stretch(given, out);
        let Some((r, for_river_only)) = self.square_way(given, &st, g, out) else {
            out.extend_from_slice(&st.seg[1..]);
            return;
        };
        if given.si == 0 {
            out[0] = r[0];
        }
        out.extend_from_slice(&r[1..]);
        // Laid again to meet its stations along their axes (or to keep off a river): the rule that
        // shapes it, for the report.
        let sa = self.world.settlement_by_cell[&r[0]].id;
        let sb = self.world.settlement_by_cell[&r[r.len() - 1]].id;
        let key = pair_key_of(sa, sb);
        let why = if for_river_only { "laid again to keep off a river" } else { "laid again to meet its stations along their axes" };
        self.report.not_straight.get_or_insert_with(BTreeMap::new).insert(key, why.to_string());
    }

    /// The stretch laid again square to its stations (and whether only to keep off a river), or
    /// None where it stays as it is: its ends are square already, no way within the cost is found,
    /// or the way found wanders, loses a spur or passes a town it should call at.
    fn square_way(&mut self, given: &SquareSegmentArgs<'_, '_>, st: &SquareStretch, g: &mut PlanarRailGraphState<'a>, out: &[u32]) -> Option<(Vec<u32>, bool)> {
        let line = given.line;
        let (a, b, n) = (st.a, st.b, st.n);
        if n < 1 {
            return None;
        }
        let ends_fit = line.end_fits(self, g, a, st.seg[1], st.into_a) && line.end_fits(self, g, b, st.seg[n - 1], st.after_b);
        if (ends_fit && !self.hugs_river(&st.seg)) || line.side_on_other(self, g, a) || line.side_on_other(self, g, b) {
            return None;
        }
        let watch = self.square_watch(given, st, out, g);
        // A stretch through a tunnel the ground price cannot cost is left as it is.
        if !watch.old_cost.is_finite() {
            return None;
        }
        let cx = SquareCtx { given, st, watch: &watch };
        let mut search = self.square_search(&cx, g);
        let seeds = self.square_seeds(&cx, &mut search, g);
        let goals = self.square_goals(&cx, &mut search, g);
        let run = self.square_search_run(&cx, &mut search, &goals, g);
        if run.best_he < 0 {
            return None;
        }
        let r = self.square_path(&cx, &search, &seeds, &run, g);
        // No wandering: a stretch is no longer than 1.35 times the straight line between its
        // stations, unless the way it replaces was longer still; re-routed only to keep off a river
        // (its ends were square), it stays about as long as it was.
        let straight_m = self.world.cell_meters(r[0], r[r.len() - 1]);
        let runs_on = r[0] != st.seg[0] || r[r.len() - 1] != st.seg[n];
        let (len_r, len_seg) = (len_of(self, &r), len_of(self, &st.seg));
        if !runs_on && (len_r > f64::max(1.35 * straight_m, len_seg) || (ends_fit && len_r > 1.1 * len_seg)) {
            return None;
        }
        let back: Vec<u32> = r[..r.len() - 1].iter().rev().copied().collect();
        if !line.keeps_spur(self, g, a, &r[1..]) || !line.keeps_spur(self, g, b, &back) {
            return None;
        }
        let wp = self.args.water_port_ids;
        if watch.watch.iter().any(|x| self.km_to_path(x.lon, x.lat, &r) < call_limit(wp, x)) {
            return None;
        }
        Some((r, ends_fit))
    }

    /// The stretch `given.si` of the line, as squared so far into `out`.
    pub fn square_stretch(&self, given: &SquareSegmentArgs<'_, '_>, out: &[u32]) -> SquareStretch {
        let segs = &given.line.segs;
        let si = given.si;
        let seg = segs[si].clone();
        let n = seg.len() - 1;
        let a = seg[0];
        let b = seg[n];
        let into_a = if out.len() >= 2 { out[out.len() - 2] as i32 } else { -1 };
        let after_b = if si + 1 < segs.len() { segs[si + 1][1] as i32 } else { -1 };
        SquareStretch { seg, n, a, b, into_a, after_b }
    }

    /// What the stretch was drawn leaving by, the cells and towns a new way must keep off, and
    /// what its way costs.
    pub fn square_watch(
        &mut self,
        given: &SquareSegmentArgs<'_, '_>,
        st: &SquareStretch,
        out: &[u32],
        g: &PlanarRailGraphState<'a>,
    ) -> SquareWatch<'a> {
        let line = given.line;
        let segs = &line.segs;
        let si = given.si;
        let (a, b, n) = (st.a, st.b, st.n);
        let seg = &st.seg;
        let mut own: FxHashSet<u32> = out.iter().chain(given.path.iter()).copied().collect();
        for c in seg {
            own.remove(c);
        }
        let into_start = if out.len() >= 2 { out[out.len() - 2] as i32 } else { -1 };
        let next_after = if si + 1 < segs.len() { segs[si + 1][1] as i32 } else { -1 };
        // The end of a station a stretch leaves by is the side it heads for some way out (as drawn).
        let sight_of = |p: &Plan<'_>, st: u32, cells: &[u32]| -> u32 {
            cells.iter().copied().find(|&c| p.world.cell_meters(st, c) >= 30_000.0).unwrap_or(cells[cells.len() - 1])
        };
        let was_a = {
            let s = sight_of(self, a, &seg[1..]);
            line.drawn_end(self, g, a, s)
        };
        let back: Vec<u32> = seg[..n].iter().rev().copied().collect();
        let was_b = {
            let s = sight_of(self, b, &back);
            line.drawn_end(self, g, b, s)
        };
        let reach_km = self.world.cell_meters(a, b) / 1000.0 + RAIL_PLAN_RULES.major_call_km + self.calls.cell_km;
        let watch = self.watch_of(seg, line.land, reach_km);
        let old_cost = self.way_ground_cost(seg, 0, n) + self.river_cost(seg, 0, n);
        SquareWatch { into_start, next_after, own, was_a, was_b, watch, old_cost }
    }
}
