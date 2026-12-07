//! Port of packages/generator/src/rail/services-network.ts.

use super::services::Services;
use super::services_args::RailServicesArgs;
use super::services_geometry::{leaving_direction, line_meters};
use super::services_rules::{
    Stretch, CHORD_RANK_DEG, FACING_SIGHT_KM, HEADING_SIGHT_KM, JUNCTION_RUN_ON_MAX_TURN_DEG, SERVICE_LENGTH_RULES,
    THROUGH_RUNNING_MAX_TURN_DEG,
};
use crate::core::{AdministrativeTier, Settlement};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_acos;
use fmg_js::sort::v8_sort_copy;
use rustc_hash::{FxHashMap, FxHashSet};
use std::f64::consts::PI;

/// JS `a || b` on numbers (comparator chains).
#[inline]
pub fn js_or(a: f64, b: f64) -> f64 {
    if fmg_js::truthy(a) {
        a
    } else {
        b
    }
}

/// The rail routes services are read from (`servicesStart`).
pub struct ServicesStart<'a> {
    pub r: f64,
    pub by_id: FxHashMap<u32, &'a Settlement>,
    pub stretches: Vec<Stretch<'a>>,
}

/// The rail routes services are read from.
pub fn services_start<'a>(args: &RailServicesArgs<'a>) -> ServicesStart<'a> {
    let state = args.state;
    let r = state.meta.planet_radius_meters;
    let mut by_id: FxHashMap<u32, &'a Settlement> = FxHashMap::default();
    for s in &state.settlements {
        by_id.insert(s.id, s);
    }
    let mut stretches = Vec::new();
    for &route in args.rail_routes {
        if route.from_settlement_id == route.to_settlement_id || route.coordinates.len() < 4 {
            continue;
        }
        let (from, to) = (route.from_settlement_id, route.to_settlement_id);
        if from < 0 || to < 0 || !by_id.contains_key(&(from as u32)) || !by_id.contains_key(&(to as u32)) {
            continue;
        }
        let m = match route.length_meters {
            Some(m) => m,
            None => line_meters(&route.coordinates, r),
        };
        stretches.push(Stretch { route, a: from as u32, b: to as u32, km: m / 1000.0 });
    }
    ServicesStart { r, by_id, stretches }
}

/// A track at a station: the way it leaves, as drawn and some way out.
#[derive(Clone, Debug)]
pub struct Leg {
    pub s: usize,
    pub dir: [f64; 2],
    pub far: [f64; 2],
    pub facing: [f64; 2],
}

/// R15 caps of a piece of network.
#[derive(Clone, Copy, Debug)]
pub struct Caps {
    pub stations: f64,
    pub km: f64,
}

/// The network as stretches between stations, and which stretches a train can run through from one
/// to the next (`servicesNetwork`'s state; its closures are methods of [`Services`]).
#[derive(Default)]
pub struct ServicesNetwork {
    pub legs_at: FxHashMap<u32, Vec<Leg>>,
    pub hubs: FxHashSet<u32>,
    pub piece: FxHashMap<u32, u32>,
    pub piece_stations: FxHashMap<u32, f64>,
    pub piece_span: FxHashMap<u32, f64>,
    /// `partner[2s + end]`: the stretch stretch s carries on into at its a (0) or b (1) end, or -1.
    pub partner: Vec<i32>,
}

fn turn_of(x: [f64; 2], y: [f64; 2]) -> f64 {
    180.0 - det_acos(fmg_js::max(-1.0, fmg_js::min(1.0, x[0] * y[0] + x[1] * y[1]))) * (180.0 / PI)
}

impl<'a> Services<'a> {
    #[inline]
    pub fn other_end(&self, i: usize, v: u32) -> u32 {
        let st = &self.start.stretches[i];
        if st.a == v {
            st.b
        } else {
            st.a
        }
    }

    #[inline]
    pub fn legs(&self, v: u32) -> &[Leg] {
        &self.network.legs_at[&v]
    }

    fn leg(&self, v: u32, s: usize) -> &Leg {
        self.legs(v).iter().find(|l| l.s == s).unwrap()
    }

    /// Degrees a line turns carrying on from track `e` into track `f` at `v` as the eye reads it.
    pub fn turn_deg(&self, v: u32, e: usize, f: usize) -> f64 {
        turn_of(self.leg(v, e).far, self.leg(v, f).far)
    }

    /// A triangle's chord: it runs on other lines' track at both ends.
    pub fn is_chord(&self, s: usize) -> bool {
        let r = self.start.stretches[s].route;
        let spans: &[[u32; 2]] = r.shared_spans.as_deref().unwrap_or(&[]);
        let last = (r.coordinates.len() / 2) as i64 - 1;
        spans.iter().any(|&[a, b]| a.min(b) == 0) && spans.iter().any(|&[a, b]| a.max(b) as i64 == last)
    }

    /// Degrees the drawn track turns from `e` into `f` at `v`, as it leaves the station.
    pub fn track_deg(&self, v: u32, e: usize, f: usize) -> f64 {
        turn_of(self.leg(v, e).dir, self.leg(v, f).dir)
    }

    /// Degrees a train turns from track `e` into track `f` at `v`, on the ways the tracks face past the throat.
    pub fn facing_deg(&self, v: u32, e: usize, f: usize) -> f64 {
        turn_of(self.leg(v, e).facing, self.leg(v, f).facing)
    }

    pub fn runs_on(&self, v: u32, e: usize, f: usize) -> bool {
        e != f
            && self.track_deg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG
            && (self.legs(v).len() < 3 || self.facing_deg(v, e, f) <= JUNCTION_RUN_ON_MAX_TURN_DEG)
    }

    /// An end station: no two of its tracks carry on into each other.
    pub fn is_end_station(&self, v: u32) -> bool {
        let legs = self.legs(v);
        for x in legs {
            for y in legs {
                if x.s < y.s && self.runs_on(v, x.s, y.s) {
                    return false;
                }
            }
        }
        true
    }

    /// Whether stretches meet at stations `x` and `y`.
    pub fn joined(&self, x: u32, y: u32) -> bool {
        self.legs(x).iter().any(|l| self.other_end(l.s, x) == y)
    }

    /// Whether direct track `f` out of `v` runs into its triangle's junction where a line from `f`
    /// could only end.
    pub fn dead_ends_beside_chord(&self, v: u32, f: usize) -> bool {
        if self.is_chord(f) {
            return false;
        }
        let j = self.other_end(f, v);
        if !self.legs(v).iter().any(|l| self.is_chord(l.s) && self.joined(j, self.other_end(l.s, v))) {
            return false;
        }
        !self.legs(j).iter().any(|l| l.s != f && self.runs_on(j, f, l.s))
    }

    /// Chord `c` out of `v` is the way on: the direct track beside it dead-ends at the junction.
    pub fn chord_is_way_on(&self, v: u32, c: usize) -> bool {
        self.is_chord(c)
            && self
                .legs(v)
                .iter()
                .any(|l| self.dead_ends_beside_chord(v, l.s) && self.joined(self.other_end(l.s, v), self.other_end(c, v)))
    }

    pub fn pop_of(&self, id: u32) -> f64 {
        fmg_js::max(1.0, self.start.by_id[&id].population)
    }

    /// R15 caps for the piece of network station `id` is on.
    pub fn caps_at(&self, id: u32) -> Caps {
        let p = self.network.piece[&id];
        Caps {
            stations: fmg_js::max(
                SERVICE_LENGTH_RULES.min_stations,
                fmg_js::min(SERVICE_LENGTH_RULES.max_stations, fmg_js::round(2.0 * self.network.piece_stations[&p].sqrt())),
            ),
            km: fmg_js::max(SERVICE_LENGTH_RULES.max_share_of_span * self.network.piece_span.get(&p).copied().unwrap_or(0.0), 0.0),
        }
    }

    #[inline]
    pub fn slot(&self, s: usize, v: u32) -> usize {
        2 * s + if self.start.stretches[s].a == v { 0 } else { 1 }
    }

    #[inline]
    pub fn partner_of(&self, s: usize, v: u32) -> i32 {
        self.network.partner[self.slot(s, v)]
    }

    pub fn pair(&mut self, v: u32, e: usize, f: usize) {
        let se = self.slot(e, v);
        let sf = self.slot(f, v);
        self.network.partner[se] = f as i32;
        self.network.partner[sf] = e as i32;
    }

    pub fn unpair(&mut self, v: u32, e: usize) -> i32 {
        let se = self.slot(e, v);
        let f = self.network.partner[se];
        if f >= 0 {
            let sf = self.slot(f as usize, v);
            self.network.partner[sf] = -1;
        }
        self.network.partner[se] = -1;
        f
    }

    /// `list.sort((x, y) => turnDeg(v, e, x) - turnDeg(v, e, y) || x - y)` (the ranking the parts share).
    pub fn sort_by_turn(&self, v: u32, e: usize, list: &mut [usize]) {
        v8_sort_copy(list, |x, y| js_or(self.turn_deg(v, e, x) - self.turn_deg(v, e, y), x as f64 - y as f64));
    }

    /// `servicesNetwork`: the tracks at each station, hubs, pieces and the pairings (step 1).
    pub fn services_network(&mut self) {
        let ports = self.args.ports;
        let r = self.start.r;
        // ---- The tracks at each station: the way each leaves, as drawn and some way out.
        let mut legs_at: FxHashMap<u32, Vec<Leg>> = FxHashMap::default();
        let mut station_ids: Vec<u32> = Vec::new();
        for (i, st) in self.start.stretches.iter().enumerate() {
            for at in [st.a, st.b] {
                let s = self.start.by_id[&at];
                let c: &[f32] = &st.route.coordinates;
                let leg = Leg {
                    s: i,
                    dir: leaving_direction(c, s.lon, s.lat, 0.5),
                    far: leaving_direction(c, s.lon, s.lat, HEADING_SIGHT_KM),
                    facing: leaving_direction(c, s.lon, s.lat, FACING_SIGHT_KM),
                };
                legs_at
                    .entry(at)
                    .or_insert_with(|| {
                        station_ids.push(at);
                        Vec::new()
                    })
                    .push(leg);
            }
        }
        self.network.legs_at = legs_at;
        v8_sort_copy(&mut station_ids, |x, y| x as f64 - y as f64);
        // Hubs, where a line too long is best cut: junctions, end stations, capitals and the biggest
        // towns (about √n of them), and ports.
        let mut pops: Vec<f64> = station_ids.iter().map(|&id| self.pop_of(id)).collect();
        v8_sort_copy(&mut pops, |x, y| y - x);
        let k = fmg_js::min(pops.len() as f64 - 1.0, fmg_js::max(0.0, fmg_js::round((pops.len() as f64).sqrt()) - 1.0));
        let city_pop = pops[k as usize];
        let mut hubs = FxHashSet::default();
        for &id in &station_ids {
            if self.legs(id).len() != 2
                || self.is_end_station(id)
                || self.start.by_id[&id].administrative_tier == AdministrativeTier::Capital
                || self.pop_of(id) >= city_pop
                || ports.contains(&id)
            {
                hubs.insert(id);
            }
        }
        self.network.hubs = hubs;
        // Each piece of network: its stations and its span, for the caps (R15).
        let mut piece: FxHashMap<u32, u32> = FxHashMap::default();
        for &id in &station_ids {
            if piece.contains_key(&id) {
                continue;
            }
            let mut stack = vec![id];
            piece.insert(id, id);
            while let Some(v) = stack.pop() {
                for l in self.legs(v) {
                    let u = self.other_end(l.s, v);
                    if !piece.contains_key(&u) {
                        piece.insert(u, id);
                        stack.push(u);
                    }
                }
            }
        }
        let mut piece_stations: FxHashMap<u32, f64> = FxHashMap::default();
        let mut piece_span: FxHashMap<u32, f64> = FxHashMap::default();
        for id in &station_ids {
            *piece_stations.entry(piece[id]).or_insert(0.0) += 1.0;
        }
        for &a in &station_ids {
            for &b in &station_ids {
                if b <= a || piece[&a] != piece[&b] {
                    continue;
                }
                let sa = self.start.by_id[&a];
                let sb = self.start.by_id[&b];
                let p = piece[&a];
                let d = haversine_meters(sa.lon, sa.lat, sb.lon, sb.lat, r) / 1000.0;
                let cur = piece_span.get(&p).copied().unwrap_or(0.0);
                piece_span.insert(p, fmg_js::max(cur, d));
            }
        }
        self.network.piece = piece;
        self.network.piece_stations = piece_stations;
        self.network.piece_span = piece_span;
        // ---- 1. Pairings.
        self.network.partner = vec![-1; self.start.stretches.len() * 2];
        for &v in &station_ids {
            let legs: Vec<usize> = self.legs(v).iter().map(|l| l.s).collect();
            let mut pairs: Vec<(f64, usize, usize)> = Vec::new();
            // A triangle's chord is the secondary way (R2): it loses a near tie with the direct
            // track, unless the direct track dead-ends at its triangle's junction.
            let handicap = |x: usize| -> f64 {
                if self.dead_ends_beside_chord(v, x) || (self.is_chord(x) && !self.chord_is_way_on(v, x)) {
                    CHORD_RANK_DEG
                } else {
                    0.0
                }
            };
            let rank = |e: usize, f: usize| -> f64 { self.turn_deg(v, e, f) + fmg_js::max(handicap(e), handicap(f)) };
            for &x in &legs {
                for &y in &legs {
                    if x < y && self.runs_on(v, x, y) && self.turn_deg(v, x, y) <= THROUGH_RUNNING_MAX_TURN_DEG {
                        pairs.push((rank(x, y), x, y));
                    }
                }
            }
            v8_sort_copy(&mut pairs, |p, q| js_or(js_or(p.0 - q.0, p.1 as f64 - q.1 as f64), p.2 as f64 - q.2 as f64));
            // The pairing that carries the most lines on through the station, then the straightest.
            let best: Vec<(f64, usize, usize)> = if pairs.len() <= 12 {
                let mut search = PairSearch { pairs: &pairs, best: Vec::new(), best_turn: f64::INFINITY, used: Vec::new(), chosen: Vec::new() };
                search.search(0, 0.0);
                search.best
            } else {
                pairs
                    .iter()
                    .enumerate()
                    .filter(|&(i, p)| pairs[..i].iter().all(|q| q.1 != p.1 && q.2 != p.2 && q.1 != p.2 && q.2 != p.1))
                    .map(|(_, &p)| p)
                    .collect()
            };
            for (_, e, f) in best {
                self.pair(v, e, f);
            }
        }
    }
}

/// The recursive `search` of the pairing step (its `best`, `bestTurn`, `used`, `chosen`).
struct PairSearch<'p> {
    pairs: &'p [(f64, usize, usize)],
    best: Vec<(f64, usize, usize)>,
    best_turn: f64,
    /// `used` (a Set: membership only).
    used: Vec<usize>,
    chosen: Vec<(f64, usize, usize)>,
}

impl PairSearch<'_> {
    fn search(&mut self, k: usize, turn: f64) {
        if self.chosen.len() > self.best.len() || (self.chosen.len() == self.best.len() && turn < self.best_turn - 1e-9) {
            self.best = self.chosen.clone();
            self.best_turn = turn;
        }
        for i in k..self.pairs.len() {
            let (t, e, f) = self.pairs[i];
            if self.used.contains(&e) || self.used.contains(&f) {
                continue;
            }
            self.used.push(e);
            self.used.push(f);
            self.chosen.push(self.pairs[i]);
            self.search(i + 1, turn + t);
            self.chosen.pop();
            self.used.retain(|&u| u != e && u != f);
        }
    }
}
