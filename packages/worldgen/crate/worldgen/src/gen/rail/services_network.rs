//! What the services read of the network at a station, and the pairing of its tracks (step 1).

use super::services::{Caps, Leg, Services};
use super::services_geometry::turn_between;
use super::services_rules::{CHORD_RANK_DEG, JUNCTION_RUN_ON_MAX_TURN_DEG, THROUGH_RUNNING_MAX_TURN_DEG};

/// A possible pairing at a station: its rank (degrees) and the two tracks.
type Pairing = (f64, usize, usize);

impl Services<'_> {
    #[inline]
    pub fn other_end(&self, i: usize, v: u32) -> u32 {
        let st = &self.stretches[i];
        if st.a == v { st.b } else { st.a }
    }

    #[inline]
    pub fn legs(&self, v: u32) -> &[Leg] {
        &self.legs_at[&v]
    }

    fn leg(&self, v: u32, s: usize) -> &Leg {
        self.legs(v).iter().find(|l| l.s == s).unwrap()
    }

    /// Degrees a line turns carrying on from track `e` into track `f` at `v` as the eye reads it.
    pub fn turn_deg(&self, v: u32, e: usize, f: usize) -> f64 {
        turn_between(self.leg(v, e).far, self.leg(v, f).far)
    }

    /// Degrees the drawn track turns from `e` into `f` at `v`, as it leaves the station.
    pub fn track_deg(&self, v: u32, e: usize, f: usize) -> f64 {
        turn_between(self.leg(v, e).dir, self.leg(v, f).dir)
    }

    /// Degrees a train turns from track `e` into track `f` at `v`, on the ways the tracks face past the throat.
    fn facing_deg(&self, v: u32, e: usize, f: usize) -> f64 {
        turn_between(self.leg(v, e).facing, self.leg(v, f).facing)
    }

    /// A triangle's chord: it runs on other lines' track at both ends.
    pub fn is_chord(&self, s: usize) -> bool {
        let r = self.stretches[s].route;
        let spans: &[[u32; 2]] = r.shared_spans.as_deref().unwrap_or(&[]);
        let last = (r.coordinates.len() / 2) as i64 - 1;
        spans.iter().any(|&[a, b]| a.min(b) == 0) && spans.iter().any(|&[a, b]| a.max(b) as i64 == last)
    }

    /// Whether a train can run on from track `e` into track `f` at `v`.
    pub fn runs_on(&self, v: u32, e: usize, f: usize) -> bool {
        e != f
            && self.track_deg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG
            && (self.legs(v).len() < 3 || self.facing_deg(v, e, f) <= JUNCTION_RUN_ON_MAX_TURN_DEG)
    }

    /// [`Self::runs_on`], the line turning at most `max_turn` degrees.
    pub fn runs_on_within(&self, v: u32, e: usize, f: usize, max_turn: f64) -> bool {
        self.runs_on(v, e, f) && self.turn_deg(v, e, f) <= max_turn
    }

    /// The drawn track carries on from `e` into `f` at `v`, the line turning at most `max_turn` degrees.
    pub fn carries_on(&self, v: u32, e: usize, f: usize, max_turn: f64) -> bool {
        self.track_deg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG && self.turn_deg(v, e, f) <= max_turn
    }

    /// An end station: no two of its tracks carry on into each other.
    pub fn is_end_station(&self, v: u32) -> bool {
        let legs = self.legs(v);
        !legs.iter().any(|x| legs.iter().any(|y| x.s < y.s && self.runs_on(v, x.s, y.s)))
    }

    /// Whether stretches meet at stations `x` and `y`.
    fn joined(&self, x: u32, y: u32) -> bool {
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
        f64::max(1.0, self.by_id[&id].population)
    }

    /// R15 caps for the piece of network station `id` is on.
    pub fn caps_at(&self, id: u32) -> Caps {
        self.caps[&id]
    }

    #[inline]
    fn slot(&self, s: usize, v: u32) -> usize {
        2 * s + usize::from(self.stretches[s].a != v)
    }

    /// The stretch `s` carries on into at station `v`.
    #[inline]
    pub fn partner_of(&self, s: usize, v: u32) -> Option<usize> {
        self.partner[self.slot(s, v)]
    }

    pub fn pair(&mut self, v: u32, e: usize, f: usize) {
        let (se, sf) = (self.slot(e, v), self.slot(f, v));
        self.partner[se] = Some(f);
        self.partner[sf] = Some(e);
    }

    /// Unpairs `e` at `v`, giving the stretch it was paired with.
    pub fn unpair(&mut self, v: u32, e: usize) -> Option<usize> {
        let se = self.slot(e, v);
        let f = self.partner[se].take();
        if let Some(f) = f {
            let sf = self.slot(f, v);
            self.partner[sf] = None;
        }
        f
    }

    /// The tracks at `v` other than `e` that `keep` keeps, the one the line turns least into first.
    pub fn ways_on(&self, v: u32, e: usize, keep: impl Fn(usize) -> bool) -> Vec<usize> {
        let mut list: Vec<(f64, usize)> =
            self.legs(v).iter().map(|l| l.s).filter(|&f| f != e && keep(f)).map(|f| (self.turn_deg(v, e, f), f)).collect();
        list.sort_unstable_by(|x, y| x.0.total_cmp(&y.0).then(x.1.cmp(&y.1)));
        list.into_iter().map(|(_, f)| f).collect()
    }

    /// Step 1: at each station, the pairing that carries the most lines on through it, then the straightest.
    pub fn pair_tracks(&mut self) {
        for i in 0..self.stations.len() {
            let v = self.stations[i];
            for (_, e, f) in best_pairing(&self.pairings_at(v)) {
                self.pair(v, e, f);
            }
        }
    }

    /// The pairings a train can run through at `v`, best ranked first. A triangle's chord is the
    /// secondary way (R2): it loses a near tie with the direct track, unless the direct track
    /// dead-ends at its triangle's junction.
    fn pairings_at(&self, v: u32) -> Vec<Pairing> {
        let handicap = |x: usize| -> f64 {
            if self.dead_ends_beside_chord(v, x) || (self.is_chord(x) && !self.chord_is_way_on(v, x)) {
                CHORD_RANK_DEG
            } else {
                0.0
            }
        };
        let mut pairs: Vec<Pairing> = Vec::new();
        for x in self.legs(v).iter().map(|l| l.s) {
            for y in self.legs(v).iter().map(|l| l.s) {
                if x < y && self.runs_on_within(v, x, y, THROUGH_RUNNING_MAX_TURN_DEG) {
                    pairs.push((self.turn_deg(v, x, y) + f64::max(handicap(x), handicap(y)), x, y));
                }
            }
        }
        pairs.sort_unstable_by(|p, q| p.0.total_cmp(&q.0).then(p.1.cmp(&q.1)).then(p.2.cmp(&q.2)));
        pairs
    }
}

/// The pairings of `pairs` (best ranked first) that use each track once: the most of them, then
/// the least turn (searched in full up to 12, else taken greedily).
fn best_pairing(pairs: &[Pairing]) -> Vec<Pairing> {
    if pairs.len() > 12 {
        let disjoint = |p: &Pairing, q: &Pairing| q.1 != p.1 && q.2 != p.2 && q.1 != p.2 && q.2 != p.1;
        return pairs.iter().enumerate().filter(|&(i, p)| pairs[..i].iter().all(|q| disjoint(p, q))).map(|(_, &p)| p).collect();
    }
    let mut search = PairSearch { pairs, best: Vec::new(), best_turn: f64::INFINITY, used: Vec::new(), chosen: Vec::new() };
    search.search(0, 0.0);
    search.best
}

/// The full search of [`best_pairing`].
struct PairSearch<'p> {
    pairs: &'p [Pairing],
    best: Vec<Pairing>,
    best_turn: f64,
    used: Vec<usize>,
    chosen: Vec<Pairing>,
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
            self.used.extend([e, f]);
            self.chosen.push(self.pairs[i]);
            self.search(i + 1, turn + t);
            self.chosen.pop();
            self.used.retain(|&u| u != e && u != f);
        }
    }
}
