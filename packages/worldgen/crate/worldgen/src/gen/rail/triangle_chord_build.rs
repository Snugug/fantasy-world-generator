//! Types, leg geometry helpers, segment intersection check, and Route assembly for
//! junction triangle chords.

use std::f64::consts::PI;

use crate::core::{Route, RouteMedium, RouteTraffic};
use crate::gen::det_math::det_atan2;
use fmg_js::jsb::{Float32Array, Uint32Array};
use fmg_js::math::hypot2;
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
    pub(super) fwd: bool,
    pub(super) n: usize,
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

/// A drawn rail segment: x1, y1, x2, y2, route index (None for a chord), index of its first point.
pub(super) type Seg = (f64, f64, f64, f64, Option<usize>, i64);

pub(super) fn meet_deg(a: f64, b: f64) -> f64 {
    let mut d = (a - b).abs() * (180.0 / PI);
    d %= 360.0;
    if d > 180.0 {
        360.0 - d
    } else {
        d
    }
}

pub(super) fn point_at(leg: &Leg, d: f64) -> [f64; 2] {
    for k in 1..leg.km.len() {
        if leg.along[k] >= d {
            let t = (d - leg.along[k - 1]) / max(1e-9, leg.along[k] - leg.along[k - 1]);
            return [
                leg.km[k - 1][0] + (leg.km[k][0] - leg.km[k - 1][0]) * t,
                leg.km[k - 1][1] + (leg.km[k][1] - leg.km[k - 1][1]) * t,
            ];
        }
    }
    leg.km[leg.km.len() - 1]
}

pub(super) fn heading(leg: &Leg, d: f64) -> f64 {
    let p = point_at(leg, d);
    det_atan2(p[1], p[0])
}

/// `Math.hypot(..) || 1`.
pub(super) fn len_or_1(x: f64, y: f64) -> f64 {
    let l = hypot2(x, y);
    if truthy(l) {
        l
    } else {
        1.0
    }
}

/// `own`: the TS `Map<Route, Set<number>>` of `[a.route, ...], [b.route, ...]` (a later entry for the same route wins).
pub(super) fn crosses_existing_seg(segs: &[Seg], p: [f64; 2], q: [f64; 2], own: &[(usize, [i64; 2]); 2]) -> bool {
    let d = |ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64| -> f64 { (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) };
    for &(x1, y1, x2, y2, r, i) in segs {
        if let Some(r) = r {
            let set = if own[1].0 == r {
                Some(own[1].1)
            } else if own[0].0 == r {
                Some(own[0].1)
            } else {
                None
            };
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
}

/// Assembles the full chord `Route` from far end of `a`, around `curve_ll`, to far end of `b`,
/// preserving renumbered tunnel spans, shared spans, and concatenated cell path.
#[allow(clippy::too_many_arguments)]
pub(super) fn build_chord_route(
    rail_routes: &[&Route],
    station: u32,
    a: &Leg,
    b: &Leg,
    ka: usize,
    kb: usize,
    curve_ll: &[[f64; 2]],
    next_id: u32,
) -> Route {
    let mut pts: Vec<[f64; 2]> = Vec::with_capacity(a.ll.len() - ka + curve_ll.len() + b.ll.len() - kb);
    for k in (ka..a.ll.len()).rev() {
        pts.push(a.ll[k]);
    }
    pts.extend_from_slice(curve_ll);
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
    Route {
        id: next_id,
        medium: RouteMedium::Rail,
        surface: None,
        cell_path: Uint32Array::from(cell_path),
        coordinates: Float32Array::from(coords),
        tunnel_spans: if tunnel_spans.is_empty() { None } else { Some(tunnel_spans) },
        // Its own track is the chord; on either side it runs on the two lines' track.
        shared_spans: Some(vec![[0, (na - 1 - ka_i) as u32], [offset_b as u32, (pts.len() - 1) as u32]]),
        bridge_spans: None,
        ferry_spans: None,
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
    }
}
