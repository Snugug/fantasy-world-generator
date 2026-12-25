//! Erlang loads at a station, by direction (a→b, b→a) and by the end trains turn back at.

use super::max_goods_sidings::{
    DirCounts, GoodsKind, SeparateReason, StationCall, StationPlan, StationPlanGoods, DEFAULT_ENGINE_LENGTH_M, MAX_GOODS_SIDINGS,
    NO_GOODS_TONNES_PER_DAY,
};
use super::rail_era_params::{RailEraParams, RailServiceKind};
use crate::core::AdministrativeTier;
use crate::gen::city::station_layout::StationEnd;

/// Erlang loads at a station, by direction (a→b, b→a) and by the end trains turn back at.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StationLoads {
    /// Stopping trains that run through, on their platform tracks.
    pub stopping: DirCounts,
    /// Trains that pass without stopping.
    pub passing: DirCounts,
    /// Passenger trains turning back, by the end they come in and go out by.
    pub turnback: super::max_goods_sidings::EndCounts,
    pub through_running: bool,
    pub any_turnback: bool,
    pub goods_stops: bool,
}

/// Loads on each group of tracks at a station, in erlangs (rules 1, 2, 4). O(calls).
pub fn station_loads(calls: &[StationCall], params: &RailEraParams) -> StationLoads {
    let mut loads = StationLoads {
        stopping: DirCounts::default(),
        passing: DirCounts::default(),
        turnback: Default::default(),
        through_running: false,
        any_turnback: false,
        goods_stops: false,
    };
    let hours = f64::max(params.operating_hours, 1e-9);
    for call in calls {
        if call.trains_per_day <= 0.0 || call.trains_per_day.is_nan() {
            continue;
        }
        let to_a = call.ends.contains(&StationEnd::A);
        let to_b = call.ends.contains(&StationEnd::B);
        if !to_a && !to_b {
            continue;
        }
        let weight = if call.kind == RailServiceKind::Goods { params.goods_path_weight } else { 1.0 };
        let per_hour = (call.trains_per_day / hours) * weight;
        if to_a && to_b {
            loads.through_running = true;
            let minutes =
                if call.stops { params.dwell_minutes + params.approach_clear_minutes } else { params.approach_clear_minutes };
            let erlangs = (per_hour * minutes) / 60.0;
            let group = if call.stops { &mut loads.stopping } else { &mut loads.passing };
            group.a_to_b += erlangs;
            group.b_to_a += erlangs;
        } else if call.stops {
            loads.any_turnback = true;
            if call.kind == RailServiceKind::Passenger {
                let erlangs = (per_hour * (params.turnback_minutes + params.approach_clear_minutes)) / 60.0;
                if to_a {
                    loads.turnback.a += erlangs;
                } else {
                    loads.turnback.b += erlangs;
                }
            }
        }
        if call.stops && call.kind == RailServiceKind::Goods {
            loads.goods_stops = true;
        }
    }
    loads
}

/// Smallest track count ≥ `floor` that keeps `erlangs` per track at or below `cap` (rule 3).
pub fn tracks_for_load(erlangs: f64, cap: f64, floor: f64) -> f64 {
    if erlangs <= 0.0 || erlangs.is_nan() {
        return floor;
    }
    f64::max(floor, (erlangs / f64::max(cap, 1e-9) - 1e-9).ceil())
}

/// Platform length for a main-line or a branch train, metres (rule 8).
pub fn platform_length_for(params: &RailEraParams, main_line: bool) -> f64 {
    let carriages = if main_line { params.carriages_per_main_train } else { params.carriages_per_branch_train };
    carriages * params.carriage_length_m + params.engine_length_m.unwrap_or(DEFAULT_ENGINE_LENGTH_M) + params.platform_margin_m
}

/// Whether a stretch is laid single (rule 13), from its traffic and whether a main-line service runs over it.
pub fn stretch_is_single_track(
    length_m: f64,
    passenger_trains_per_day: f64,
    goods_trains_per_day: f64,
    main_line: bool,
    params: &RailEraParams,
) -> bool {
    if main_line {
        return false;
    }
    let single = stretch_capacity(
        &StretchTraffic { length_m, passenger_trains_per_day, goods_trains_per_day, single_track: true },
        params,
    );
    !single.over_capacity && single.holding_points <= params.max_passing_loops_per_stretch
}

/// Goods facilities from the goods handled and whether goods trains call (rule 9).
pub fn plan_goods(
    goods_tonnes_per_day: f64,
    goods_stops: bool,
    params: &RailEraParams,
    quay_distance_m: Option<f64>,
) -> StationPlanGoods {
    let tonnes = if goods_tonnes_per_day.is_finite() { f64::max(0.0, goods_tonnes_per_day) } else { 0.0 };
    if !goods_stops && tonnes <= NO_GOODS_TONNES_PER_DAY {
        return StationPlanGoods {
            kind: GoodsKind::None,
            separate_reason: None,
            sidings: 0.0,
            shed: false,
            cattle_dock: false,
            reversing_access: false,
        };
    }
    let sidings =
        crate::math::clamp_nan_lo((tonnes / f64::max(params.goods_tonnes_per_siding, 1e-9) - 1e-9).ceil(), 1.0, MAX_GOODS_SIDINGS);
    let separate_reason = if sidings > params.max_yard_sidings {
        Some(SeparateReason::Sidings)
    } else if quay_distance_m.is_some_and(|q| {
        q.is_finite() && q >= params.dock_branch_min_distance_m && sidings >= params.dock_branch_min_sidings
    }) {
        Some(SeparateReason::Dock)
    } else {
        None
    };
    StationPlanGoods {
        kind: if separate_reason.is_some() { GoodsKind::Separate } else { GoodsKind::Yard },
        separate_reason,
        sidings,
        shed: sidings >= 2.0,
        cattle_dock: sidings >= 2.0,
        reversing_access: true,
    }
}

/// Length of the era's engine (with tender), metres.
pub fn engine_length_for(params: &RailEraParams) -> f64 {
    params.engine_length_m.unwrap_or(DEFAULT_ENGINE_LENGTH_M)
}

/// Headshunt beyond a goods yard's or depot's neck (rule 9c), metres.
pub fn headshunt_length_for(longest_platform_m: f64, params: &RailEraParams) -> f64 {
    let cut_m = f64::max(0.0, params.quay_cut_wagons.round()) * params.wagon_length_m;
    [0.0, longest_platform_m, cut_m].iter().copied().fold(f64::NEG_INFINITY, f64::max) + engine_length_for(params) + params.platform_margin_m
}

/// Length of a dock branch's trip train (rule 9c), metres.
pub fn trip_train_length_for(params: &RailEraParams) -> f64 {
    (f64::max(1.0, params.trip_train_wagons.round()) + 1.0) * params.wagon_length_m + engine_length_for(params)
        + params.platform_margin_m
}

/// Length of the era's longest goods train, metres.
pub fn goods_train_length_for(params: &RailEraParams) -> f64 {
    let wagons = (params.goods_tonnes_per_train / f64::max(params.wagon_tonnes, 1e-9) - 1e-9).ceil();
    (wagons + 1.0) * params.wagon_length_m + engine_length_for(params) + params.platform_margin_m
}

/// Traffic over one stretch of track between two stations, trains a day each way.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StretchTraffic {
    pub length_m: f64,
    pub passenger_trains_per_day: f64,
    pub goods_trains_per_day: f64,
    pub single_track: bool,
}

/// What a stretch needs to carry its trains (rule 11).
#[derive(Clone, Debug, PartialEq)]
pub struct StretchCapacity {
    pub utilisation: f64,
    pub cap: f64,
    pub holding_points: f64,
    pub holding_along_m: Vec<f64>,
    pub refuge_loops_at_ends: f64,
    pub over_capacity: bool,
}

/// Most holding points one stretch is given.
pub const MAX_HOLDING_POINTS: f64 = 100.0;

/// `traffic.x || 0`.
fn or_zero(x: f64) -> f64 {
    if x.is_nan() { 0.0 } else { x }
}

fn holding_positions(length_m: f64, k: f64) -> Vec<f64> {
    let n = k as usize;
    (0..n).map(|i| (length_m * (i as f64 + 1.0)) / (k + 1.0)).collect()
}

fn single_track_stretch_capacity(
    length_m: f64,
    day: f64,
    np: f64,
    ng: f64,
    run_p: f64,
    run_g: f64,
    params: &RailEraParams,
) -> StretchCapacity {
    let cap = params.single_track_utilisation_cap;
    let m = params.crossing_margin_minutes;
    let utilisation = (2.0 * (np * (run_p + m) + ng * (run_g + m))) / day;
    let mut k = 0.0;
    let mut over_capacity = false;
    if utilisation > cap {
        let room = cap * day - 2.0 * (np + ng) * m;
        if room <= 0.0 {
            over_capacity = true;
            k = MAX_HOLDING_POINTS;
        } else {
            k = f64::max(0.0, ((2.0 * (np * run_p + ng * run_g)) / room - 1e-9).ceil() - 1.0);
            if k > MAX_HOLDING_POINTS {
                k = MAX_HOLDING_POINTS;
                over_capacity = true;
            }
        }
    }
    StretchCapacity {
        utilisation,
        cap,
        holding_points: k,
        holding_along_m: holding_positions(length_m, k),
        refuge_loops_at_ends: 0.0,
        over_capacity,
    }
}

fn double_track_stretch_capacity(
    length_m: f64,
    day: f64,
    np: f64,
    ng: f64,
    run_p: f64,
    run_g: f64,
    params: &RailEraParams,
) -> StretchCapacity {
    let cap = params.utilisation_cap;
    let h = params.headway_minutes;
    let lag = run_g - run_p;
    let utilisation = (np * h + ng * (h + lag)) / day;
    if utilisation <= cap || np == 0.0 || ng == 0.0 {
        return StretchCapacity {
            utilisation,
            cap,
            holding_points: 0.0,
            holding_along_m: Vec::new(),
            refuge_loops_at_ends: 0.0,
            over_capacity: utilisation > cap,
        };
    }
    let room = cap * day - (np + ng) * h;
    let mut k: f64;
    let mut over_capacity = false;
    if room <= 0.0 {
        k = MAX_HOLDING_POINTS;
        over_capacity = true;
    } else {
        k = f64::max(1.0, ((ng * lag) / room - 1e-9).ceil() - 1.0);
        if k > MAX_HOLDING_POINTS {
            k = MAX_HOLDING_POINTS;
            over_capacity = true;
        }
    }
    // A goods train held at an end stands while a faster train clears the headway ahead and behind it.
    let held = ((ng / (day / 60.0)) * 2.0 * h) / 60.0;
    let refuge_loops_at_ends = tracks_for_load(held, cap, 1.0);
    StretchCapacity {
        utilisation,
        cap,
        holding_points: k,
        holding_along_m: holding_positions(length_m, k),
        refuge_loops_at_ends,
        over_capacity,
    }
}

/// Line capacity of one stretch and the holding points it needs (rule 11). O(1).
pub fn stretch_capacity(traffic: &StretchTraffic, params: &RailEraParams) -> StretchCapacity {
    let day = f64::max(params.operating_hours, 1e-9) * 60.0;
    let np = f64::max(0.0, or_zero(traffic.passenger_trains_per_day));
    let ng = f64::max(0.0, or_zero(traffic.goods_trains_per_day));
    let run_p = (f64::max(0.0, traffic.length_m) / 1000.0 / f64::max(params.passenger_speed_kmh, 1e-9)) * 60.0;
    let run_g = run_p * f64::max(1.0, params.goods_path_weight);
    if traffic.single_track {
        single_track_stretch_capacity(traffic.length_m, day, np, ng, run_p, run_g, params)
    } else {
        double_track_stretch_capacity(traffic.length_m, day, np, ng, run_p, run_g, params)
    }
}

/// `stationBuildingSize`'s result.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StationBuildingSize {
    pub length_m: f64,
    pub depth_m: f64,
    pub forecourt_depth_m: f64,
}

/// Building, forecourt (metres) from the platform faces a station serves, its platform length and its town's tier (rule 12).
pub fn station_building_size(
    faces: f64,
    platform_length_m: f64,
    params: &RailEraParams,
    tier: AdministrativeTier,
) -> StationBuildingSize {
    let extra = f64::max(0.0, faces.round() - 1.0);
    let scale = match tier {
        AdministrativeTier::Capital => params.building_tier_scale.capital,
        AdministrativeTier::Provincial => params.building_tier_scale.provincial,
        AdministrativeTier::Municipal => params.building_tier_scale.municipal,
        AdministrativeTier::None => params.building_tier_scale.none,
    };
    let k = f64::max(1.0, scale);
    let by_faces = params.building_base_length_m + params.building_length_per_face_m * extra;
    let by_platform = params.building_platform_share * platform_length_m;
    StationBuildingSize {
        length_m: f64::min(platform_length_m, f64::max(by_faces, by_platform) * k),
        depth_m: f64::min(params.building_max_depth_m, params.building_base_depth_m + params.building_depth_per_face_m * extra) * k,
        forecourt_depth_m: (params.forecourt_base_depth_m + params.forecourt_depth_per_face_m * extra) * k,
    }
}

/// Platform faces a plan builds: every platform track and bay (a terminus: its dead-end faces, at least one).
pub fn platform_faces(plan: &StationPlan, terminus: bool) -> f64 {
    if terminus {
        return f64::max(1.0, plan.bays.a + plan.bays.b + f64::max(plan.platform_tracks.a_to_b, plan.platform_tracks.b_to_a));
    }
    plan.platform_tracks.a_to_b + plan.platform_tracks.b_to_a + plan.bays.a + plan.bays.b
}
