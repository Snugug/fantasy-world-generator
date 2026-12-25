//! Routing and laying the trunks' candidates: what a candidate is worth, whether its line may
//! still be laid, and the best one a stage wants laid.

use crate::core::Settlement;
use crate::gen::rail::dry_land::edge_key;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_hours::{LegHours, SPEED_RAIL, STOP_HOURS};
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::plan_seats::find_ro;
use crate::gen::rail::plan_trunks::Candidate;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::report::{RailLineKind, SkippedLine};
use crate::gen::rail::rules::RAIL_PLAN_RULES;

impl<'a> Plan<'a> {
    /// Whether polities p and q border.
    pub fn borders(&self, p: u32, q: u32) -> bool {
        self.trunks.bordering.contains(&(p.min(q), p.max(q)))
    }

    /// Hours saved per kilometre of each candidate of `which`'s line (estimated from its ends
    /// until routed), in the order asked.
    pub fn estimates(&mut self, which: &[usize]) -> Vec<f64> {
        let mut kms: Vec<f64> = Vec::with_capacity(which.len());
        let mut lines: Vec<LegHours> = Vec::with_capacity(which.len());
        for &ci in which {
            let c = &self.trunks.candidates[ci];
            if let Some(path) = &c.path {
                lines.push(self.leg_hours_of(path));
                kms.push(self.world.path_meters(path) / 1000.0);
            } else {
                let km = (1.15 * self.world.dist(c.a, c.b)) / 1000.0;
                lines.push(LegHours { stops: vec![c.a.id, c.b.id], hours: vec![km / SPEED_RAIL + STOP_HOURS] });
                kms.push(km);
            }
        }
        self.hours_saved_each(&lines).into_iter().zip(kms).map(|(saved, km)| saved / km).collect()
    }

    /// Candidate `ci`'s line, routed and within the rules, or None (reported skipped).
    pub fn route_candidate(&mut self, ci: usize) -> Option<Vec<u32>> {
        let c = &self.trunks.candidates[ci];
        let (a, b, score) = (c.a, c.b, c.score);
        let opts = RouteLineOpts::default();
        let res = self.route_line_banded(&[a, b], &opts);
        let Some(mut path) = res.path else {
            self.report.skipped.push(SkippedLine { target_id: b.id, why: format!("line {}–{}: {}", a.name, b.name, res.why), score });
            return None;
        };
        let mut why = self.rules_hold(&path, true, true);
        if !why.is_empty() && self.runs_on_track(&path) {
            // A junction is a way a line may take, never the reason it is lost: routed again on track of its own.
            self.legs.junctions_allowed = false;
            let plain = self.route_line_banded(&[a, b], &opts);
            self.legs.junctions_allowed = true;
            if let Some(pp) = plain.path {
                if self.rules_hold(&pp, true, true).is_empty() {
                    path = pp;
                    why = String::new();
                }
            }
        }
        if !why.is_empty() {
            self.report.skipped.push(SkippedLine { target_id: b.id, why: format!("line {}–{}: {}", a.name, b.name, why), score });
            return None;
        }
        Some(path)
    }

    /// Whether `p` runs over track already laid.
    fn runs_on_track(&self, p: &[u32]) -> bool {
        let edges = &self.world.rail_graph.edges;
        p.windows(2).any(|w| edges.contains(&edge_key(w[0], w[1])))
    }

    /// Lays `path` as a line of `kind` (a seat's own where `seat` is given).
    pub fn lay_line(&mut self, path: Vec<u32>, kind: RailLineKind, seat: Option<u32>) {
        let lh = self.leg_hours_of(&path);
        self.lay_planned(path.clone(), kind);
        let origin_ends = if lh.stops.len() >= 2 { Some(pair_key_of(lh.stops[0], lh.stops[lh.stops.len() - 1])) } else { None };
        let land = self.world.land_comp[path[0] as usize];
        self.push_line_path(path, kind, kind == RailLineKind::Main, land, seat, origin_ends);
        self.take_line(&lh.stops, &lh.hours);
        self.trunks.gen += 1;
    }

    /// Whether the path may still be laid on the network as it stands.
    pub fn still_free(&mut self, path: &[u32]) -> bool {
        for k in 1..path.len() {
            let u = path[k - 1];
            let v = path[k];
            let g = &self.world.rail_graph;
            let station = |c: &u32| self.world.settlement_cells.contains(c);
            // Track already laid that the path runs on is no obstacle.
            if g.edges.contains(&edge_key(u, v)) {
                // Where the path leaves (or joins) that track, the junction cell must still be a plain one.
                let leaves = k + 1 < path.len() && !g.edges.contains(&edge_key(v, path[k + 1])) && !station(&v);
                let joins = k >= 2 && !g.edges.contains(&edge_key(path[k - 2], u)) && !station(&u);
                if (leaves && g.node_neighbors[&v].len() != 2) || (joins && g.node_neighbors[&u].len() != 2) {
                    return false;
                }
                continue;
            }
            let he = self.world.half_edge_of(u, v);
            if he.is_none_or(|he| self.world.rail_graph.would_cross_existing(he, u, v)) {
                return false;
            }
            let g = &self.world.rail_graph;
            let on_track_next = k < path.len() - 1 && g.edges.contains(&edge_key(v, path[k + 1]));
            if k < path.len() - 1 && g.has_node(v) && !self.world.settlement_cells.contains(&v) && !on_track_next {
                return false;
            }
        }
        true
    }

    /// Lays the best candidate still unlaid that `want` accepts, routed and within the rules
    /// (a crowding line only as a link). Returns whether one was laid.
    pub fn lay_best_where(&mut self, want: impl Fn(&Plan<'a>, &Candidate<'a>) -> bool, kind: RailLineKind, seat: Option<u32>) -> bool {
        let mut list: Vec<(usize, f64)> = Vec::new();
        for (i, c) in self.trunks.candidates.iter().enumerate() {
            if !c.dead && (kind == RailLineKind::Link || !self.args.crowding_lines.contains(&pair_key_of(c.a.id, c.b.id))) && want(self, c) {
                list.push((i, 0.0));
            }
        }
        let which: Vec<usize> = list.iter().map(|e| e.0).collect();
        for (e, score) in list.iter_mut().zip(self.estimates(&which)) {
            e.1 = score;
        }
        list.sort_unstable_by(|p, q| q.1.total_cmp(&p.1).then(p.0.cmp(&q.0)));
        for &(ci, _) in &list {
            let taken = self.trunks.candidates[ci].path.take();
            let cached = taken.filter(|p| self.still_free(p));
            let path = match cached {
                Some(p) => Some(p),
                None => self.route_candidate(ci),
            };
            let Some(path) = path else {
                self.trunks.candidates[ci].dead = true;
                continue;
            };
            if !self.rules_hold(&path, true, true).is_empty() {
                continue;
            }
            self.lay_line(path, kind, seat);
            self.trunks.candidates[ci].dead = true;
            return true;
        }
        false
    }

    /// Whether a candidate joins the network (a piece with a capital), or is a bulk exporter's own
    /// short line to the water.
    pub fn joins_network(&self, c: &Candidate<'a>) -> bool {
        let parent = &self.world.parent;
        let (a, b) = (c.a, c.b);
        let (ra, rb) = (find_ro(parent, a.id), find_ro(parent, b.id));
        if self.world.capitals.iter().any(|x| {
            self.world.stations.contains(&x.id) && {
                let r = find_ro(parent, x.id);
                r == ra || r == rb
            }
        }) {
            return true;
        }
        // A lone bulk-to-port line stands as a single two-end line without a capital.
        if self.world.stations.contains(&a.id) || self.world.stations.contains(&b.id) {
            return false;
        }
        let bulk_to_port = |x: &Settlement, y: &Settlement| self.calls.bulk_ids.contains(&x.id) && self.args.water_port_ids.contains(&y.id);
        (bulk_to_port(a, b) || bulk_to_port(b, a)) && self.world.dist(a, b) <= RAIL_PLAN_RULES.max_lone_bulk_km * 1000.0
    }
}
