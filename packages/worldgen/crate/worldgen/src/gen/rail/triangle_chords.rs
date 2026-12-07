//! Port of packages/generator/src/rail/triangle-chords.ts.
//!
//! The chord that closes a junction into a triangle.

use std::f64::consts::PI;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::{Route, RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::det_math::{det_acos, det_atan2, det_cos};
use crate::gen::rail::triangle_detours::detour_breaches;
use crate::gen::road_graph::is_dry_land_cell;
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::jsb::{Float32Array, Uint32Array};
use fmg_js::math::{hypot2, pow};
use fmg_js::{max, min, truthy};

/// `JUNCTION_TRIANGLE_RULES`.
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

/// `Leg`.
#[derive(Clone, Debug)]
pub struct Leg {
    /// Index of the route in `rail_routes` (the TS holds the route object).
    pub route: usize,
    pub station: u32,
    pub far: u32,
    /// Points of the route from this station outward, in km about the station, and lon/lat.
    pub km: Vec<[f64; 2]>,
    pub ll: Vec<[f64; 2]>,
    /// Cumulative km along `km`.
    pub along: Vec<f64>,
    fwd: bool,
    n: usize,
}

impl Leg {
    /// Index into the route's points of point k of `ll`.
    pub fn index(&self, k: usize) -> i64 {
        if self.fwd {
            k as i64
        } else {
            self.n as i64 - 1 - k as i64
        }
    }
}

/// `DetourLimits`.
#[derive(Clone, Copy, Debug)]
pub struct DetourLimits {
    pub neighbour_km: f64,
    pub neighbour_detour: f64,
    pub far_km: f64,
    pub far_detour: f64,
    /// A train runs straight on through a station when the drawn tracks turn at most this far.
    pub through_deg: f64,
}

fn meet_deg(a: f64, b: f64) -> f64 {
    let mut d = (a - b).abs() * (180.0 / PI);
    d %= 360.0;
    if d > 180.0 {
        360.0 - d
    } else {
        d
    }
}

fn point_at(leg: &Leg, d: f64) -> [f64; 2] {
    for k in 1..leg.km.len() {
        if leg.along[k] >= d {
            let t = (d - leg.along[k - 1]) / max(1e-9, leg.along[k] - leg.along[k - 1]);
            return [leg.km[k - 1][0] + (leg.km[k][0] - leg.km[k - 1][0]) * t, leg.km[k - 1][1] + (leg.km[k][1] - leg.km[k - 1][1]) * t];
        }
    }
    leg.km[leg.km.len() - 1]
}

fn heading(leg: &Leg, d: f64) -> f64 {
    let p = point_at(leg, d);
    det_atan2(p[1], p[0])
}

/// `Math.hypot(..) || 1`.
fn len_or_1(x: f64, y: f64) -> f64 {
    let l = hypot2(x, y);
    if truthy(l) {
        l
    } else {
        1.0
    }
}

/// A drawn rail segment: x1, y1, x2, y2, route index (None for a chord), index of its first point.
type Seg = (f64, f64, f64, f64, Option<usize>, i64);

/// `junctionTriangleChords`. `rail_routes` is the TS array (`[...existingPinnedRailRoutes, ...emitted]`);
/// `is_interchange(settlementId)`: a station passengers change trains at.
pub fn junction_triangle_chords(
    state: &WorldState,
    rail_routes: &[&Route],
    start_id: u32,
    is_interchange: &dyn Fn(u32) -> bool,
    limits: &DetourLimits,
) -> Vec<Route> {
    let by_id: FxHashMap<u32, &Settlement> = state.settlements.iter().map(|s| (s.id, s)).collect();
    let mut joined: FxHashSet<(u32, u32)> = FxHashSet::default();
    let key = |a: u32, b: u32| -> (u32, u32) { (a.min(b), a.max(b)) };
    for r in rail_routes {
        joined.insert(key(r.from_settlement_id as u32, r.to_settlement_id as u32));
    }

    let mut legs_at: FxHashMap<u32, Vec<Leg>> = FxHashMap::default();
    for (ri, r) in rail_routes.iter().enumerate() {
        let (from, to) = (r.from_settlement_id as u32, r.to_settlement_id as u32);
        for st in [from, to] {
            let Some(&s) = by_id.get(&st) else { continue };
            if r.from_settlement_id == r.to_settlement_id {
                continue;
            }
            let c = &r.coordinates;
            let cf = |i: usize| c[i] as f64;
            let n = c.len() / 2;
            let d0 = pow(cf(0) - s.lon, 2.0) + pow(cf(1) - s.lat, 2.0);
            let d1 = pow(cf(2 * n - 2) - s.lon, 2.0) + pow(cf(2 * n - 1) - s.lat, 2.0);
            let fwd = d0 <= d1;
            let index = |k: usize| -> usize { if fwd { k } else { n - 1 - k } };
            let cos = det_cos((s.lat * PI) / 180.0);
            let r_km = state.meta.planet_radius_meters / 1000.0;
            // Measured from where the track meets the station.
            let lon0 = cf(2 * index(0));
            let lat0 = cf(2 * index(0) + 1);
            let mut ll: Vec<[f64; 2]> = Vec::with_capacity(n);
            let mut km: Vec<[f64; 2]> = Vec::with_capacity(n);
            let mut along: Vec<f64> = Vec::with_capacity(n);
            for k in 0..n {
                let i = index(k);
                let lon = cf(2 * i);
                let lat = cf(2 * i + 1);
                ll.push([lon, lat]);
                km.push([(((lon - lon0) * PI) / 180.0) * r_km * cos, (((lat - lat0) * PI) / 180.0) * r_km]);
                along.push(if k == 0 { 0.0 } else { along[k - 1] + hypot2(km[k][0] - km[k - 1][0], km[k][1] - km[k - 1][1]) });
            }
            let far = if st == from { to } else { from };
            legs_at.entry(st).or_default().push(Leg { route: ri, station: st, far, km, ll, along, fwd, n });
        }
    }

    // Every drawn rail segment (route, index of its first point), and the chords as they are laid.
    let mut segs: Vec<Seg> = Vec::new();
    for (ri, r) in rail_routes.iter().enumerate() {
        let c = &r.coordinates;
        let mut k = 0;
        while k + 3 < c.len() {
            segs.push((c[k] as f64, c[k + 1] as f64, c[k + 2] as f64, c[k + 3] as f64, Some(ri), (k / 2) as i64));
            k += 2;
        }
    }
    // `own`: the TS `Map<Route, Set<number>>` of [a.route, ...], [b.route, ...] (a later entry for the same route wins).
    let crosses = |segs: &[Seg], p: [f64; 2], q: [f64; 2], own: &[(usize, [i64; 2]); 2]| -> bool {
        let d = |ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64| -> f64 { (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) };
        for &(x1, y1, x2, y2, r, i) in segs {
            if let Some(r) = r {
                let set = if own[1].0 == r { Some(own[1].1) } else if own[0].0 == r { Some(own[0].1) } else { None };
                if let Some(set) = set {
                    if set[0] == i || set[1] == i {
                        continue;
                    }
                }
            }
            if d(p[0], p[1], q[0], q[1], x1, y1) * d(p[0], p[1], q[0], q[1], x2, y2) < 0.0
                && d(x1, y1, x2, y2, p[0], p[1]) * d(x1, y1, x2, y2, q[0], q[1]) < 0.0
            {
                return true;
            }
        }
        false
    };

    let mut chords: Vec<Route> = Vec::new();
    let mut next_id = start_id;
    let breaches = detour_breaches(state, rail_routes, is_interchange, limits);
    let mut stations: Vec<u32> = legs_at.keys().copied().collect();
    fmg_js::sort::v8_sort_copy(&mut stations, |x, y| x as f64 - y as f64);
    let rules = &JUNCTION_TRIANGLE_RULES;
    for station in stations {
        let legs = &legs_at[&station];
        // A triangle is a three-way junction's: a branch meeting a through line, one chord at most.
        if legs.len() != 3 || is_interchange(station) {
            continue;
        }
        let mut laid_here = false;
        let s = by_id[&station];
        let cos = det_cos((s.lat * PI) / 180.0);
        let r_km = state.meta.planet_radius_meters / 1000.0;
        let [olon, olat] = legs[0].ll[0];
        let to_lon_lat = |p: [f64; 2]| -> [f64; 2] { [olon + (p[0] / (r_km * cos)) * (180.0 / PI), olat + (p[1] / r_km) * (180.0 / PI)] };
        // The lines' meeting as the map shows it: the bearings to the stations at their far ends.
        let bearing = |leg: &Leg| -> [f64; 2] {
            let f = by_id[&leg.far];
            let v = [(f.lon - s.lon) * cos, f.lat - s.lat];
            let l = len_or_1(v[0], v[1]);
            [v[0] / l, v[1] / l]
        };
        let meet_at = |a: &Leg, b: &Leg| -> f64 {
            let x = bearing(a);
            let y = bearing(b);
            det_acos(max(-1.0, min(1.0, x[0] * y[0] + x[1] * y[1]))) * (180.0 / PI)
        };
        // Where two pairs qualify, the chord goes to the lines meeting nearest a right angle.
        let mut order: Vec<(usize, usize)> = Vec::new();
        for i in 0..legs.len() {
            for j in (i + 1)..legs.len() {
                order.push((i, j));
            }
        }
        fmg_js::sort::v8_sort_copy(&mut order, |p, q| {
            let d = (meet_at(&legs[p.0], &legs[p.1]) - 90.0).abs() - (meet_at(&legs[q.0], &legs[q.1]) - 90.0).abs();
            if truthy(d) {
                return d;
            }
            let e = p.0 as f64 - q.0 as f64;
            if e != 0.0 {
                return e;
            }
            p.1 as f64 - q.1 as f64
        });
        for (i, j) in order {
            let a = &legs[i];
            let b = &legs[j];
            if laid_here || a.far == b.far || joined.contains(&key(a.far, b.far)) {
                continue;
            }
            // A chord between two dead-end branches carries no train on past either end: none.
            if legs_at.get(&a.far).map_or(0, |l| l.len()) <= 1 && legs_at.get(&b.far).map_or(0, |l| l.len()) <= 1 {
                continue;
            }
            // Through running already: the drawn track runs on at the station.
            if meet_deg(heading(a, 0.5), heading(b, 0.5)) >= rules.through_min_deg {
                continue;
            }
            if meet_at(a, b) < rules.min_meet_deg {
                continue;
            }
            // A Y, not a T: both lines run straight on into the station's third line.
            let third = &legs[3 - i - j];
            let runs_into = |x: &Leg| -> bool {
                meet_deg(heading(x, 0.5), heading(third, 0.5)) >= rules.through_min_deg
                    && meet_deg(heading(x, 3.0), heading(third, 3.0)) >= 180.0 - rules.run_on_max_turn_deg
            };
            if runs_into(a) && runs_into(b) {
                continue;
            }
            // The chord leaves each line tangentially, a few km out, and turns from one onto the other.
            let mut found: Option<(usize, usize, Vec<[f64; 2]>)> = None;
            for &d in &rules.chord_km_tries {
                if d > rules.max_share_of_stretch * min(a.along[a.along.len() - 1], b.along[b.along.len() - 1]) {
                    break;
                }
                let ka = a.along.iter().position(|&x| x >= d).map_or(-1, |k| k as i64);
                let kb = b.along.iter().position(|&x| x >= d).map_or(-1, |k| k as i64);
                if ka <= 0 || kb <= 0 || ka as usize + 1 >= a.km.len() || kb as usize + 1 >= b.km.len() {
                    continue;
                }
                let (ka, kb) = (ka as usize, kb as usize);
                let pp = a.km[ka];
                let qq = b.km[kb];
                let unit = |v: [f64; 2]| -> [f64; 2] {
                    let l = len_or_1(v[0], v[1]);
                    [v[0] / l, v[1] / l]
                };
                // Outward tangents of each line where the chord meets it.
                let ta = unit([a.km[ka + 1][0] - a.km[ka - 1][0], a.km[ka + 1][1] - a.km[ka - 1][1]]);
                let tb = unit([b.km[kb + 1][0] - b.km[kb - 1][0], b.km[kb + 1][1] - b.km[kb - 1][1]]);
                // The tracks themselves must part at minMeetDeg where the chord leaves them.
                if meet_deg(det_atan2(ta[1], ta[0]), det_atan2(tb[1], tb[0])) < rules.min_meet_deg {
                    continue;
                }
                // C = P - s·ta = Q - t·tb with s, t > 0: the corner the curve turns through.
                let det = -ta[0] * tb[1] + ta[1] * tb[0];
                if det.abs() < 1e-6 {
                    continue;
                }
                let rx = qq[0] - pp[0];
                let ry = qq[1] - pp[1];
                let s_p = (rx * tb[1] - ry * tb[0]) / det;
                let t_q = (ta[1] * rx - ta[0] * ry) / det;
                if !(s_p > 0.0 && t_q > 0.0 && s_p < 2.0 * d && t_q < 2.0 * d) {
                    continue;
                }
                let cc = [pp[0] - s_p * ta[0], pp[1] - s_p * ta[1]];
                // Fine enough that no piece of the curve turns more than a few degrees.
                const STEPS: usize = 64;
                let mut curve_ll: Vec<[f64; 2]> = Vec::with_capacity(STEPS - 1);
                for t in 1..STEPS {
                    let u = t as f64 / STEPS as f64;
                    let p = [
                        pow(1.0 - u, 2.0) * pp[0] + 2.0 * (1.0 - u) * u * cc[0] + u * u * qq[0],
                        pow(1.0 - u, 2.0) * pp[1] + 2.0 * (1.0 - u) * u * cc[1] + u * u * qq[1],
                    ];
                    curve_ll.push(to_lon_lat(p));
                }
                let mut ok = true;
                let mut prev_cell = s.cell_id as usize;
                for &[lon, lat] in &curve_ll {
                    let c = find_nearest_cell(&state.mesh, lon, lat, prev_cell as f64);
                    if !is_dry_land_cell(state, c) {
                        ok = false;
                        break;
                    }
                    prev_cell = c;
                }
                // Across no track: only the two segments of each line the chord leaves from are its own.
                let own: [(usize, [i64; 2]); 2] = [(a.route, [a.index(ka) - 1, a.index(ka)]), (b.route, [b.index(kb) - 1, b.index(kb)])];
                let path_len = curve_ll.len() + 2;
                let path_at = |k: usize| -> [f64; 2] {
                    if k == 0 {
                        a.ll[ka]
                    } else if k == path_len - 1 {
                        b.ll[kb]
                    } else {
                        curve_ll[k - 1]
                    }
                };
                let mut k = 0;
                while ok && k + 1 < path_len {
                    if crosses(&segs, path_at(k), path_at(k + 1), &own) {
                        ok = false;
                    }
                    k += 1;
                }
                if ok {
                    found = Some((ka, kb, curve_ll));
                    break;
                }
            }
            let Some((ka, kb, curve_ll)) = found else { continue };
            for k in 0..curve_ll.len().saturating_sub(1) {
                segs.push((curve_ll[k][0], curve_ll[k][1], curve_ll[k + 1][0], curve_ll[k + 1][1], None, -1));
            }

            // The stretch: far end of a, along a to the chord, round it, along b to its far end.
            let mut pts: Vec<[f64; 2]> = Vec::with_capacity(a.ll.len() - ka + curve_ll.len() + b.ll.len() - kb);
            for k in (ka..a.ll.len()).rev() {
                pts.push(a.ll[k]);
            }
            pts.extend_from_slice(&curve_ll);
            for k in kb..b.ll.len() {
                pts.push(b.ll[k]);
            }
            let mut coords: Vec<f32> = Vec::with_capacity(pts.len() * 2);
            for &[lon, lat] in &pts {
                coords.push(lon as f32);
                coords.push(lat as f32);
            }
            // Tunnels of each line on the part the chord's stretch keeps, renumbered to its points.
            let mut tunnel_spans: Vec<[u32; 2]> = Vec::new();
            let leg_span = |leg: &Leg, span: [u32; 2]| -> [i64; 2] {
                let (lo, hi) = (span[0] as i64, span[1] as i64);
                if leg.index(0) == 0 {
                    [lo, hi]
                } else {
                    let last = leg.ll.len() as i64 - 1;
                    [last - hi, last - lo]
                }
            };
            let na = a.ll.len() as i64;
            let (ka_i, kb_i) = (ka as i64, kb as i64);
            for &span in rail_routes[a.route].tunnel_spans.as_deref().unwrap_or(&[]) {
                let [k_lo, k_hi] = leg_span(a, span);
                if k_hi <= ka_i {
                    continue;
                }
                tunnel_spans.push([(na - 1 - k_hi) as u32, (na - 1 - k_lo.max(ka_i)) as u32]);
            }
            let offset_b = na - ka_i + curve_ll.len() as i64;
            for &span in rail_routes[b.route].tunnel_spans.as_deref().unwrap_or(&[]) {
                let [k_lo, k_hi] = leg_span(b, span);
                if k_hi <= kb_i {
                    continue;
                }
                tunnel_spans.push([(offset_b + k_lo.max(kb_i) - kb_i) as u32, (offset_b + k_hi - kb_i) as u32]);
            }
            fmg_js::sort::v8_sort_copy(&mut tunnel_spans, |x, y| x[0] as f64 - y[0] as f64);
            let ra = rail_routes[a.route];
            let rb = rail_routes[b.route];
            let mut cell_path: Vec<u32> = Vec::with_capacity(ra.cell_path.len() + rb.cell_path.len());
            if ra.from_settlement_id as u32 == a.far {
                cell_path.extend(ra.cell_path.iter().copied());
            } else {
                cell_path.extend(ra.cell_path.iter().rev().copied());
            }
            if rb.from_settlement_id as u32 == station {
                cell_path.extend(rb.cell_path.iter().skip(1).copied());
            } else {
                cell_path.extend(rb.cell_path.iter().rev().skip(1).copied());
            }
            let chord = Route {
                id: next_id,
                medium: RouteMedium::Rail,
                surface: None,
                cell_path: Uint32Array::from(cell_path),
                coordinates: Float32Array::from(coords),
                tunnel_spans: if tunnel_spans.is_empty() { None } else { Some(tunnel_spans) },
                // Its own track is the chord; on either side it runs on the two lines' track.
                shared_spans: Some(vec![[0, (na - 1 - ka_i) as u32], [offset_b as u32, (pts.len() - 1) as u32]]),
                from_settlement_id: a.far as i32,
                to_settlement_id: b.far as i32,
                to_rural_site_id: None,
                traffic: RouteTraffic {
                    trade: min(ra.traffic.trade, rb.traffic.trade),
                    administrative: min(ra.traffic.administrative, rb.traffic.administrative),
                    pilgrimage: ra.traffic.pilgrimage,
                    military: ra.traffic.military,
                },
                pinned: false,
                length_meters: None,
                surface_before_rail: None,
                key_order: Vec::new(),
            };
            // Through running onto the other line must not link stations far round that were not before.
            let after = {
                let mut all: Vec<&Route> = Vec::with_capacity(rail_routes.len() + chords.len() + 1);
                all.extend_from_slice(rail_routes);
                all.extend(chords.iter());
                all.push(&chord);
                detour_breaches(state, &all, is_interchange, limits)
            };
            if after.iter().any(|k| !breaches.contains(k)) {
                continue;
            }
            chords.push(chord);
            next_id += 1;
            joined.insert(key(a.far, b.far));
            laid_here = true;
        }
    }
    chords
}
