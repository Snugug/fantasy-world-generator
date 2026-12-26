//! Public entry point (`layout_station`), station input types, service-call extraction, and approach helpers.

use super::layout_station_once::layout_station_once;
use super::layout_types::{diverge_length, StationEnd, StationLayout, StationPlatformKind, StationTrackRole, TRACK_HALF_WIDTH_M};
use crate::core::{
    stations_along_service, AdministrativeTier, RailEraParams, RailService, RailServiceKind, RailServicePattern,
    RailStretchCapacity, Settlement, StationCall, NO_GOODS_TONNES_PER_DAY, VICTORIAN_RAIL_PARAMS,
};
use crate::gen::city::geom_helpers::Pt;
use rustc_hash::FxHashSet;

/// -1, 0 or 1 by the sign of `x` (0 for zero and NaN).
fn sign(x: f64) -> f64 {
    if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { 0.0 }
}

/// A circular arc of radius R from P (heading along s by `sE`) turning towards side `side` (of y),
/// until its heading points at T; null if T lies inside the circle or the turn would pass 200°.
/// Points every 5° or so.
pub fn arc_towards(p: [f64; 2], s_e: f64, side: f64, r: f64, t: [f64; 2], max_turn_deg: f64) -> Option<Vec<[f64; 2]>> {
    let c = [p[0], p[1] + side * r];
    if crate::math::len2(t[0] - c[0], t[1] - c[1]) <= r + 1.0 {
        return None;
    }
    let phi0 = f64::atan2(p[1] - c[1], p[0] - c[0]);
    let dir = side * s_e; // +1: φ increases along the arc
    let mut out: Vec<[f64; 2]> = vec![p];
    let step = (5.0 * std::f64::consts::PI) / 180.0;
    let cross_at = |phi: f64| -> f64 {
        let px = c[0] + r * f64::cos(phi);
        let py = c[1] + r * f64::sin(phi);
        let hx = -dir * f64::sin(phi);
        let hy = dir * f64::cos(phi);
        hx * (t[1] - py) - hy * (t[0] - px)
    };
    let c0 = cross_at(phi0);
    if c0.abs() < 1e-6 {
        return Some(out);
    }
    let want = sign(c0);
    let mut prev = phi0;
    let mut k = 1.0;
    while k * step <= (max_turn_deg * std::f64::consts::PI) / 180.0 + 1e-9 {
        let phi = phi0 + dir * k * step;
        let cv = cross_at(phi);
        if sign(cv) != want {
            // Bisect the heading that points at T.
            let mut lo = prev;
            let mut hi = phi;
            for _ in 0..20 {
                let mid = (lo + hi) / 2.0;
                if sign(cross_at(mid)) == want {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            out.push([c[0] + r * f64::cos(hi), c[1] + r * f64::sin(hi)]);
            // Facing T, not away from it.
            let e = out[out.len() - 1];
            let hx = -dir * f64::sin(hi);
            let hy = dir * f64::cos(hi);
            if hx * (t[0] - e[0]) + hy * (t[1] - e[1]) <= 0.0 {
                return None;
            }
            return Some(out);
        }
        out.push([c[0] + r * f64::cos(phi), c[1] + r * f64::sin(phi)]);
        prev = phi;
        k += 1.0;
    }
    None
}

/// A station's rail approach: one way a line leaves it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StationApproach {
    pub route_id: u32,
    /// Outward bearing from the station, radians.
    pub bearing_rad: f64,
}

/// Candidate depot targets: an eager slice or a lazy callback invoked only when a dock depot is planned.
#[derive(Clone, Copy)]
pub enum DepotTargets<'a> {
    List(&'a [Pt]),
    Lazy(&'a dyn Fn() -> Vec<Pt>),
}

/// Inputs describing a settlement's rail site, services, and terrain predicates for station layout.
#[derive(Clone)]
pub struct StationLayoutInput<'a> {
    pub settlement: &'a Settlement,
    pub rail_services: &'a [RailService],
    /// A rail route's two stations (for walking a service's stretches).
    pub route_ends: &'a dyn Fn(u32) -> Option<[u32; 2]>,
    pub approaches: &'a [StationApproach],
    pub hub: Pt,
    pub axis_rad: f64,
    /// Unit normal from the tracks towards the town.
    pub town_normal: Pt,
    pub terminus: bool,
    /// The town's quays (harbour anchor), if any.
    pub goods_target: Option<Pt>,
    /// Where a dock branch's goods depot may stand (dry points by the quays), nearest first.
    pub depot_targets: Option<DepotTargets<'a>>,
    /// Where a separate goods station for overflowing sidings heads. `None`: absent/undefined; `Some(None)`: null.
    pub commercial_target: Option<Option<Pt>>,
    /// Water or a regional road (keeps the yard off both).
    pub is_wet: &'a dyn Fn(f64, f64, f64) -> bool,
    /// Water alone (sea, lakes, rivers), within a margin. Defaults to `isWet`.
    pub is_water: Option<&'a dyn Fn(f64, f64, f64) -> bool>,
    /// The sea or a lake at a point (never bridged; a river is).
    pub is_open_water: Option<&'a dyn Fn(f64, f64) -> bool>,
    /// Places the freight branch and depot must keep off (the town's central plaza).
    pub keep_clear: Option<&'a dyn Fn(f64, f64, f64) -> bool>,
    /// `plain?: boolean` (absent = false).
    pub plain: bool,
    /// Internal (`layoutStation`): the end moved out to take the engine turntable.
    pub turntable_ext_at: Option<StationEnd>,
    /// Internal (`layoutStation`): custom extension length for `turntableExtAt`.
    pub turntable_ext_m: Option<f64>,
    /// Capacity of a stretch of track by route id.
    pub stretch_capacity: Option<&'a dyn Fn(u32) -> Option<&'a RailStretchCapacity>>,
    /// Passenger services whose trains are main-line trains.
    pub main_line_service_ids: Option<&'a FxHashSet<u32>>,
    /// The town's administrative tier.
    pub tier: Option<AdministrativeTier>,
    pub params: Option<&'a RailEraParams>,
}

/// Goods handled at a station, tonnes a day: everything the settlement ships out or brings in (the
/// absolute surplus or deficit of every good, a year's tonnes over 365) (E).
pub fn station_goods_tonnes_per_day(settlement: &Settlement) -> f64 {
    let mut t = 0.0;
    for v in settlement.economy.surplus_deficit.values() {
        if v.is_finite() {
            t += v.abs();
        }
    }
    t / 365.0
}

/// The end of the station a bearing leaves by.
pub fn end_of(bearing_rad: f64, axis_rad: f64) -> StationEnd {
    if f64::cos(bearing_rad - axis_rad) < 0.0 {
        StationEnd::A
    } else {
        StationEnd::B
    }
}

/// The ends of the station trains over the `adjacent` stretches use, A before B: those their
/// approaches leave by, else A (and B too where a through station has a stretch each side).
fn ends_used(approaches: &[StationApproach], adjacent: &[u32], axis_rad: f64, terminus: bool) -> Vec<StationEnd> {
    let (mut has_a, mut has_b) = (false, false);
    for ap in approaches.iter().filter(|ap| adjacent.contains(&ap.route_id)) {
        match if terminus { StationEnd::A } else { end_of(ap.bearing_rad, axis_rad) } {
            StationEnd::A => has_a = true,
            StationEnd::B => has_b = true,
        }
    }
    if !has_a && !has_b {
        has_a = true;
        has_b = adjacent.len() == 2 && !terminus;
    }
    [(has_a, StationEnd::A), (has_b, StationEnd::B)].into_iter().filter(|e| e.0).map(|e| e.1).collect()
}

/// The fewest trains a day a service of `kind` runs, over `ends` ends of the station (two: a main line).
fn least_trains(params: &RailEraParams, kind: RailServiceKind, ends: usize) -> f64 {
    if kind == RailServiceKind::Goods {
        params.min_goods_trains
    } else if ends == 2 {
        params.min_passenger_trains_main
    } else {
        params.min_passenger_trains_branch
    }
}

/// The station the calls are worked out for: its approaches and axis, whether it is a terminus, and
/// the goods it handles a day.
#[derive(Clone, Copy)]
pub struct StationSetting<'p> {
    pub approaches: &'p [StationApproach],
    pub axis_rad: f64,
    pub terminus: bool,
    pub goods_tonnes_per_day: f64,
}

/// Extracts per-pass station calls from the world's rail services and their short workings.
pub fn station_calls(
    settlement: &Settlement,
    services: &[RailService],
    route_ends: &dyn Fn(u32) -> Option<[u32; 2]>,
    station: StationSetting<'_>,
    params: &RailEraParams,
    main_line_service_ids: Option<&FxHashSet<u32>>,
) -> Vec<StationCall> {
    let StationSetting { approaches, axis_rad, terminus, goods_tonnes_per_day } = station;
    let mut calls: Vec<StationCall> = Vec::new();
    let handles_goods = goods_tonnes_per_day > NO_GOODS_TONNES_PER_DAY;
    let mut call_of = |service_id: u32,
                       kind: RailServiceKind,
                       station_ids: &[u32],
                       route_ids: &[u32],
                       pattern: Option<RailServicePattern>,
                       trains_per_day: f64,
                       fallback_when_zero: bool| {
        let along = stations_along_service(station_ids, route_ids, pattern, route_ends);
        // A service whose line passes this station more than once (one that runs round a loop back
        // through its first station) calls at each pass, by the ends that pass uses.
        for i in (0..along.len()).filter(|&i| along[i].station_id == settlement.id) {
            // The stretches on either side of this pass: routeIds[i - 1] before it, routeIds[i] after.
            let before = if i > 0 { route_ids.get(i - 1) } else { None };
            let after = if i + 1 < along.len() { route_ids.get(i) } else { None };
            let adjacent: Vec<u32> = before.into_iter().chain(after).copied().collect();
            let list = ends_used(approaches, &adjacent, axis_rad, terminus);
            let mut trains = trains_per_day;
            if trains <= 0.0 || trains.is_nan() {
                if !fallback_when_zero {
                    return;
                }
                trains = least_trains(params, kind, list.len());
            }
            calls.push(StationCall {
                service_id,
                kind,
                trains_per_day: trains,
                ends: list,
                stops: if kind == RailServiceKind::Passenger { along[i].stops } else { handles_goods },
                main_line: Some(
                    kind == RailServiceKind::Passenger && main_line_service_ids.is_some_and(|m| m.contains(&service_id)),
                ),
            });
        }
    };
    for sv in services {
        call_of(sv.id, sv.kind, &sv.station_ids, &sv.route_ids, sv.pattern, sv.trains_per_day, true);
        for sw in sv.short_workings.as_deref().unwrap_or(&[]) {
            call_of(sv.id, sv.kind, &sw.station_ids, &sw.route_ids, None, sw.trains_per_day, false);
        }
    }
    calls
}

/// Release crossover into another lane near a dead end: [lateral target, at end 'a' | 'b'].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LaneRelease {
    pub to_y: f64,
    pub end: StationEnd,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Lane {
    pub y: f64,
    pub role: StationTrackRole,
    /// Straight extent; for an end the lane connects at, the straight runs on to the zone edge.
    pub s0: f64,
    pub s1: f64,
    pub conn_a: bool,
    pub conn_b: bool,
    pub release: Option<LaneRelease>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PlatformBox {
    pub s0: f64,
    pub s1: f64,
    pub y0: f64,
    pub y1: f64,
    pub lanes: Vec<usize>,
    pub kind: StationPlatformKind,
}

/// Lays out a railway station for `input`, retrying with an extended throat end when needed for an engine turntable.
pub fn layout_station(input: &StationLayoutInput) -> StationLayout {
    let laid = layout_station_once(input);
    if input.plain || laid.turntable_fallback.is_none() || input.turntable_ext_at.is_some() {
        return laid;
    }
    // Rule 14: where the engine turntable fits nowhere within the station's ends, an end moves out to
    // take it (beyond everything else there, off the plain running line), trains' turning end first.
    let mut ends: Vec<StationEnd> = Vec::new();
    for c in &laid.calls {
        if c.trains_per_day > 0.0 && !c.ends.is_empty() && (laid.terminus || c.ends.len() == 1) {
            ends.push(if laid.terminus { StationEnd::A } else { c.ends[0] });
        }
    }
    if !laid.terminus {
        ends.push(StationEnd::A);
        ends.push(StationEnd::B);
    }
    let params: &RailEraParams = input.params.unwrap_or(&VICTORIAN_RAIL_PARAMS);
    let tt_min = diverge_length(params.turntable_diameter_m / 2.0 + TRACK_HALF_WIDTH_M + 2.5, params.station_turnout_n)
        + 3.0
        + params.turntable_diameter_m
        + 4.0;
    // `[...new Set(ends)]`.
    let mut uniq: Vec<StationEnd> = Vec::with_capacity(2);
    for e in ends {
        if !uniq.contains(&e) {
            uniq.push(e);
        }
    }
    for e in uniq {
        let (plat_end, throat_end) = match e {
            StationEnd::A => (laid.platform_ends_m.a, laid.throat_ends_m.a),
            StationEnd::B => (laid.platform_ends_m.b, laid.throat_ends_m.b),
        };
        let need = f64::max(0.0, plat_end + 8.0 + tt_min - throat_end);
        if need > 1.0 && need < tt_min + 8.0 {
            let tight = layout_station_once(&StationLayoutInput {
                turntable_ext_at: Some(e),
                turntable_ext_m: Some(need),
                ..input.clone()
            });
            if tight.turntable_fallback.is_none() {
                return tight;
            }
        }
        let again = layout_station_once(&StationLayoutInput { turntable_ext_at: Some(e), ..input.clone() });
        if again.turntable_fallback.is_none() {
            return again;
        }
    }
    laid
}
