//! Seats called at by a stretch passing them: the stretch laid again through the seat, or, where
//! that was barred, a line through the seat beside it.

use std::cmp::Ordering;
use std::f64::consts::PI;

use rustc_hash::FxHashSet;

use crate::core::Settlement;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::larger_first;
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::replan_state::LateBan;
use crate::gen::rail::report::{RailLineKind, SeatCall};
use crate::gen::rail::rules::{RAIL_PLAN_RULES, SEAT_CALL_SHARE};
use crate::gen::rail::services_rules::THROUGH_RUNNING_MAX_TURN_DEG;
use crate::math::dot;

/// A stretch of line `li` between stations `a` (at `ia`) and `b` (at `ib`) a seat may be called at from.
struct SeatOption<'a> {
    li: usize,
    ia: usize,
    ib: usize,
    a: &'a Settlement,
    b: &'a Settlement,
    /// The extra metres the call adds.
    extra: f64,
    /// Laid beside the stretch rather than through it.
    beside: bool,
}

impl<'a> Plan<'a> {
    /// Each major or first-joined seat no line calls at gets a call from the stretch passing it, if one fits.
    pub(crate) fn call_at_passed_seats(&mut self, pinned: &[&'a [u32]]) {
        let mut on_lines: FxHashSet<u32> = FxHashSet::default();
        for l in &self.route_line.line_paths {
            on_lines.extend(self.stations_of_path(&l.path));
        }
        for m in self.passed_seats(&on_lines) {
            for o in self.seat_options(m) {
                if self.call_at_seat(m, &o, &mut on_lines, pinned) {
                    break;
                }
            }
        }
    }

    /// Seats on no line that should have one, largest first.
    fn passed_seats(&self, on_lines: &FxHashSet<u32>) -> Vec<&'a Settlement> {
        let mut seats: Vec<&'a Settlement> = self
            .world
            .stationable
            .iter()
            .copied()
            .filter(|x| {
                !on_lines.contains(&x.cell_id)
                    && !self.args.no_home_seat(x.id)
                    && (self.args.seat_first(x.id) || self.branches.major_places.iter().any(|m| std::ptr::eq(*m, *x)))
                    && self.legs.lands.contains(&self.world.land_comp[x.cell_id as usize])
            })
            .collect();
        seats.sort_unstable_by(larger_first);
        seats
    }

    /// The stretches between consecutive stations of a line that pass near enough to call at `m`, cheapest first.
    fn seat_options(&self, m: &'a Settlement) -> Vec<SeatOption<'a>> {
        let far = RAIL_PLAN_RULES.far_km * 1000.0;
        let w = &self.world;
        let mut options: Vec<SeatOption<'a>> = Vec::new();
        for (li, l) in self.route_line.line_paths.iter().enumerate() {
            let mut prev: Option<usize> = None;
            for k in 0..l.path.len() {
                if !w.settlement_cells.contains(&l.path[k]) {
                    continue;
                }
                if let Some(ia) = prev {
                    let a = w.settlement_by_cell[&l.path[ia]];
                    let b = w.settlement_by_cell[&l.path[k]];
                    let ab = w.dist(a, b);
                    let via = w.dist(a, m) + w.dist(m, b);
                    let (lo, hi) = (a.id.min(b.id), a.id.max(b.id));
                    if w.land_comp[a.cell_id as usize] == w.land_comp[m.cell_id as usize]
                        && w.dist(a, m) <= far
                        && w.dist(m, b) <= far
                        && via <= SEAT_CALL_SHARE * ab
                        && !self.args.late_ban(LateBan::Beside(m.id, lo, hi))
                    {
                        // Laid again through the seat; where that was barred, a line through the seat beside it.
                        let beside = self.args.late_ban(LateBan::Call(m.id, lo, hi));
                        options.push(SeatOption { li, ia, ib: k, a, b, extra: via - ab, beside });
                    }
                }
                prev = Some(k);
            }
        }
        let cheaper = |x: &SeatOption<'a>, y: &SeatOption<'a>| x.extra.total_cmp(&y.extra).then(x.a.id.cmp(&y.a.id)).then(x.b.id.cmp(&y.b.id));
        let tries = RAIL_PLAN_RULES.join_tries as usize;
        if options.len() > tries {
            options.select_nth_unstable_by(tries, cheaper);
            options.truncate(tries);
        }
        options.sort_unstable_by(cheaper);
        options
    }

    /// The network for option `o`'s call: every line (beside), or line `o.li` cut either side of the stretch.
    fn seat_call_graph(&self, o: &SeatOption<'a>, before: &[u32], after: &[u32], pinned: &[&'a [u32]]) -> PlanarRailGraphState<'a> {
        let mut g = self.new_rail_graph();
        for p in pinned {
            g.add_path(p);
        }
        let lines = self.route_line.line_paths.iter().enumerate().filter(|&(k, _)| o.beside || k != o.li).map(|(_, l)| &l.path[..]);
        let cut: &[&[u32]] = if o.beside { &[] } else { &[before, after] };
        for p in lines.chain(cut.iter().copied()) {
            if p.len() >= 2 {
                self.add_line_to(&mut g, p);
            }
        }
        self.copy_layouts_into(&mut g, &[]);
        g
    }

    /// Calls at seat `m` from option `o`, if a line through it fits; returns whether it did.
    fn call_at_seat(&mut self, m: &'a Settlement, o: &SeatOption<'a>, on_lines: &mut FxHashSet<u32>, pinned: &[&'a [u32]]) -> bool {
        let line_path = self.route_line.line_paths[o.li].path.clone();
        let before = &line_path[..=o.ia];
        let after = &line_path[o.ib..];
        let g = self.seat_call_graph(o, before, after, pinned);
        let held = std::mem::replace(&mut self.world.rail_graph, g);
        let clear: Vec<u32> =
            on_lines.iter().map(|c| self.world.settlement_by_cell[c].id).filter(|&id| id != o.a.id && id != o.b.id).collect();
        let r = self.route_line_banded(&[o.a, m, o.b], &RouteLineOpts { clear: Some(&clear), fixed: Some(&[m.id]), ..Default::default() });
        let mut g = std::mem::replace(&mut self.world.rail_graph, held);
        let Some(p) = r.path.filter(|p| self.seat_call_fits(m, o, p, &line_path)) else {
            self.spare_graph(g);
            return false;
        };
        let forward: Vec<u32> = if p[0] == o.a.cell_id { p } else { p.into_iter().rev().collect() };
        if o.beside {
            self.push_line_path(forward.clone(), RailLineKind::Late, false, self.world.land_comp[m.cell_id as usize], Some(m.id), None);
        } else {
            let mut np: Vec<u32> = before[..before.len() - 1].to_vec();
            np.extend_from_slice(&forward);
            np.extend_from_slice(&after[1..]);
            self.route_line.line_paths[o.li].path = np;
        }
        g.add_path(&forward);
        g.mark_station(m.cell_id);
        g.settle_axis(m.cell_id);
        let before = std::mem::replace(&mut self.world.rail_graph, g);
        self.spare_graph(before);
        self.world.stations.insert(m.id);
        on_lines.insert(m.cell_id);
        if !o.beside {
            self.report.seat_calls.get_or_insert_with(Vec::new).push(SeatCall { seat_id: m.id, station_ids: vec![o.a.id, m.id, o.b.id] });
        }
        true
    }

    /// Whether `p` calls at `m` alone between the stretch's ends, no longer than the share the call
    /// may add, through the seat without turning back (and beside, closing no short ring).
    fn seat_call_fits(&self, m: &'a Settlement, o: &SeatOption<'a>, p: &[u32], line_path: &[u32]) -> bool {
        let stop_ids: Vec<u32> = self.stops_on(p).iter().map(|x| x.id).collect();
        if stop_ids.len() != 3 || stop_ids[1] != m.id {
            return false;
        }
        let stretch_m = self.world.path_meters(&line_path[o.ia..=o.ib]);
        if self.world.path_meters(p) > SEAT_CALL_SHARE * stretch_m {
            return false;
        }
        // Beside the stretch, the ring it closes is no shorter than any ring may be.
        if o.beside && self.world.path_meters(p) + stretch_m < RAIL_PLAN_RULES.min_ring_km * 1000.0 {
            return false;
        }
        let Some(im) = p.iter().position(|&c| c == m.cell_id).filter(|&i| i > 0 && i < p.len() - 1) else { return false };
        let carry = -f64::cos((THROUGH_RUNNING_MAX_TURN_DEG * PI) / 180.0);
        dot(self.world.dir_of(m.cell_id, p[im - 1]), self.world.dir_of(m.cell_id, p[im + 1])).partial_cmp(&carry) != Some(Ordering::Greater)
    }
}
