//! Port of packages/generator/src/rail/triangle-chords.ts.
//!
//! The chord that closes a junction into a triangle.

use std::f64::consts::PI;

use rustc_hash::{FxHashMap, FxHashSet};

use super::triangle_chord_build::{build_chord_route, crosses_existing_seg, heading, len_or_1, meet_deg, Seg};
pub use super::triangle_chord_build::{DetourLimits, JunctionTriangleRules, Leg, JUNCTION_TRIANGLE_RULES};
use crate::core::{Route, Settlement, WorldState};
use crate::gen::det_math::{det_acos, det_atan2, det_cos};
use crate::gen::rail::triangle_detours::detour_breaches;
use crate::gen::road_graph::is_dry_land_cell;
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::math::{hypot2, pow};
use fmg_js::{max, min, truthy};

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
                    if crosses_existing_seg(&segs, path_at(k), path_at(k + 1), &own) {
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

            let chord = build_chord_route(rail_routes, station, a, b, ka, kb, &curve_ll, next_id);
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
