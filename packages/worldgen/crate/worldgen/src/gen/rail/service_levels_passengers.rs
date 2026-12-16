//! Port of packages/generator/src/rail/service-levels-passengers.ts.
//!
//! Passenger trains a day: riders on the busiest section of a service (see the TS file for the
//! rules and their sources).
//!
//! The TS default arguments (`params = VICTORIAN_RAIL_PARAMS`, `ctx = serviceLevelContext(state)`,
//! `services = state.railServices ?? []`) are explicit here: the transport stage always passes them.
//! The TS module cache `contexts` (WeakMap<WorldState, ServiceLevelContext>, used only when the
//! context is built from the defaults) is not kept: a caller that wants to reuse a context owns it.

use super::service_levels::pow_km;
use crate::core::geo::flat_line_meters;
use crate::core::ontology::resolve_style_default_wall_topology::resolve_settlement_scale_band;
use crate::core::rail_stations::rail_era_params::RailEraParams;
use crate::core::{RailService, RailServicePattern, RailShortWorking, Route, RouteMedium, Settlement, SettlementScaleBand, WorldState};
use fmg_js::JsSet;
use rustc_hash::{FxHashMap, FxHashSet};

/// `Pick<RailService, 'stationIds' | 'routeIds' | 'pattern' | 'shortWorkings'>`: a service or a
/// short working (which has neither a pattern nor short workings).
pub trait ServiceStops {
    fn station_ids(&self) -> &[u32];
    fn route_ids(&self) -> &[u32];
    fn pattern(&self) -> Option<RailServicePattern> {
        None
    }
    fn short_workings(&self) -> &[RailShortWorking] {
        &[]
    }
}

impl ServiceStops for RailService {
    fn station_ids(&self) -> &[u32] {
        &self.station_ids
    }
    fn route_ids(&self) -> &[u32] {
        &self.route_ids
    }
    fn pattern(&self) -> Option<RailServicePattern> {
        self.pattern
    }
    fn short_workings(&self) -> &[RailShortWorking] {
        self.short_workings.as_deref().unwrap_or(&[])
    }
}

impl ServiceStops for RailShortWorking {
    fn station_ids(&self) -> &[u32] {
        &self.station_ids
    }
    fn route_ids(&self) -> &[u32] {
        &self.route_ids
    }
}

/// The calibration of the demand constant k (Liverpool & Manchester, 1831).
pub struct DemandCalibration {
    pub population_a: f64,
    pub population_b: f64,
    pub km: f64,
    pub trips_per_day_each_way: f64,
}

pub const DEMAND_CALIBRATION: DemandCalibration =
    DemandCalibration { population_a: 165_000.0, population_b: 142_000.0, km: 50.0, trips_per_day_each_way: 610.0 };

/// Pairs nearer than this along the line count as this far apart (the gravity model's d_0) [E].
pub const DEMAND_MIN_KM: f64 = 5.0;

/// Days in the year the yearly goods tonnes are spread over.
pub const DAYS_PER_YEAR: f64 = 365.0;

/// k from the calibration, for the era's gamma.
pub fn calibrated_demand_k(params: &RailEraParams) -> f64 {
    let c = &DEMAND_CALIBRATION;
    (c.trips_per_day_each_way * pow_km(c.km, params.demand_gamma)) / (c.population_a * c.population_b)
}

/// The k in use: the era's `demandK` where one is set (above 0), else the calibrated one.
pub fn demand_k(params: &RailEraParams) -> f64 {
    if params.demand_k > 0.0 {
        params.demand_k
    } else {
        calibrated_demand_k(params)
    }
}

/// Rail trips a day one way between towns of `pop_a` and `pop_b` people `km` apart along the line.
pub fn gravity_trips_per_day(pop_a: f64, pop_b: f64, km: f64, params: &RailEraParams) -> f64 {
    (demand_k(params) * pop_a * pop_b) / pow_km(f64::max(DEMAND_MIN_KM, km), params.demand_gamma)
}

/// Passengers one train carries over the day: seats a carriage x carriages x load factor.
pub fn passengers_per_train(params: &RailEraParams) -> f64 {
    params.seats_per_carriage * params.carriages_per_train * params.load_factor
}

/// What the service levels read from a world: its settlements and its rail stretches' lengths, looked up once.
pub struct ServiceLevelContext<'a> {
    by_id: FxHashMap<u32, &'a Settlement>,
    km: FxHashMap<u32, f64>,
    ends: FxHashMap<u32, (u32, u32)>,
    /// Stations that are water ports.
    pub ports: &'a JsSet<u32>,
}

impl<'a> ServiceLevelContext<'a> {
    pub fn settlement(&self, id: u32) -> Option<&'a Settlement> {
        self.by_id.get(&id).copied()
    }
    /// Length of rail route `id`, km (None for a route that is not rail).
    pub fn route_km(&self, id: u32) -> Option<f64> {
        self.km.get(&id).copied()
    }
    /// The two stations of rail route `id`.
    pub fn route_ends(&self, id: u32) -> Option<(u32, u32)> {
        self.ends.get(&id).copied()
    }
}

/// The lookups for `state`. `rail_routes` None = the world's routes; the planner passes the routes
/// it has just laid (not yet in `state.routes`).
pub fn service_level_context<'a>(state: &'a WorldState, rail_routes: Option<&[&Route]>, ports: &'a JsSet<u32>) -> ServiceLevelContext<'a> {
    let r = state.meta.planet_radius_meters;
    let mut by_id: FxHashMap<u32, &'a Settlement> = FxHashMap::default();
    for s in &state.settlements {
        by_id.insert(s.id, s);
    }
    let mut km = FxHashMap::default();
    let mut ends = FxHashMap::default();
    let mut add = |route: &Route| {
        if route.medium != RouteMedium::Rail {
            return;
        }
        let m = match route.length_meters {
            Some(m) => m,
            None => flat_line_meters(&route.coordinates, r),
        };
        km.insert(route.id, m / 1000.0);
        // Rail routes join settlements (ids >= 0).
        ends.insert(route.id, (route.from_settlement_id as u32, route.to_settlement_id as u32));
    };
    match rail_routes {
        Some(list) => list.iter().for_each(|r| add(r)),
        None => state.routes.iter().for_each(&mut add),
    }
    ServiceLevelContext { by_id, km, ends, ports }
}

/// Km from the service's first station to each of its stations (its calls), along its routes.
pub fn km_along(station_ids: &[u32], route_ids: &[u32], ctx: &ServiceLevelContext) -> Vec<f64> {
    let n = station_ids.len();
    if route_ids.len() as i64 == n as i64 - 1 {
        let mut at = vec![0.0];
        for i in 1..n {
            at.push(at[i - 1] + ctx.route_km(route_ids[i - 1]).unwrap_or(0.0));
        }
        return at;
    }
    let mut at = vec![0.0];
    let mut km = 0.0;
    // `stationIds[0]` (undefined when empty: never compared then, the loop stops at once).
    let mut v: i64 = station_ids.first().map_or(-1, |&x| x as i64);
    for &id in route_ids {
        if at.len() >= n {
            break;
        }
        let ends = ctx.route_ends(id);
        km += ctx.route_km(id).unwrap_or(0.0);
        if let Some((e0, e1)) = ends {
            v = if e0 as i64 == v { e1 as i64 } else { e0 as i64 };
        }
        if v == station_ids[at.len()] as i64 {
            at.push(km);
        }
    }
    while at.len() < n {
        at.push(km);
    }
    at
}

/// Whether a service is a main line (the floor rule): it joins a city to at least one other town or city.
pub fn is_main_line(station_ids: &[u32], ctx: &ServiceLevelContext) -> bool {
    let mut city = false;
    let mut towns = 0;
    for &id in station_ids {
        let Some(s) = ctx.settlement(id) else { continue };
        let band = resolve_settlement_scale_band(s.population, s.administrative_tier);
        if band == SettlementScaleBand::City || band == SettlementScaleBand::Metropolis {
            city = true;
        }
        if band != SettlementScaleBand::Village {
            towns += 1;
        }
    }
    city && towns >= 2
}

/// Passengers a day one way over the service's busiest section. `pair_share(i, j)`: share of the
/// trips between calls i < j this service carries; all of them when None.
pub fn busiest_section_passengers(
    station_ids: &[u32],
    route_ids: &[u32],
    params: &RailEraParams,
    ctx: &ServiceLevelContext,
    pair_share: Option<&dyn Fn(usize, usize) -> f64>,
) -> f64 {
    let n = station_ids.len();
    if n < 2 {
        return 0.0;
    }
    let at = km_along(station_ids, route_ids, ctx);
    let pop: Vec<f64> = station_ids.iter().map(|&id| ctx.settlement(id).map_or(0.0, |s| s.population)).collect();
    // Section k lies between stations k and k+1; a pair i < j loads sections i..j-1 (difference array).
    let mut diff = vec![0.0f64; n];
    for i in 0..n {
        for j in i + 1..n {
            let t = gravity_trips_per_day(pop[i], pop[j], at[j] - at[i], params) * pair_share.map_or(1.0, |f| f(i, j));
            diff[i] += t;
            diff[j] -= t;
        }
    }
    let mut load = 0.0;
    let mut max = 0.0;
    for d in &diff[..n - 1] {
        load += d;
        if load > max {
            max = load;
        }
    }
    max
}

/// Passenger trains a day each way (all-stations: max-load rule with its floor and cap; express:
/// `express_trains_per_day`). `services` are the world's services (the expresses are read from them).
pub fn passenger_trains_per_day<S: ServiceStops + ?Sized>(
    service: &S,
    params: &RailEraParams,
    ctx: &ServiceLevelContext,
    services: &[RailService],
) -> f64 {
    if service.pattern() == Some(RailServicePattern::Express) {
        return express_trains_per_day(service.station_ids(), service.route_ids(), params, ctx);
    }
    let expresses: Vec<&RailService> = services.iter().filter(|sv| sv.pattern == Some(RailServicePattern::Express)).collect();
    let own = |stations: &[u32], routes: &[u32]| -> f64 {
        let share = if !expresses.is_empty() { express_riders_share(stations, routes, &expresses, params) } else { None };
        let busiest = match &share {
            Some(sh) => busiest_section_passengers(stations, routes, params, ctx, Some(&|i, j| sh.share(i, j))),
            None => busiest_section_passengers(stations, routes, params, ctx, None),
        };
        let demand = (busiest / passengers_per_train(params)).ceil();
        let floor = f64::max(
            params.min_stopping_trains,
            if is_main_line(stations, ctx) { params.min_passenger_trains_main } else { params.min_passenger_trains_branch },
        );
        f64::min(params.max_passenger_trains, f64::max(floor, demand))
    };
    let mut trains = own(service.station_ids(), service.route_ids());
    for sw in service.short_workings() {
        trains = f64::max(trains, own(&sw.station_ids, &sw.route_ids));
    }
    trains
}

/// Express trains a day each way: `expressDemandShare` of the trips among its calls over its busiest
/// section, in trains (ceil), at least 1 and at most `maxExpressTrains`.
pub fn express_trains_per_day(station_ids: &[u32], route_ids: &[u32], params: &RailEraParams, ctx: &ServiceLevelContext) -> f64 {
    let riders = params.express_demand_share * busiest_section_passengers(station_ids, route_ids, params, ctx, None);
    f64::min(params.max_express_trains, f64::max(1.0, (riders / passengers_per_train(params)).ceil()))
}

/// `expressRidersShare`'s returned closure: what it captured.
struct ExpressRidersShare<'s> {
    station_ids: &'s [u32],
    route_ids: &'s [u32],
    /// Per express over the service: its calls and its routes.
    covers: Vec<(FxHashSet<u32>, FxHashSet<u32>)>,
    rest: f64,
}

impl ExpressRidersShare<'_> {
    fn share(&self, i: usize, j: usize) -> f64 {
        let a = self.station_ids[i];
        let b = self.station_ids[j];
        for (calls, routes) in &self.covers {
            if !calls.contains(&a) || !calls.contains(&b) {
                continue;
            }
            let mut all = true;
            let mut k = i;
            while k < j && all {
                all = routes.contains(&self.route_ids[k]);
                k += 1;
            }
            if all {
                return self.rest;
            }
        }
        1.0
    }
}

/// For an all-stations service, the share of the trips between its stations i and j that its own
/// trains carry: 1 - expressDemandShare where an express covers them, 1 otherwise.
fn express_riders_share<'s>(
    station_ids: &'s [u32],
    route_ids: &'s [u32],
    expresses: &[&RailService],
    params: &RailEraParams,
) -> Option<ExpressRidersShare<'s>> {
    let mine: Vec<&&RailService> = expresses.iter().filter(|x| route_ids.iter().any(|r| x.route_ids.contains(r))).collect();
    if mine.is_empty() || route_ids.len() as i64 != station_ids.len() as i64 - 1 {
        return None;
    }
    let covers = mine
        .iter()
        .map(|x| (x.station_ids.iter().copied().collect::<FxHashSet<u32>>(), x.route_ids.iter().copied().collect::<FxHashSet<u32>>()))
        .collect();
    Some(ExpressRidersShare { station_ids, route_ids, covers, rest: 1.0 - params.express_demand_share })
}
