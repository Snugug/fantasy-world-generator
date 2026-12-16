//! Port of packages/generator/src/rail/square-path.ts.
//!
//! The way found, read back from the search and pulled tight between its square ends.

use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::math::dot;
use crate::gen::rail::plan_straighten::all_distinct;
use crate::gen::rail::rules::{COS_MAX_RUNNING, COS_MAX_STATION};
use crate::gen::rail::square_search::{SquareSearch, SquareSearchRun};
use crate::gen::rail::square_seeds::SquareSeeds;
use crate::gen::rail::square_segment::{SquareStretch, SquareWatch};
use crate::gen::rail::square_segment_args::SquareSegmentArgs;
use rustc_hash::FxHashSet;

/// `squarePath`'s result.
pub struct SquarePath {
    pub r: Vec<u32>,
}

impl<'a> Plan<'a> {
    /// `carriesOn(st, nb, was)`: arriving at (or leaving) station `st` from cell `nb` carries on from
    /// its one other track, if it has one, within the station limit and no more bent than `was`.
    fn sq_carries_on(&self, g: &PlanarRailGraphState<'a>, cos_sq: f64, st: u32, nb: u32, was: u32) -> bool {
        let Some(tr) = g.node_neighbors.get(&st) else { return true };
        if tr.is_empty() {
            return true;
        }
        let o = self.world.dir_of(st, *tr.iter().next().unwrap());
        let through = |c: u32| -> f64 { -dot(self.world.dir_of(st, c), o) };
        through(nb) >= f64::min(cos_sq, f64::max(*COS_MAX_STATION, through(was)))
    }

    /// `squarePath(...)`.
    #[allow(clippy::too_many_arguments)]
    pub fn square_path(
        &mut self,
        given: &SquareSegmentArgs<'_, '_>,
        st: &SquareStretch,
        watch: &SquareWatch<'a>,
        search: &SquareSearch,
        seeds: &SquareSeeds,
        run: &SquareSearchRun,
        g: &mut PlanarRailGraphState<'a>,
    ) -> SquarePath {
        let state = self.args.state;
        let mesh = &state.mesh;
        let path = given.path;
        let cos_sq = given.line.cos_sq;
        let (a, b) = (st.a, st.b);
        let mut r: Vec<u32> = Vec::new();
        let mut first = run.best_he;
        let mut h = run.best_he;
        while h >= 0 {
            r.push(mesh.cell_neighbor_ids[h as usize]);
            first = h;
            h = self.straighten.sq_prev[h as usize];
        }
        let a_only = [a];
        let pre: &[u32] = match seeds.sq_prefix.get(&(first as u32)) {
            Some(p) => p,
            None => &a_only,
        };
        r.extend(pre.iter().rev().copied());
        r.reverse();
        if let Some(sfx) = &run.best_suffix {
            r.extend_from_slice(sfx);
        }
        // Pulled tight between its square ends (the way it leaves and the way it comes in stay as found).
        {
            let own_at = |s: u32| -> usize {
                if s == path[0] || s == path[path.len() - 1] {
                    1
                } else {
                    2
                }
            };
            let free_a = pre.len() == 1 && g.node_neighbors.get(&a).map_or(0, |s| s.len()) + own_at(a) == 2;
            let free_b = run.best_suffix.is_none() && g.node_neighbors.get(&b).map_or(0, |s| s.len()) + own_at(b) == 2;
            let i0: usize = if free_a { 0 } else { pre.len() };
            let i_last: usize = if free_b {
                r.len() - 1
            } else {
                r.len() - 2 - run.best_suffix.as_ref().map_or(0, |s| s.len())
            };
            let mut tight: Vec<u32> = r[..(i0 + 1).min(r.len())].to_vec();
            let mut i = i0;
            while i < i_last {
                let mut took = false;
                let mut j = i_last;
                while j > i + 1 {
                    let jj = j;
                    j -= 1;
                    let Some(line) = self.raster_line(r[i], r[jj]) else { continue };
                    if line.len() < 2 {
                        continue;
                    }
                    let used: FxHashSet<u32> = tight.iter().chain(r[jj..].iter()).copied().collect();
                    let mut ok = true;
                    let mut k = 1;
                    while k < line.len() && ok {
                        let he = self.world.half_edge_of(line[k - 1], line[k]);
                        if he.is_none()
                            || (k < line.len() - 1 && used.contains(&line[k]))
                            || !self.sq_step_ok(given, st, watch, search, g, line[k - 1], line[k], he.unwrap())
                        {
                            ok = false;
                        }
                        k += 1;
                    }
                    if !ok {
                        continue;
                    }
                    let lhs = self.straight_ground_cost(r[i], r[jj]) + self.river_cost(&line, 0, line.len() - 1);
                    let rhs = self.way_ground_cost(&r, i, jj) + self.river_cost(&r, i, jj);
                    if !(lhs <= rhs) {
                        continue;
                    }
                    if i == 0 && !self.sq_carries_on(g, cos_sq, a, line[1], r[1]) {
                        continue;
                    }
                    if jj == r.len() - 1 && !self.sq_carries_on(g, cos_sq, b, line[line.len() - 2], r[r.len() - 2]) {
                        continue;
                    }
                    let prev: Option<i64> = if i == 0 {
                        Some(watch.into_start as i64)
                    } else if tight.len() >= 2 {
                        Some(tight[tight.len() - 2] as i64)
                    } else {
                        None
                    };
                    if let Some(prev) = prev {
                        let lim = if i == 0 { *COS_MAX_STATION } else { *COS_MAX_RUNNING };
                        if prev >= 0 && dot(self.world.dir_of(prev as u32, r[i]), self.world.dir_of(r[i], line[1])) < lim {
                            continue;
                        }
                    }
                    let after: i64 = if jj == r.len() - 1 { watch.next_after as i64 } else { r[jj + 1] as i64 };
                    let lim = if jj == r.len() - 1 { *COS_MAX_STATION } else { *COS_MAX_RUNNING };
                    if after >= 0 && dot(self.world.dir_of(line[line.len() - 2], r[jj]), self.world.dir_of(r[jj], after as u32)) < lim {
                        continue;
                    }
                    tight.extend_from_slice(&line[1..]);
                    i = jj;
                    took = true;
                    break;
                }
                if !took {
                    i += 1;
                    tight.push(r[i]);
                }
            }
            tight.extend_from_slice(&r[i_last + 1..]);
            if all_distinct(&tight) {
                r = tight;
            }
        }
        SquarePath { r }
    }
}
