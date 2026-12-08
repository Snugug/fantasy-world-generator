//! Port of packages/generator/src/rail/service-levels.ts.
//!
//! The services of a network with their trains a day.

use super::service_levels_goods::{derive_goods_services, goods_trains_per_day};
use super::service_levels_passengers::{passenger_trains_per_day, service_level_context};
use crate::core::rail_stations::rail_era_params::RailEraParams;
use crate::core::{RailService, RailServiceKind, Route, RouteMedium, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::{det_exp, det_log};
use crate::gen::rail_service_patterns::{add_through_portions, derive_expresses, fold_short_workings};
use fmg_js::{JsMap, JsSet};
use rustc_hash::{FxHashMap, FxHashSet};

/// One way out of a station (`adj` entry of `shortestByRail`).
#[derive(Clone, Copy, Debug)]
pub struct RailAdj {
    pub to: u32,
    pub route: u32,
    pub km: f64,
}

/// A search state `${v}:${prevRoute}`.
pub type RailStateKey = (u32, i32);

#[derive(Clone, Copy, Debug)]
struct StateNode {
    v: u32,
    prev_route: i32,
    d: f64,
    prev_key: Option<RailStateKey>,
}

/// The TS string key `${v}:${route}` (its string order breaks ties).
fn key_str(k: RailStateKey) -> String {
    format!("{}:{}", k.0, k.1)
}

/// `a < b` on the string keys (ASCII: byte order is UTF-16 order).
fn key_lt(a: RailStateKey, b: RailStateKey) -> bool {
    key_str(a) < key_str(b)
}

/// `shortestByRail`'s result: `dist` and the state `pathTo` reads.
pub struct ShortestByRail {
    pub dist: JsMap<u32, f64>,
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
    let mut states: JsMap<RailStateKey, StateNode> = JsMap::default();
    let start_key = (start, -1);
    states.insert(start_key, StateNode { v: start, prev_route: -1, d: 0.0, prev_key: None });
    let mut done: FxHashSet<RailStateKey> = FxHashSet::default();
    let mut best_at_station: JsMap<u32, (f64, RailStateKey)> = JsMap::default();
    best_at_station.insert(start, (0.0, start_key));
    loop {
        let mut best_key: Option<RailStateKey> = None;
        let mut best_d = f64::INFINITY;
        for (&k, st) in &states {
            if done.contains(&k) {
                continue;
            }
            if st.d < best_d || (st.d == best_d && best_key.is_none_or(|bk| key_lt(k, bk))) {
                best_key = Some(k);
                best_d = st.d;
            }
        }
        let Some(best_key) = best_key else { break };
        done.insert(best_key);
        let cur = states[&best_key];
        let Some(edges) = adj.get(&cur.v) else { continue };
        for e in edges {
            if cur.prev_route >= 0 && !can_continue(cur.v, cur.prev_route as u32, e.route) {
                continue;
            }
            let nd = cur.d + e.km;
            let nk = (e.to, e.route as i32);
            let replace = match states.get(&nk) {
                None => true,
                // `bestKey < (old.prevKey ?? '')`: nothing is below ''.
                Some(old) => nd < old.d - 1e-9 || ((nd - old.d).abs() <= 1e-9 && old.prev_key.is_some_and(|pk| key_lt(best_key, pk))),
            };
            if replace {
                states.insert(nk, StateNode { v: e.to, prev_route: e.route as i32, d: nd, prev_key: Some(best_key) });
            }
            let better = match best_at_station.get(&e.to) {
                None => true,
                Some(&(pd, pk)) => nd < pd - 1e-9 || ((nd - pd).abs() <= 1e-9 && key_lt(nk, pk)),
            };
            if better {
                best_at_station.insert(e.to, (nd, nk));
            }
        }
    }
    let mut dist = JsMap::default();
    for (&v, &(d, _)) in &best_at_station {
        dist.insert(v, d);
    }
    ShortestByRail { dist, start, states, best_at_station }
}

impl ShortestByRail {
    /// `pathTo(target)`: (stations, routes), or None.
    pub fn path_to(&self, target: u32) -> Option<(Vec<u32>, Vec<u32>)> {
        let &(_, end_key) = self.best_at_station.get(&target)?;
        let mut stations: Vec<u32> = Vec::new();
        let mut routes: Vec<u32> = Vec::new();
        let mut k = Some(end_key);
        let mut guard = 0;
        while let Some(kk) = k {
            if guard >= 10_000 {
                break;
            }
            let Some(node) = self.states.get(&kk) else { break };
            stations.push(node.v);
            if node.prev_route >= 0 {
                routes.push(node.prev_route as u32);
            }
            k = node.prev_key;
            guard += 1;
        }
        stations.reverse();
        routes.reverse();
        if stations.len() < 2 || stations[0] != self.start || stations[stations.len() - 1] != target {
            return None;
        }
        // Guard against revisiting a station in a non-simple loop
        if stations.iter().collect::<FxHashSet<_>>().len() != stations.len() {
            return None;
        }
        Some((stations, routes))
    }
}

/// The train services with their trains a day (rules in rail-service-patterns.ts). Ids: the
/// passenger lines keep theirs, expresses follow, goods after them. (TS default
/// `params = VICTORIAN_RAIL_PARAMS`: pass `&VICTORIAN_RAIL_PARAMS`.)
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
    // `out` is [...stopping, ...expresses]; `passengerTrainsPerDay` reads only its expresses, so they
    // are passed alone (same list after its `pattern === 'express'` filter).
    for i in 0..stopping.len() {
        let t = passenger_trains_per_day(&stopping[i], params, &ctx, &expresses);
        stopping[i].trains_per_day = t;
        let n_sw = stopping[i].short_workings.as_ref().map_or(0, |v| v.len());
        for k in 0..n_sw {
            let t = passenger_trains_per_day(&stopping[i].short_workings.as_ref().unwrap()[k], params, &ctx, &expresses);
            stopping[i].short_workings.as_mut().unwrap()[k].trains_per_day = t;
        }
    }
    add_through_portions(&mut stopping, &expresses, params, &ctx);
    let mut out: Vec<RailService> = stopping;
    out.extend(expresses);
    let mut goods = fold_short_workings(derive_goods_services(&out, rail_routes, exporters, params, &ctx));
    // Rule 1 can fold a pick-up goods service that overhangs a bulk service by one stretch into its
    // `shortWorkings`, leaving that overhanging stretch without a top-level drawn goods service.
    // Restore a 1-stretch pick-up goods service for any passenger stretch left uncovered.
    let mut goods_covered: FxHashSet<u32> = goods.iter().flat_map(|sv| sv.route_ids.iter().copied()).collect();
    let mut rail_by_id: FxHashMap<u32, &Route> = FxHashMap::default();
    for &r in rail_routes {
        if r.medium == RouteMedium::Rail {
            rail_by_id.insert(r.id, r);
        }
    }
    let mut next_goods_id = out.iter().chain(goods.iter()).fold(-1.0f64, |m, s| fmg_js::max(m, s.id as f64)) + 1.0;
    for sv in &out {
        if sv.kind != RailServiceKind::Passenger {
            continue;
        }
        for &rid in &sv.route_ids {
            if goods_covered.contains(&rid) {
                continue;
            }
            let Some(r) = rail_by_id.get(&rid) else { continue };
            if r.from_settlement_id == r.to_settlement_id {
                continue;
            }
            goods_covered.insert(rid);
            let mut extra = RailService {
                id: next_goods_id as u32,
                station_ids: vec![r.from_settlement_id as u32, r.to_settlement_id as u32],
                route_ids: vec![rid],
                kind: RailServiceKind::Goods,
                trains_per_day: 0.0,
                pattern: None,
                short_workings: None,
                through_portions: None,
            };
            next_goods_id += 1.0;
            extra.trains_per_day = goods_trains_per_day(&extra, params, &ctx);
            goods.push(extra);
        }
    }
    for sv in goods.iter_mut() {
        let Some(sws) = sv.short_workings.as_ref() else { continue };
        let ts: Vec<f64> = sws.iter().map(|sw| goods_trains_per_day(sw, params, &ctx)).collect();
        for (sw, t) in sv.short_workings.as_mut().unwrap().iter_mut().zip(ts) {
            sw.trains_per_day = t;
        }
        sv.trains_per_day = goods_trains_per_day(&*sv, params, &ctx);
    }
    out.extend(goods);
    out
}

pub fn pow_km(km: f64, gamma: f64) -> f64 {
    det_exp(gamma * det_log(km))
}

pub fn line_meters(coords: &[f32], r: f64) -> f64 {
    let mut m = 0.0;
    let mut i = 2;
    while i + 1 < coords.len() {
        m += haversine_meters(coords[i - 2] as f64, coords[i - 1] as f64, coords[i] as f64, coords[i + 1] as f64, r);
        i += 2;
    }
    m
}
