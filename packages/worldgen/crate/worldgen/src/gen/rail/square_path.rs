//! The way found, read back from the search and pulled tight between its square ends.

use std::cmp::Ordering;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_straighten::all_distinct;
use crate::gen::rail::rules::{COS_MAX_RUNNING, COS_MAX_STATION};
use crate::gen::rail::square_search::{SquareSearch, SquareSearchRun};
use crate::gen::rail::square_seeds::SquareSeeds;
use crate::gen::rail::square_segment::{SquareStretch, SquareWatch};
use crate::gen::rail::square_segment::SquareSegmentArgs;
use crate::math::dot;
use rustc_hash::FxHashSet;

/// What a square way is searched and checked with.
pub struct SquareCtx<'c, 'a> {
    pub given: &'c SquareSegmentArgs<'c, 'c>,
    pub st: &'c SquareStretch,
    pub watch: &'c SquareWatch<'a>,
}

impl<'a> Plan<'a> {
    /// Arriving at (or leaving) station `st` from cell `nb` carries on from its one other track, if
    /// it has one, within the station limit and no more bent than by `was`.
    fn sq_carries_on(&self, g: &PlanarRailGraphState<'a>, cos_sq: f64, st: u32, nb: u32, was: u32) -> bool {
        let Some(&t) = g.node_neighbors.get(&st).and_then(|tr| tr.first()) else { return true };
        let o = self.world.dir_of(st, t);
        let through = |c: u32| -> f64 { -dot(self.world.dir_of(st, c), o) };
        through(nb) >= f64::min(cos_sq, f64::max(*COS_MAX_STATION, through(was)))
    }

    /// The way the search found (from `a`, through any seeded prefix, to `b` or a goal's suffix),
    /// pulled tight between its square ends: the way it leaves and the way it comes in stay as found.
    pub fn square_path(&mut self, cx: &SquareCtx<'_, 'a>, search: &SquareSearch, seeds: &SquareSeeds, run: &SquareSearchRun, g: &mut PlanarRailGraphState<'a>) -> Vec<u32> {
        let mesh = &self.args.state.mesh;
        let (a, b) = (cx.st.a, cx.st.b);
        let mut r: Vec<u32> = Vec::new();
        let mut first = run.best_he;
        let mut h = run.best_he;
        while h >= 0 {
            r.push(mesh.cell_neighbor_ids[h as usize]);
            first = h;
            h = self.straighten.sq_prev[h as usize];
        }
        let a_only = [a];
        let pre: &[u32] = seeds.sq_prefix.get(&(first as u32)).map_or(&a_only, |p| p);
        r.extend(pre.iter().rev().copied());
        r.reverse();
        let suffix_len = run.best_suffix.as_ref().map_or(0, |s| s.len());
        if let Some(sfx) = &run.best_suffix {
            r.extend_from_slice(sfx);
        }
        let path = cx.given.path;
        let own_at = |s: u32| -> usize { if s == path[0] || s == path[path.len() - 1] { 1 } else { 2 } };
        let tracks = |s: u32| g.node_neighbors.get(&s).map_or(0, |t| t.len());
        let free_a = pre.len() == 1 && tracks(a) + own_at(a) == 2;
        let free_b = run.best_suffix.is_none() && tracks(b) + own_at(b) == 2;
        let i0 = if free_a { 0 } else { pre.len() };
        let i_last = if free_b { r.len() - 1 } else { r.len() - 2 - suffix_len };
        let tight = self.sq_tighten(cx, search, g, &r, i0, i_last);
        if all_distinct(&tight) {
            tight
        } else {
            r
        }
    }

    /// `r` with its cells from `i0` to `i_last` pulled tight: from each cell, the farthest later one
    /// a straight way reaches within the rules and no dearer than the way it replaces.
    fn sq_tighten(&mut self, cx: &SquareCtx<'_, 'a>, search: &SquareSearch, g: &mut PlanarRailGraphState<'a>, r: &[u32], i0: usize, i_last: usize) -> Vec<u32> {
        let mut tight: Vec<u32> = r[..(i0 + 1).min(r.len())].to_vec();
        let mut i = i0;
        while i < i_last {
            let took = (i + 2..=i_last).rev().find_map(|jj| self.sq_shortcut(cx, search, g, r, &tight, (i, jj)).map(|line| (jj, line)));
            match took {
                Some((jj, line)) => {
                    tight.extend_from_slice(&line[1..]);
                    i = jj;
                }
                None => {
                    i += 1;
                    tight.push(r[i]);
                }
            }
        }
        tight.extend_from_slice(&r[i_last + 1..]);
        tight
    }

    /// The straight way from `r[i]` to `r[jj]`, where it keeps to the rules, crosses no cell already
    /// taken, costs no more than the way it replaces, and keeps the turns at its ends within limits.
    fn sq_shortcut(&mut self, cx: &SquareCtx<'_, 'a>, search: &SquareSearch, g: &mut PlanarRailGraphState<'a>, r: &[u32], tight: &[u32], (i, jj): (usize, usize)) -> Option<Vec<u32>> {
        let line = self.raster_line(r[i], r[jj]).filter(|l| l.len() >= 2)?;
        let used: FxHashSet<u32> = tight.iter().chain(r[jj..].iter()).copied().collect();
        let n = line.len();
        for k in 1..n {
            let he = self.world.half_edge_of(line[k - 1], line[k])?;
            if (k < n - 1 && used.contains(&line[k])) || !self.sq_step_ok(cx, search, g, line[k - 1], line[k], he) {
                return None;
            }
        }
        let lhs = self.straight_ground_cost(r[i], r[jj]) + self.river_cost(&line, 0, n - 1);
        let rhs = self.way_ground_cost(r, i, jj) + self.river_cost(r, i, jj);
        let cos_sq = cx.given.line.cos_sq;
        let at_b = jj == r.len() - 1;
        if !matches!(lhs.partial_cmp(&rhs), Some(Ordering::Less | Ordering::Equal)) || (i == 0 && !self.sq_carries_on(g, cos_sq, cx.st.a, line[1], r[1])) || (at_b && !self.sq_carries_on(g, cos_sq, cx.st.b, line[n - 2], r[r.len() - 2])) {
            return None;
        }
        let prev: Option<i64> = if i == 0 {
            Some(cx.watch.into_start as i64)
        } else {
            (tight.len() >= 2).then(|| tight[tight.len() - 2] as i64)
        };
        let lim = if i == 0 { *COS_MAX_STATION } else { *COS_MAX_RUNNING };
        if prev.is_some_and(|prev| prev >= 0 && dot(self.world.dir_of(prev as u32, r[i]), self.world.dir_of(r[i], line[1])) < lim) {
            return None;
        }
        let after: i64 = if at_b { cx.watch.next_after as i64 } else { r[jj + 1] as i64 };
        let lim = if at_b { *COS_MAX_STATION } else { *COS_MAX_RUNNING };
        if after >= 0 && dot(self.world.dir_of(line[n - 2], r[jj]), self.world.dir_of(r[jj], after as u32)) < lim {
            return None;
        }
        Some(line)
    }
}
