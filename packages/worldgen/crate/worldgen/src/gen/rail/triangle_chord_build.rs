//! The pieces of a junction triangle's chord: the lines' legs out of a station, the drawn track a
//! chord may not cross, and the route a chord makes.

use std::f64::consts::PI;

use crate::core::{Route, RouteMedium, RouteTraffic, Settlement};
use fmg_js::jsb::{Float32Array, Uint32Array};

/// A line's leg out of a station: its route's points from the station outward.
#[derive(Clone, Debug)]
pub struct Leg {
    /// Index of the route in `rail_routes`.
    pub route: usize,
    pub far: u32,
    /// Points of the route from this station outward, in km about the station, and lon/lat.
    pub km: Vec<[f64; 2]>,
    pub ll: Vec<[f64; 2]>,
    /// Cumulative km along `km`.
    pub along: Vec<f64>,
    /// Whether the route runs out from the station (else it runs in to it).
    fwd: bool,
}

impl Leg {
    /// The leg of route `route` (index `ri`) out of station `s` towards station `far`.
    pub(super) fn new(route: &Route, ri: usize, s: &Settlement, far: u32, r_km: f64) -> Leg {
        let c = &route.coordinates;
        let cf = |i: usize| c[i] as f64;
        let n = c.len() / 2;
        let d0 = f64::powf(cf(0) - s.lon, 2.0) + f64::powf(cf(1) - s.lat, 2.0);
        let d1 = f64::powf(cf(2 * n - 2) - s.lon, 2.0) + f64::powf(cf(2 * n - 1) - s.lat, 2.0);
        let fwd = d0 <= d1;
        let cos = f64::cos((s.lat * PI) / 180.0);
        let ll: Vec<[f64; 2]> = (0..n).map(|k| if fwd { k } else { n - 1 - k }).map(|i| [cf(2 * i), cf(2 * i + 1)]).collect();
        // Measured from where the track meets the station.
        let [lon0, lat0] = ll[0];
        let km: Vec<[f64; 2]> = ll.iter().map(|&[lon, lat]| [(((lon - lon0) * PI) / 180.0) * r_km * cos, (((lat - lat0) * PI) / 180.0) * r_km]).collect();
        let mut along = Vec::with_capacity(n);
        along.push(0.0);
        for k in 1..n {
            along.push(along[k - 1] + crate::math::len2(km[k][0] - km[k - 1][0], km[k][1] - km[k - 1][1]));
        }
        Leg { route: ri, far, km, ll, along, fwd }
    }

    /// Index into the route's points of point k of `ll`.
    pub fn index(&self, k: usize) -> i64 {
        if self.fwd {
            k as i64
        } else {
            self.ll.len() as i64 - 1 - k as i64
        }
    }

    /// The tunnel spans of the leg's route, as spans of the leg's own points.
    fn spans<'r>(&self, route: &'r Route) -> impl Iterator<Item = [i64; 2]> + 'r {
        let last = self.ll.len() as i64 - 1;
        let fwd = self.index(0) == 0;
        route.tunnel_spans.iter().flatten().map(move |span| {
            let (lo, hi) = (span[0] as i64, span[1] as i64);
            if fwd {
                [lo, hi]
            } else {
                [last - hi, last - lo]
            }
        })
    }
}

/// The meeting angle of two headings (radians), in degrees from 0 to 180.
pub(super) fn meet_deg(a: f64, b: f64) -> f64 {
    let d = ((a - b).abs() * (180.0 / PI)) % 360.0;
    if d > 180.0 {
        360.0 - d
    } else {
        d
    }
}

/// The point `d` km along the leg.
fn point_at(leg: &Leg, d: f64) -> [f64; 2] {
    for k in 1..leg.km.len() {
        if leg.along[k] >= d {
            let t = (d - leg.along[k - 1]) / f64::max(1e-9, leg.along[k] - leg.along[k - 1]);
            return [leg.km[k - 1][0] + (leg.km[k][0] - leg.km[k - 1][0]) * t, leg.km[k - 1][1] + (leg.km[k][1] - leg.km[k - 1][1]) * t];
        }
    }
    leg.km[leg.km.len() - 1]
}

/// The heading (radians) from the station to the point `d` km along the leg.
pub(super) fn heading(leg: &Leg, d: f64) -> f64 {
    let p = point_at(leg, d);
    f64::atan2(p[1], p[0])
}

/// `v` scaled to unit length (left as it is where it has none).
pub(super) fn unit(v: [f64; 2]) -> [f64; 2] {
    let l = crate::math::len2(v[0], v[1]);
    let l = if crate::truthy(l) { l } else { 1.0 };
    [v[0] / l, v[1] / l]
}

/// A drawn rail segment: x1, y1, x2, y2, route index (None for a chord), index of its first point.
pub(super) type Seg = (f64, f64, f64, f64, Option<usize>, i64);

/// Every drawn rail segment of the routes.
pub(super) fn drawn_segs(rail_routes: &[&Route]) -> Vec<Seg> {
    let mut segs = Vec::new();
    for (ri, r) in rail_routes.iter().enumerate() {
        let c = &r.coordinates;
        for k in (0..c.len().saturating_sub(3)).step_by(2) {
            segs.push((c[k] as f64, c[k + 1] as f64, c[k + 2] as f64, c[k + 3] as f64, Some(ri), (k / 2) as i64));
        }
    }
    segs
}

/// Whether p-q properly crosses a drawn segment other than the chord's own: for each of the two
/// routes in `own` (the later entry winning for the same route), the two segments it leaves from.
pub(super) fn crosses_existing_seg(segs: &[Seg], p: [f64; 2], q: [f64; 2], own: &[(usize, [i64; 2]); 2]) -> bool {
    let d = |ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64| -> f64 { (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) };
    for &(x1, y1, x2, y2, r, i) in segs {
        let own_set = r.and_then(|r| own.iter().rev().find(|o| o.0 == r)).map(|o| o.1);
        if own_set.is_some_and(|set| set[0] == i || set[1] == i) {
            continue;
        }
        if d(p[0], p[1], q[0], q[1], x1, y1) * d(p[0], p[1], q[0], q[1], x2, y2) < 0.0
            && d(x1, y1, x2, y2, p[0], p[1]) * d(x1, y1, x2, y2, q[0], q[1]) < 0.0
        {
            return true;
        }
    }
    false
}

/// The chord's tunnels: each line's on the part the chord's route keeps, renumbered to its points
/// (`a`'s leg run in from its far end to point `ka`, the curve's `curve_len` points, then `b`'s
/// leg out from point `kb`).
fn chord_tunnel_spans(rail_routes: &[&Route], a: &Leg, b: &Leg, ka: usize, kb: usize, curve_len: usize) -> Vec<[u32; 2]> {
    let na = a.ll.len() as i64;
    let (ka, kb) = (ka as i64, kb as i64);
    let offset_b = na - ka + curve_len as i64;
    let from_a = a.spans(rail_routes[a.route]).filter(|s| s[1] > ka).map(|[lo, hi]| [(na - 1 - hi) as u32, (na - 1 - lo.max(ka)) as u32]);
    let from_b = b.spans(rail_routes[b.route]).filter(|s| s[1] > kb).map(|[lo, hi]| [(offset_b + lo.max(kb) - kb) as u32, (offset_b + hi - kb) as u32]);
    let mut spans: Vec<[u32; 2]> = from_a.chain(from_b).collect();
    spans.sort_by_key(|s| s[0]);
    spans
}

/// The full chord `Route` from the far end of `a`, round `curve_ll`, to the far end of `b`.
#[allow(clippy::too_many_arguments)]
pub(super) fn build_chord_route(rail_routes: &[&Route], station: u32, a: &Leg, b: &Leg, ka: usize, kb: usize, curve_ll: &[[f64; 2]], next_id: u32) -> Route {
    let pts: Vec<[f64; 2]> = a.ll[ka..].iter().rev().chain(curve_ll).chain(&b.ll[kb..]).copied().collect();
    let coords: Vec<f32> = pts.iter().flat_map(|&[lon, lat]| [lon as f32, lat as f32]).collect();
    let tunnel_spans = chord_tunnel_spans(rail_routes, a, b, ka, kb, curve_ll.len());
    let (ra, rb) = (rail_routes[a.route], rail_routes[b.route]);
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
    let (na, ka) = (a.ll.len() as i64, ka as i64);
    let offset_b = na - ka + curve_ll.len() as i64;
    Route {
        id: next_id,
        medium: RouteMedium::Rail,
        surface: None,
        cell_path: Uint32Array::from(cell_path),
        coordinates: Float32Array::from(coords),
        tunnel_spans: (!tunnel_spans.is_empty()).then_some(tunnel_spans),
        // Its own track is the chord; on either side it runs on the two lines' track.
        shared_spans: Some(vec![[0, (na - 1 - ka) as u32], [offset_b as u32, (pts.len() - 1) as u32]]),
        bridge_spans: None,
        ferry_spans: None,
        from_settlement_id: a.far as i32,
        to_settlement_id: b.far as i32,
        to_rural_site_id: None,
        traffic: RouteTraffic {
            trade: f64::min(ra.traffic.trade, rb.traffic.trade),
            administrative: f64::min(ra.traffic.administrative, rb.traffic.administrative),
            pilgrimage: ra.traffic.pilgrimage,
            military: ra.traffic.military,
        },
        pinned: false,
        length_meters: None,
        surface_before_rail: None,
        key_order: Vec::new(),
    }
}
