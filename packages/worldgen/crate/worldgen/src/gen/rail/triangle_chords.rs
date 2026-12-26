//! The chord that closes a junction into a triangle.

use std::f64::consts::PI;

use rustc_hash::{FxHashMap, FxHashSet};

use super::dry_land::is_dry_land_cell;
use super::triangle_chord_build::{build_chord_route, crosses_existing_seg, drawn_segs, heading, meet_deg, unit, Leg, Seg};
use super::triangle_detours::{detour_breaches, DetourKept};
pub use super::triangle_detours::DetourLimits;
use crate::core::{Route, Settlement, WorldState};
use crate::gen::voronoi_geom::find_nearest_cell;
use crate::math::{clamp_acos, dot};

/// The rules a junction triangle's chord is laid by.
#[derive(Clone, Copy, Debug)]
pub struct JunctionTriangleRules {
    /// Lines meeting at a station at this angle or wider get a chord between them.
    pub min_meet_deg: f64,
    /// How far out from the station the chord may leave each line, km, nearest first.
    pub chord_km_tries: [f64; 5],
    /// A chord leaves a line no further out than this share of the line's stretch.
    pub max_share_of_stretch: f64,
    /// Through running: the drawn track at the station turns at most 60° (as rail-services).
    pub through_min_deg: f64,
    /// Running on at a junction: tracks facing each other 3 km out turn at most this (as rail-services).
    pub run_on_max_turn_deg: f64,
}

pub const JUNCTION_TRIANGLE_RULES: JunctionTriangleRules = JunctionTriangleRules {
    min_meet_deg: 45.0,
    chord_km_tries: [6.0, 9.0, 12.0, 16.0, 20.0],
    max_share_of_stretch: 0.3,
    through_min_deg: 120.0,
    run_on_max_turn_deg: 90.0,
};

/// A pair of stations, lower id first.
fn pair(a: u32, b: u32) -> (u32, u32) {
    (a.min(b), a.max(b))
}

/// The chords closing three-way junctions into triangles, numbered from `start_id`. `rail_routes`
/// are the drawn routes; `is_interchange(settlementId)`: a station passengers change trains at.
pub fn junction_triangle_chords(
    state: &WorldState,
    rail_routes: &[&Route],
    start_id: u32,
    is_interchange: &dyn Fn(u32) -> bool,
    limits: &DetourLimits,
    kept: &mut DetourKept,
) -> Vec<Route> {
    let degree_of = station_degrees(rail_routes);
    let mut stations: Vec<u32> = degree_of
        .iter()
        .filter(|&(&st, &deg)| deg == 3 && !is_interchange(st))
        .map(|(&st, _)| st)
        .collect();
    if stations.is_empty() {
        return Vec::new();
    }
    stations.sort_unstable();
    let by_id: FxHashMap<u32, &Settlement> = state.settlements.iter().map(|s| (s.id, s)).collect();
    let wanted: FxHashSet<u32> = stations.iter().copied().collect();
    let mut t = Triangles {
        state,
        rail_routes,
        is_interchange,
        limits,
        joined: rail_routes.iter().map(|r| pair(r.from_settlement_id as u32, r.to_settlement_id as u32)).collect(),
        degree_of,
        legs_at: legs_at(state, rail_routes, &by_id, &wanted),
        by_id,
        segs: None,
        breaches: None,
        kept,
        chords: Vec::new(),
        next_id: start_id,
    };
    for station in stations {
        t.close_at(station);
    }
    t.chords
}

/// Number of rail routes meeting each station (excluding self-loops).
fn station_degrees(rail_routes: &[&Route]) -> FxHashMap<u32, u32> {
    let mut deg: FxHashMap<u32, u32> = FxHashMap::default();
    for r in rail_routes {
        let (from, to) = (r.from_settlement_id as u32, r.to_settlement_id as u32);
        if from == to {
            continue;
        }
        *deg.entry(from).or_insert(0) += 1;
        *deg.entry(to).or_insert(0) += 1;
    }
    deg
}

/// Each wanted station's legs: the routes out of it, in route order.
fn legs_at(
    state: &WorldState,
    rail_routes: &[&Route],
    by_id: &FxHashMap<u32, &Settlement>,
    wanted: &FxHashSet<u32>,
) -> FxHashMap<u32, Vec<Leg>> {
    let r_km = state.meta.planet_radius_meters / 1000.0;
    let mut legs_at: FxHashMap<u32, Vec<Leg>> = FxHashMap::default();
    for (ri, r) in rail_routes.iter().enumerate() {
        let (from, to) = (r.from_settlement_id as u32, r.to_settlement_id as u32);
        if from == to {
            continue;
        }
        for (st, far) in [(from, to), (to, from)] {
            if wanted.contains(&st) {
                if let Some(&s) = by_id.get(&st) {
                    legs_at.entry(st).or_default().push(Leg::new(r, ri, s, far, r_km));
                }
            }
        }
    }
    legs_at
}

/// A station's local tangent-plane projection (Copy, independent of `Triangles` borrows).
#[derive(Clone, Copy)]
struct LocalFrame {
    cell_id: u32,
    cos: f64,
    r_km: f64,
    origin: [f64; 2],
}

impl LocalFrame {
    fn to_lon_lat(self, p: [f64; 2]) -> [f64; 2] {
        [self.origin[0] + (p[0] / (self.r_km * self.cos)) * (180.0 / PI), self.origin[1] + (p[1] / self.r_km) * (180.0 / PI)]
    }
}

/// A station's frame: km about it, and the bearings of its lines' far ends.
struct Frame<'f> {
    s: &'f Settlement,
    by_id: &'f FxHashMap<u32, &'f Settlement>,
    local: LocalFrame,
}

impl Frame<'_> {
    /// The bearing to the station at the leg's far end.
    fn bearing(&self, leg: &Leg) -> [f64; 2] {
        let f = self.by_id[&leg.far];
        unit([(f.lon - self.s.lon) * self.local.cos, f.lat - self.s.lat])
    }

    /// The angle the lines meet at as the map shows it (between the bearings of their far ends), degrees.
    fn meet_at(&self, a: &Leg, b: &Leg) -> f64 {
        clamp_acos(dot(self.bearing(a), self.bearing(b))) * (180.0 / PI)
    }
}

struct Triangles<'t> {
    state: &'t WorldState,
    rail_routes: &'t [&'t Route],
    is_interchange: &'t dyn Fn(u32) -> bool,
    limits: &'t DetourLimits,
    by_id: FxHashMap<u32, &'t Settlement>,
    /// Pairs of stations a line or chord already joins.
    joined: FxHashSet<(u32, u32)>,
    degree_of: FxHashMap<u32, u32>,
    legs_at: FxHashMap<u32, Vec<Leg>>,
    /// Every drawn rail segment, and the chords' as they are laid (built lazily on first chord check).
    segs: Option<Vec<Seg>>,
    /// Journeys sent far round before any chord (built lazily on first candidate chord).
    breaches: Option<FxHashSet<(u32, u32)>>,
    /// What the detour check keeps from one call to the next.
    kept: &'t mut DetourKept,
    chords: Vec<Route>,
    next_id: u32,
}

impl Triangles<'_> {
    /// Lays at most one chord at a three-way junction (a branch meeting a through line): between the
    /// pair of lines meeting nearest a right angle that qualifies.
    fn close_at(&mut self, station: u32) {
        let Some(legs) = self.legs_at.get(&station) else { return };
        if legs.len() != 3 || (self.is_interchange)(station) {
            return;
        }
        let s = self.by_id[&station];
        let r_km = self.state.meta.planet_radius_meters / 1000.0;
        let local = LocalFrame { cell_id: s.cell_id, cos: f64::cos((s.lat * PI) / 180.0), r_km, origin: legs[0].ll[0] };
        let order = {
            let frame = Frame { s, by_id: &self.by_id, local };
            let off_square = |(i, j): (usize, usize)| (frame.meet_at(&legs[i], &legs[j]) - 90.0).abs();
            let mut order = [(0, 1), (0, 2), (1, 2)].map(|p| (off_square(p), p));
            order.sort_unstable_by(|p, q| p.0.total_cmp(&q.0).then(p.1.cmp(&q.1)));
            order
        };
        for (_, (i, j)) in order {
            let (a_far, b_far) = {
                let frame = Frame { s: self.by_id[&station], by_id: &self.by_id, local };
                let legs = &self.legs_at[&station];
                let (a, b) = (&legs[i], &legs[j]);
                if a.far == b.far || self.joined.contains(&pair(a.far, b.far)) || !self.worth_chord(&frame, legs, i, j) {
                    continue;
                }
                (a.far, b.far)
            };
            let Some((ka, kb, curve_ll)) = self.find_chord(local, station, i, j) else { continue };
            let segs = self.segs.get_or_insert_with(|| drawn_segs(self.rail_routes));
            segs.extend(curve_ll.windows(2).map(|w| (w[0][0], w[0][1], w[1][0], w[1][1], None, -1)));
            let chord = {
                let legs = &self.legs_at[&station];
                build_chord_route(self.rail_routes, station, (&legs[i], ka), (&legs[j], kb), &curve_ll, self.next_id)
            };
            let breaches = self
                .breaches
                .get_or_insert_with(|| detour_breaches(self.state, &self.by_id, self.rail_routes, self.is_interchange, self.limits, self.kept));
            // Through running onto the other line must not link stations far round that were not before.
            let mut all: Vec<&Route> = Vec::with_capacity(self.rail_routes.len() + self.chords.len() + 1);
            all.extend_from_slice(self.rail_routes);
            all.extend(self.chords.iter());
            all.push(&chord);
            let with_chord = detour_breaches(self.state, &self.by_id, &all, self.is_interchange, self.limits, self.kept);
            if with_chord.iter().any(|k| !breaches.contains(k)) {
                continue;
            }
            self.joined.insert(pair(a_far, b_far));
            self.chords.push(chord);
            self.next_id += 1;
            return;
        }
    }

    /// Whether lines `i` and `j` of the station's three want a chord: not two dead-end branches,
    /// not already running through, meeting at `min_meet_deg` or wider, and a T rather than a Y
    /// (both running straight on into the third line).
    fn worth_chord(&self, frame: &Frame<'_>, legs: &[Leg], i: usize, j: usize) -> bool {
        let rules = &JUNCTION_TRIANGLE_RULES;
        let (a, b, third) = (&legs[i], &legs[j], &legs[3 - i - j]);
        let dead_end = |far: u32| self.degree_of.get(&far).copied().unwrap_or(0) <= 1;
        if dead_end(a.far) && dead_end(b.far) {
            return false;
        }
        if meet_deg(heading(a, 0.5), heading(b, 0.5)) >= rules.through_min_deg || frame.meet_at(a, b) < rules.min_meet_deg {
            return false;
        }
        let runs_into = |x: &Leg| {
            meet_deg(heading(x, 0.5), heading(third, 0.5)) >= rules.through_min_deg
                && meet_deg(heading(x, 3.0), heading(third, 3.0)) >= 180.0 - rules.run_on_max_turn_deg
        };
        !(runs_into(a) && runs_into(b))
    }

    /// The chord between legs `i` and `j` at `station`, leaving each tangentially a few km out
    /// (nearest first) and turning from one onto the other: the points it leaves them at and its curve (lon/lat).
    fn find_chord(&mut self, local: LocalFrame, station: u32, i: usize, j: usize) -> Option<(usize, usize, Vec<[f64; 2]>)> {
        let rules = &JUNCTION_TRIANGLE_RULES;
        let max_d = {
            let legs = &self.legs_at[&station];
            let (a, b) = (&legs[i], &legs[j]);
            rules.max_share_of_stretch * f64::min(a.along[a.along.len() - 1], b.along[b.along.len() - 1])
        };
        for &d in &rules.chord_km_tries {
            if d > max_d {
                break;
            }
            let (ka, kb, curve_ll) = {
                let legs = &self.legs_at[&station];
                let (a, b) = (&legs[i], &legs[j]);
                let (Some(ka), Some(kb)) = (a.along.iter().position(|&x| x >= d), b.along.iter().position(|&x| x >= d)) else { continue };
                if ka == 0 || kb == 0 || ka + 1 >= a.km.len() || kb + 1 >= b.km.len() {
                    continue;
                }
                let Some(curve_ll) = chord_curve(local, a, b, ka, kb, d) else { continue };
                (ka, kb, curve_ll)
            };
            if self.chord_clear(local, station, (i, ka), (j, kb), &curve_ll) {
                return Some((ka, kb, curve_ll));
            }
        }
        None
    }

    /// Whether the chord's curve keeps to dry land and crosses no track (only the two segments of
    /// each line it leaves from are its own).
    fn chord_clear(&mut self, local: LocalFrame, station: u32, (i, ka): (usize, usize), (j, kb): (usize, usize), curve_ll: &[[f64; 2]]) -> bool {
        let mut prev_cell = local.cell_id as usize;
        for &[lon, lat] in curve_ll {
            let c = find_nearest_cell(&self.state.mesh, lon, lat, prev_cell as f64);
            if !is_dry_land_cell(self.state, c as u32) {
                return false;
            }
            prev_cell = c;
        }
        let segs = self.segs.get_or_insert_with(|| drawn_segs(self.rail_routes));
        let legs = &self.legs_at[&station];
        let (a, b) = (&legs[i], &legs[j]);
        let own = [(a.route, [a.index(ka) - 1, a.index(ka)]), (b.route, [b.index(kb) - 1, b.index(kb)])];
        let path: Vec<[f64; 2]> = std::iter::once(a.ll[ka]).chain(curve_ll.iter().copied()).chain(std::iter::once(b.ll[kb])).collect();
        !path.windows(2).any(|w| crosses_existing_seg(segs, w[0], w[1], &own))
    }
}

/// The curve of a chord leaving leg `a` at point `ka` and `b` at `kb` (about `d` km out), as a
/// quadratic Bézier through the corner the two tangents meet at; None where the tracks do not part
/// widely enough there or the corner lies behind or too far out.
fn chord_curve(local: LocalFrame, a: &Leg, b: &Leg, ka: usize, kb: usize, d: f64) -> Option<Vec<[f64; 2]>> {
    let (pp, qq) = (a.km[ka], b.km[kb]);
    // Outward tangents of each line where the chord meets it.
    let ta = unit([a.km[ka + 1][0] - a.km[ka - 1][0], a.km[ka + 1][1] - a.km[ka - 1][1]]);
    let tb = unit([b.km[kb + 1][0] - b.km[kb - 1][0], b.km[kb + 1][1] - b.km[kb - 1][1]]);
    if meet_deg(f64::atan2(ta[1], ta[0]), f64::atan2(tb[1], tb[0])) < JUNCTION_TRIANGLE_RULES.min_meet_deg {
        return None;
    }
    // C = P - s·ta = Q - t·tb with s, t > 0: the corner the curve turns through.
    let det = -ta[0] * tb[1] + ta[1] * tb[0];
    if det.abs() < 1e-6 {
        return None;
    }
    let (rx, ry) = (qq[0] - pp[0], qq[1] - pp[1]);
    let s_p = (rx * tb[1] - ry * tb[0]) / det;
    let t_q = (ta[1] * rx - ta[0] * ry) / det;
    if !(s_p > 0.0 && t_q > 0.0 && s_p < 2.0 * d && t_q < 2.0 * d) {
        return None;
    }
    let cc = [pp[0] - s_p * ta[0], pp[1] - s_p * ta[1]];
    // Fine enough that no piece of the curve turns more than a few degrees.
    const STEPS: usize = 64;
    let curve = (1..STEPS).map(|t| {
        let u = t as f64 / STEPS as f64;
        let at = |k: usize| f64::powf(1.0 - u, 2.0) * pp[k] + 2.0 * (1.0 - u) * u * cc[k] + u * u * qq[k];
        local.to_lon_lat([at(0), at(1)])
    });
    Some(curve.collect())
}
