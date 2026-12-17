//! Port of packages/core/src/rail-stations/plan-station.ts.
//!
//! The TS memoises `railMainLineServiceIds` and `railStretchCapacities` per services array in
//! module-level `WeakMap`s; here they are plain functions returning owned values, computed once per
//! world by their caller (the city synthesis keeps them in `CityCaches`).

use super::holding_points::{holding_point_span_m, holding_points_along, station_approach_m};
use super::max_goods_sidings::{DirCounts, EndCounts, RunRoundFor, StationCall, StationPlan, StationSite};
use super::rail_era_params::{RailEraParams, RailServiceKind};
use super::stretch_capacity::{
    plan_goods, platform_length_for, station_loads, stretch_capacity, stretch_is_single_track, tracks_for_load, StretchCapacity,
    StretchTraffic,
};
use crate::core::{resolve_settlement_scale_band, RailServicePattern, RouteMedium, SettlementScaleBand, WorldState};
use rustc_hash::{FxHashMap, FxHashSet};

/// What a station is built with, from the trains that use it and the goods it handles. O(calls).
pub fn plan_station(
    calls: &[StationCall],
    goods_tonnes_per_day: f64,
    params: &RailEraParams,
    site: &StationSite,
) -> StationPlan {
    let loads = station_loads(calls, params);
    let goods = plan_goods(goods_tonnes_per_day, loads.goods_stops, params, site.quay_distance_m);
    let refuge_loops = DirCounts {
        a_to_b: f64::max(0.0, (site.refuge_loops.map_or(0.0, |r| r.a_to_b)).round()),
        b_to_a: f64::max(0.0, (site.refuge_loops.map_or(0.0, |r| r.b_to_a)).round()),
    };
    let platform_length_m = platform_length_for(
        params,
        calls.iter().any(|c| {
            c.kind == RailServiceKind::Passenger && c.stops && c.trains_per_day > 0.0 && c.main_line == Some(true)
        }),
    );
    let cap = params.utilisation_cap;
    // Rule 6: goods trains run round at a station whose goods go to a separate goods station.
    let branch_run_round = goods.kind == super::max_goods_sidings::GoodsKind::Separate;

    if !loads.through_running && !loads.any_turnback {
        // Rule 10: a halt.
        return StationPlan {
            platform_tracks: DirCounts { a_to_b: 1.0, b_to_a: 1.0 },
            bays: EndCounts { a: 0.0, b: 0.0 },
            through_tracks: 0.0,
            run_round: branch_run_round,
            run_round_for: RunRoundFor { turnback: false, branch: branch_run_round },
            platform_length_m,
            island: false,
            goods,
            refuge_loops,
        };
    }

    let floor = if loads.through_running { 1.0 } else { 0.0 };
    let a_to_b = tracks_for_load(loads.stopping.a_to_b, cap, floor);
    let b_to_a = tracks_for_load(loads.stopping.b_to_a, cap, floor);
    let bays = EndCounts { a: tracks_for_load(loads.turnback.a, cap, 0.0), b: tracks_for_load(loads.turnback.b, cap, 0.0) };

    // Rule 5: one through track a direction where passing trains would find the platform roads full.
    let needs_bypass = |stopping: f64, passing: f64, tracks: f64| -> bool {
        stopping > 0.0 && passing > 0.0 && tracks > 0.0 && (stopping + passing) / tracks > cap
    };
    let through_tracks = if needs_bypass(loads.stopping.a_to_b, loads.passing.a_to_b, a_to_b)
        || needs_bypass(loads.stopping.b_to_a, loads.passing.b_to_a, b_to_a)
    {
        1.0
    } else {
        0.0
    };

    let island = f64::max(a_to_b, b_to_a) >= 2.0 || (!loads.through_running && f64::max(bays.a, bays.b) >= 2.0);

    StationPlan {
        platform_tracks: DirCounts { a_to_b, b_to_a },
        bays,
        through_tracks,
        run_round: loads.any_turnback || branch_run_round,
        run_round_for: RunRoundFor { turnback: loads.any_turnback, branch: branch_run_round },
        platform_length_m,
        island,
        goods,
        refuge_loops,
    }
}

/// `RailStretchCapacity extends StretchCapacity`.
#[derive(Clone, Debug, PartialEq)]
pub struct RailStretchCapacity {
    pub capacity: StretchCapacity,
    pub route_id: u32,
    pub from_id: i32,
    pub to_id: i32,
    pub length_m: f64,
    pub passenger_trains_per_day: f64,
    pub goods_trains_per_day: f64,
    pub single_track: bool,
}

impl std::ops::Deref for RailStretchCapacity {
    type Target = StretchCapacity;
    fn deref(&self) -> &StretchCapacity {
        &self.capacity
    }
}

/// Ids of the passenger services whose trains are main-line trains: expresses and passenger services
/// calling at a city/metropolis and at least two towns/cities. (The TS memoises it per services array;
/// compute it once per world.)
pub fn rail_main_line_service_ids(state: &WorldState) -> FxHashSet<u32> {
    let services: &[crate::core::RailService] = state.rail_services.as_deref().unwrap_or(&[]);
    let mut by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, s) in state.settlements.iter().enumerate() {
        by_id.insert(s.id, i);
    }
    let mut result: FxHashSet<u32> = FxHashSet::default();
    for sv in services {
        if sv.kind == RailServiceKind::Goods {
            continue;
        }
        if sv.pattern == Some(RailServicePattern::Express) {
            result.insert(sv.id);
            continue;
        }
        let mut city = false;
        let mut towns = 0;
        for id in &sv.station_ids {
            let s = match by_id.get(id) {
                Some(&i) => &state.settlements[i],
                None => continue,
            };
            let band = resolve_settlement_scale_band(s.population, s.administrative_tier);
            if band == SettlementScaleBand::City || band == SettlementScaleBand::Metropolis {
                city = true;
            }
            if band != SettlementScaleBand::Village {
                towns += 1;
            }
        }
        if city && towns >= 2 {
            result.insert(sv.id);
        }
    }
    result
}

fn approx_route_length_m(coords: &[f32]) -> f64 {
    let mut m = 0.0;
    let mut i = 2;
    while i + 1 < coords.len() {
        let lat = ((coords[i + 1] as f64 + coords[i - 1] as f64) / 2.0) * (std::f64::consts::PI / 180.0);
        let dx = (coords[i] as f64 - coords[i - 2] as f64) * 111_320.0 * f64::cos(lat);
        let dy = (coords[i + 1] as f64 - coords[i - 1] as f64) * 110_540.0;
        m += crate::math::len2(dx, dy);
        i += 2;
    }
    m
}

/// Trains a day over each rail stretch by route id, (passenger, goods), and the stretches main-line
/// trains run over.
fn stretch_trains(state: &WorldState, params: &RailEraParams) -> (FxHashMap<u32, (f64, f64)>, FxHashSet<u32>) {
    let services: &[crate::core::RailService] = state.rail_services.as_deref().unwrap_or(&[]);
    let main = rail_main_line_service_ids(state);
    let mut main_stretch: FxHashSet<u32> = FxHashSet::default();
    let mut traffic: FxHashMap<u32, (f64, f64)> = FxHashMap::default();
    let mut add = |rid: u32, kind: RailServiceKind, n: f64| {
        if !(n > 0.0) {
            return;
        }
        let t = traffic.entry(rid).or_insert((0.0, 0.0));
        if kind == RailServiceKind::Goods {
            t.1 += n;
        } else {
            t.0 += n;
        }
    };
    for sv in services {
        let n = if sv.trains_per_day > 0.0 {
            sv.trains_per_day
        } else if sv.kind == RailServiceKind::Goods {
            params.min_goods_trains
        } else {
            params.min_passenger_trains_branch
        };
        for &rid in &sv.route_ids {
            add(rid, sv.kind, n);
            if main.contains(&sv.id) {
                main_stretch.insert(rid);
            }
        }
        for sw in sv.short_workings.as_deref().unwrap_or(&[]) {
            for &rid in &sw.route_ids {
                add(rid, sv.kind, sw.trains_per_day);
            }
        }
    }
    (traffic, main_stretch)
}

/// `cap` with its holding points stood on the open line between its end stations' town approaches
/// (`holding_points_along`); any the open line cannot hold leave the stretch over capacity.
fn on_open_line(cap: StretchCapacity, length_m: f64, ends: [Option<f64>; 2], single_track: bool, params: &RailEraParams) -> StretchCapacity {
    let clear = |pop: Option<f64>| pop.map_or(0.0, station_approach_m);
    let span = holding_point_span_m(single_track, params);
    let along = holding_points_along(cap.holding_points, length_m, clear(ends[0]), clear(ends[1]), span);
    let over_capacity = cap.over_capacity || (along.len() as f64) < cap.holding_points;
    StretchCapacity { holding_points: along.len() as f64, holding_along_m: along, over_capacity, ..cap }
}

/// Every rail stretch's traffic, capacity, single/double track status, and open-line holding points,
/// by route id. (The TS memoises it per services array; compute it once per world.)
pub fn rail_stretch_capacities(state: &WorldState, params: &RailEraParams) -> FxHashMap<u32, RailStretchCapacity> {
    let (traffic, main_stretch) = stretch_trains(state, params);
    let pop_by_id: FxHashMap<u32, f64> = state.settlements.iter().map(|s| (s.id, s.population)).collect();
    let pop_of = |id: i32| u32::try_from(id).ok().and_then(|id| pop_by_id.get(&id).copied());
    let mut result: FxHashMap<u32, RailStretchCapacity> = FxHashMap::default();
    for r in state.routes.iter().filter(|r| r.medium == RouteMedium::Rail) {
        let (p, g) = traffic.get(&r.id).copied().unwrap_or((0.0, 0.0));
        let length_m = match r.length_meters {
            Some(lm) if crate::truthy(lm) && lm > 0.0 => lm,
            _ => approx_route_length_m(&r.coordinates),
        };
        let single_track = stretch_is_single_track(length_m, p, g, main_stretch.contains(&r.id), params);
        let cap = on_open_line(
            stretch_capacity(&StretchTraffic { length_m, passenger_trains_per_day: p, goods_trains_per_day: g, single_track }, params),
            length_m,
            [pop_of(r.from_settlement_id), pop_of(r.to_settlement_id)],
            single_track,
            params,
        );
        result.insert(
            r.id,
            RailStretchCapacity {
                capacity: cap,
                route_id: r.id,
                from_id: r.from_settlement_id,
                to_id: r.to_settlement_id,
                length_m,
                passenger_trains_per_day: p,
                goods_trains_per_day: g,
                single_track,
            },
        );
    }
    result
}
