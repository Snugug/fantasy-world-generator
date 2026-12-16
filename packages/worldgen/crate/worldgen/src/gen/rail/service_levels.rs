//! The services of a network with their trains a day.

use super::service_levels_goods::{derive_goods_services, goods_trains_per_day, GoodsServices};
use super::service_levels_passengers::{passenger_trains_per_day, service_level_context, stopping_trains_per_day, ServiceLevelContext};
use crate::core::rail_stations::rail_era_params::RailEraParams;
use crate::core::{RailService, RailServiceKind, RailServicePattern, Route, RouteMedium, WorldState};
use crate::gen::rail_service_patterns::{add_through_portions, derive_expresses, fold_short_workings};
use fmg_js::{JsMap, JsSet};
use rustc_hash::{FxHashMap, FxHashSet};

/// One way out of a station.
#[derive(Clone, Copy, Debug)]
pub struct RailAdj {
    pub to: u32,
    pub route: u32,
    pub km: f64,
}

/// A search state: (station, route arrived over; -1 at the start).
pub type RailStateKey = (u32, i32);

#[derive(Clone, Copy, Debug)]
struct StateNode {
    d: f64,
    prev_key: Option<RailStateKey>,
}

/// `a < b` on the keys as the text `${station}:${route}` (its order breaks ties).
fn key_lt(a: RailStateKey, b: RailStateKey) -> bool {
    format!("{}:{}", a.0, a.1) < format!("{}:{}", b.0, b.1)
}

/// The shortest runs by rail from a start station, without reversing.
pub struct ShortestByRail {
    start: u32,
    states: JsMap<RailStateKey, StateNode>,
    best_at_station: JsMap<u32, (f64, RailStateKey)>,
}

/// Shortest non-reversing km by rail from `start` to every station it reaches, running over
/// `(station, arrivingRoute)` states so trains never reverse in their middle.
pub fn shortest_by_rail(
    start: u32,
    adj: &FxHashMap<u32, Vec<RailAdj>>,
    can_continue: impl Fn(u32, u32, u32) -> bool,
) -> ShortestByRail {
    let start_key = (start, -1);
    let mut sbr = ShortestByRail { start, states: JsMap::default(), best_at_station: JsMap::default() };
    sbr.states.insert(start_key, StateNode { d: 0.0, prev_key: None });
    sbr.best_at_station.insert(start, (0.0, start_key));
    let mut done: FxHashSet<RailStateKey> = FxHashSet::default();
    while let Some(key) = sbr.nearest_open(&done) {
        done.insert(key);
        let d = sbr.states[&key].d;
        let Some(edges) = adj.get(&key.0) else { continue };
        for e in edges {
            if key.1 >= 0 && !can_continue(key.0, key.1 as u32, e.route) {
                continue;
            }
            sbr.reach(key, (e.to, e.route as i32), d + e.km);
        }
    }
    sbr
}

impl ShortestByRail {
    /// The open state nearest the start (ties: the least key).
    fn nearest_open(&self, done: &FxHashSet<RailStateKey>) -> Option<RailStateKey> {
        let mut best: Option<RailStateKey> = None;
        let mut best_d = f64::INFINITY;
        for (&k, st) in &self.states {
            if !done.contains(&k) && (st.d < best_d || (st.d == best_d && best.is_none_or(|bk| key_lt(k, bk)))) {
                best = Some(k);
                best_d = st.d;
            }
        }
        best
    }

    /// State `nk` reached from state `from` at `nd` km.
    fn reach(&mut self, from: RailStateKey, nk: RailStateKey, nd: f64) {
        let replace = match self.states.get(&nk) {
            None => true,
            Some(old) => nd < old.d - 1e-9 || ((nd - old.d).abs() <= 1e-9 && old.prev_key.is_some_and(|pk| key_lt(from, pk))),
        };
        if replace {
            self.states.insert(nk, StateNode { d: nd, prev_key: Some(from) });
        }
        let better = match self.best_at_station.get(&nk.0) {
            None => true,
            Some(&(pd, pk)) => nd < pd - 1e-9 || ((nd - pd).abs() <= 1e-9 && key_lt(nk, pk)),
        };
        if better {
            self.best_at_station.insert(nk.0, (nd, nk));
        }
    }

    /// The km to each station reached.
    pub fn dist(&self) -> impl Iterator<Item = (u32, f64)> + '_ {
        self.best_at_station.iter().map(|(&v, &(d, _))| (v, d))
    }

    /// The (stations, routes) of the shortest run to `target`, if it is a simple run from the start.
    pub fn path_to(&self, target: u32) -> Option<(Vec<u32>, Vec<u32>)> {
        let &(_, end_key) = self.best_at_station.get(&target)?;
        let mut stations: Vec<u32> = Vec::new();
        let mut routes: Vec<u32> = Vec::new();
        let mut k = Some(end_key);
        while let Some(kk) = k.filter(|_| stations.len() < 10_000) {
            let Some(node) = self.states.get(&kk) else { break };
            stations.push(kk.0);
            if kk.1 >= 0 {
                routes.push(kk.1 as u32);
            }
            k = node.prev_key;
        }
        stations.reverse();
        routes.reverse();
        let simple = stations.iter().collect::<FxHashSet<_>>().len() == stations.len();
        (stations.len() >= 2 && stations[0] == self.start && stations[stations.len() - 1] == target && simple)
            .then_some((stations, routes))
    }
}

/// The train services with their trains a day (rules in rail_service_patterns). Ids: the
/// passenger lines keep theirs, expresses follow, goods after them.
pub fn with_service_levels(
    state: &WorldState,
    passenger: &[RailService],
    rail_routes: &[&Route],
    ports: &JsSet<u32>,
    exporters: &JsSet<u32>,
    params: &RailEraParams,
) -> Vec<RailService> {
    let ctx = service_level_context(state, Some(rail_routes), ports);
    let mut stopping = fold_short_workings(
        passenger
            .iter()
            .map(|sv| RailService { kind: RailServiceKind::Passenger, trains_per_day: 0.0, ..sv.clone() })
            .collect(),
    );
    let expresses = derive_expresses(&stopping, rail_routes, params, &ctx);
    let express_list: Vec<&RailService> = expresses.iter().filter(|sv| sv.pattern == Some(RailServicePattern::Express)).collect();
    for sv in stopping.iter_mut() {
        sv.trains_per_day = passenger_trains_per_day(sv, params, &ctx, &express_list);
        for sw in sv.short_workings.iter_mut().flatten() {
            sw.trains_per_day = stopping_trains_per_day(&sw.station_ids, &sw.route_ids, params, &ctx, &express_list);
        }
    }
    add_through_portions(&mut stopping, &expresses, params, &ctx);
    let mut out: Vec<RailService> = stopping;
    out.extend(expresses);
    let mut goods = fold_short_workings(derive_goods_services(&out, rail_routes, exporters, params, &ctx));
    let restored = restore_pick_up_goods(&out, &goods, rail_routes, params, &ctx);
    goods.extend(restored);
    for sv in goods.iter_mut().filter(|sv| sv.short_workings.is_some()) {
        for sw in sv.short_workings.iter_mut().flatten() {
            sw.trains_per_day = goods_trains_per_day(&sw.station_ids, &sw.route_ids, &[], params, &ctx);
        }
        sv.trains_per_day = goods_trains_per_day(&sv.station_ids, &sv.route_ids, sv.short_workings.as_deref().unwrap_or(&[]), params, &ctx);
    }
    out.extend(goods);
    out
}

/// Rule 1 can fold a pick-up goods service that overhangs a bulk service by one stretch into its
/// short workings, leaving that stretch without a goods service of its own: a one-stretch pick-up
/// goods service for each passenger stretch left uncovered.
fn restore_pick_up_goods(
    out: &[RailService],
    goods: &[RailService],
    rail_routes: &[&Route],
    params: &RailEraParams,
    ctx: &ServiceLevelContext,
) -> Vec<RailService> {
    let mut covered: FxHashSet<u32> = goods.iter().flat_map(|sv| sv.route_ids.iter().copied()).collect();
    let rail_by_id: FxHashMap<u32, &Route> =
        rail_routes.iter().filter(|r| r.medium == RouteMedium::Rail).map(|&r| (r.id, r)).collect();
    let first_id = out.iter().chain(goods).map(|s| s.id + 1).max().unwrap_or(0);
    let mut extra = GoodsServices::new(first_id, params, ctx);
    for &rid in out.iter().filter(|sv| sv.kind == RailServiceKind::Passenger).flat_map(|sv| &sv.route_ids) {
        let Some(r) = rail_by_id.get(&rid).filter(|_| !covered.contains(&rid)) else { continue };
        if r.from_settlement_id != r.to_settlement_id {
            covered.insert(rid);
            extra.push(vec![r.from_settlement_id as u32, r.to_settlement_id as u32], vec![rid]);
        }
    }
    extra.out
}

/// `km` to the power `gamma`, as `exp(gamma · ln km)`.
pub fn pow_km(km: f64, gamma: f64) -> f64 {
    f64::exp(gamma * f64::ln(km))
}
