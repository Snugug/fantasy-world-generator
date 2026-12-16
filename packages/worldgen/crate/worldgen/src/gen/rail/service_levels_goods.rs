//! Goods trains a day, and the goods services a network needs.

use super::service_levels::{pow_km, shortest_by_rail, RailAdj, ShortestByRail};
use super::service_levels_passengers::{km_along, ServiceLevelContext, DAYS_PER_YEAR, DEMAND_MIN_KM};
use super::services_geometry::{leaving_direction, turn_between};
use super::services_rules::{JUNCTION_RUN_ON_MAX_TURN_DEG, THROUGH_RUNNING_MAX_TURN_DEG};
use crate::core::rail_stations::rail_era_params::RailEraParams;
use crate::core::{RailService, RailServiceKind, RailServicePattern, RailShortWorking, Route, RouteMedium, Settlement};
use crate::gen::bulk_exporters::BULK_EXPORT_GOODS;
use fmg_js::{JsObject, JsSet};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeSet;

/// Surplus (above 0) or deficit of good `g`, tonnes a year.
#[inline]
fn sd(m: &JsObject<f64>, g: &str) -> f64 {
    m.get(g).copied().unwrap_or(0.0)
}

/// Goods tonnes a year carried each way over each section, as difference arrays.
struct GoodsFlows {
    fwd: Vec<f64>,
    back: Vec<f64>,
}

impl GoodsFlows {
    /// `t` tonnes from call `i` to call `j`.
    fn carry(&mut self, i: usize, j: usize, t: f64) {
        if t <= 0.0 || i == j {
            return;
        }
        let (arr, lo, hi) = if i < j { (&mut self.fwd, i, j) } else { (&mut self.back, j, i) };
        arr[lo] += t;
        arr[hi] -= t;
    }

    /// Bulk goods to spare go to the nearest port along the line.
    fn to_ports(&mut self, spare: &mut [f64], at: &[f64], port_idx: &[usize]) {
        for i in 0..spare.len() {
            if spare[i] <= 0.0 || port_idx.contains(&i) {
                continue;
            }
            let mut p = port_idx[0];
            for &q in port_idx {
                if (at[q] - at[i]).abs() < (at[p] - at[i]).abs() {
                    p = q;
                }
            }
            self.carry(i, p, spare[i]);
            spare[i] = 0.0;
        }
    }

    /// What can be moved of a good goes from the calls with some to spare to those short of it, by
    /// their shortfall and nearness (`decay`).
    fn to_markets(&mut self, spare: &[f64], short: &[f64], decay: &[f64]) {
        let n = spare.len();
        let total_spare = spare.iter().fold(0.0, |a, &b| a + b);
        let moved = f64::min(total_spare, short.iter().fold(0.0, |a, &b| a + b));
        if moved <= 0.0 {
            return;
        }
        for i in (0..n).filter(|&i| spare[i] > 0.0) {
            let takers = || (0..n).filter(move |&j| j != i && short[j] > 0.0);
            let pull = takers().fold(0.0, |p, j| p + short[j] * decay[i * n + j]);
            if pull <= 0.0 {
                continue;
            }
            let out = (moved * spare[i]) / total_spare;
            for j in takers() {
                self.carry(i, j, (out * short[j] * decay[i * n + j]) / pull);
            }
        }
    }

    /// The busiest section's tonnes a year, either way.
    fn busiest(&self) -> f64 {
        let (mut f, mut b, mut max) = (0.0, 0.0, 0.0);
        for k in 0..self.fwd.len() - 1 {
            f += self.fwd[k];
            b += self.back[k];
            max = f64::max(f64::max(max, f), b);
        }
        max
    }
}

/// Goods tonnes a day one way over the service's busiest section: bulk goods to the nearest port
/// on the line, the rest from calls with a surplus to calls short of it by a gravity rule.
pub fn busiest_section_goods_tonnes(station_ids: &[u32], route_ids: &[u32], params: &RailEraParams, ctx: &ServiceLevelContext) -> f64 {
    let n = station_ids.len();
    if n < 2 {
        return 0.0;
    }
    let at = km_along(station_ids, route_ids, ctx);
    let towns: Vec<Option<&Settlement>> = station_ids.iter().map(|&id| ctx.settlement(id)).collect();
    let port_idx: Vec<usize> = (0..n).filter(|&i| ctx.ports.contains(&station_ids[i])).collect();
    let goods: BTreeSet<String> =
        towns.iter().flatten().flat_map(|s| s.economy.surplus_deficit.iter().map(|(g, _)| g.into_owned())).collect();
    let mut decay = vec![0.0f64; n * n];
    for i in 0..n {
        for j in i + 1..n {
            let d = 1.0 / pow_km(f64::max(DEMAND_MIN_KM, at[j] - at[i]), params.demand_gamma);
            decay[i * n + j] = d;
            decay[j * n + i] = d;
        }
    }
    let mut flows = GoodsFlows { fwd: vec![0.0; n], back: vec![0.0; n] };
    for g in &goods {
        let net: Vec<f64> = towns.iter().map(|s| s.map_or(0.0, |s| sd(&s.economy.surplus_deficit, g))).collect();
        let mut spare: Vec<f64> = net.iter().map(|&v| f64::max(0.0, v)).collect();
        if BULK_EXPORT_GOODS.contains(&g.as_str()) && !port_idx.is_empty() {
            flows.to_ports(&mut spare, &at, &port_idx);
        }
        let short: Vec<f64> = net.iter().map(|&v| f64::max(0.0, -v)).collect();
        flows.to_markets(&spare, &short, &decay);
    }
    flows.busiest() / DAYS_PER_YEAR
}

/// Goods trains a day each way: ceil(busiest section's tonnes a day / a goods train's load), at least
/// the pick-up goods; at least what each of its `short_workings` would run.
pub fn goods_trains_per_day(
    station_ids: &[u32],
    route_ids: &[u32],
    short_workings: &[RailShortWorking],
    params: &RailEraParams,
    ctx: &ServiceLevelContext,
) -> f64 {
    let own = |stations: &[u32], routes: &[u32]| -> f64 {
        f64::max(params.min_goods_trains, (busiest_section_goods_tonnes(stations, routes, params, ctx) / params.goods_tonnes_per_train).ceil())
    };
    short_workings.iter().fold(own(station_ids, route_ids), |t, sw| f64::max(t, own(&sw.station_ids, &sw.route_ids)))
}

/// Goods services made one by one, numbered on from a first id, each with its trains a day.
pub struct GoodsServices<'c, 'a> {
    pub out: Vec<RailService>,
    next_id: u32,
    params: &'c RailEraParams,
    ctx: &'c ServiceLevelContext<'a>,
}

impl<'c, 'a> GoodsServices<'c, 'a> {
    pub fn new(first_id: u32, params: &'c RailEraParams, ctx: &'c ServiceLevelContext<'a>) -> Self {
        GoodsServices { out: Vec::new(), next_id: first_id, params, ctx }
    }

    pub fn push(&mut self, station_ids: Vec<u32>, route_ids: Vec<u32>) {
        let trains_per_day = goods_trains_per_day(&station_ids, &route_ids, &[], self.params, self.ctx);
        self.out.push(RailService {
            id: self.next_id,
            station_ids,
            route_ids,
            kind: RailServiceKind::Goods,
            trains_per_day,
            pattern: None,
            short_workings: None,
            through_portions: None,
        });
        self.next_id += 1;
    }

    /// Pick-up goods along the all-stations services: each run of their stretches no goods service has yet.
    fn pick_up_goods(&mut self, passenger: &[RailService], claimed: &mut FxHashSet<u32>) {
        for sv in passenger.iter().filter(|sv| sv.pattern != Some(RailServicePattern::Express)) {
            let (mut stations, mut routes): (Vec<u32>, Vec<u32>) = (Vec::new(), Vec::new());
            for (k, &r) in sv.route_ids.iter().enumerate() {
                if claimed.contains(&r) || self.ctx.route_km(r).is_none() {
                    if !routes.is_empty() {
                        self.push(std::mem::take(&mut stations), std::mem::take(&mut routes));
                    }
                    continue;
                }
                claimed.insert(r);
                if routes.is_empty() {
                    stations.push(sv.station_ids[k]);
                }
                routes.push(r);
                stations.push(sv.station_ids[k + 1]);
            }
            if !routes.is_empty() {
                self.push(stations, routes);
            }
        }
    }
}

/// Bulk goods tonnes a year a settlement has to spare.
fn bulk_spare(s: &Settlement) -> f64 {
    BULK_EXPORT_GOODS.iter().fold(0.0, |t, g| t + f64::max(0.0, sd(&s.economy.surplus_deficit, g)))
}

/// The goods services over the track the passenger services run on: pick-up goods over every
/// stretch, and bulk goods from each exporter to its market. Ids follow on from the highest
/// passenger service id.
pub fn derive_goods_services(
    passenger: &[RailService],
    rail_routes: &[&Route],
    exporters: &JsSet<u32>,
    params: &RailEraParams,
    ctx: &ServiceLevelContext,
) -> Vec<RailService> {
    let mut goods = GoodsServices::new(passenger.iter().map(|s| s.id + 1).max().unwrap_or(0), params, ctx);
    let mut claimed: FxHashSet<u32> = FxHashSet::default();
    goods.pick_up_goods(passenger, &mut claimed);
    let settled = |id: i32| id >= 0 && ctx.settlement(id as u32).is_some();
    let usable: Vec<&Route> = rail_routes
        .iter()
        .copied()
        .filter(|r| r.medium == RouteMedium::Rail && r.from_settlement_id != r.to_settlement_id && settled(r.from_settlement_id) && settled(r.to_settlement_id))
        .collect();
    for r in &usable {
        if claimed.insert(r.id) {
            goods.push(vec![r.from_settlement_id as u32, r.to_settlement_id as u32], vec![r.id]);
        }
    }
    let net = BulkNetwork::new(&usable, ctx);
    let mut sorted_exporters: Vec<u32> = exporters.iter().copied().collect();
    sorted_exporters.sort_unstable();
    for e in sorted_exporters {
        if !net.adj.contains_key(&e) || ctx.ports.contains(&e) {
            continue;
        }
        let from = ctx.settlement(e).unwrap();
        if bulk_spare(from) <= 0.0 {
            continue;
        }
        let sbr = shortest_by_rail(e, &net.adj, |v, p, n| net.can_continue(v, p, n));
        let Some(market) = market_for(e, from, &sbr, params, ctx) else { continue };
        if let Some((stations, routes)) = sbr.path_to(market).filter(|(_, routes)| !routes.is_empty()) {
            goods.push(stations, routes);
        }
    }
    goods.out
}

/// Where exporter `e`'s bulk goods go: the nearest port it reaches, else the town that takes most of
/// them for the distance.
fn market_for(e: u32, from: &Settlement, sbr: &ShortestByRail, params: &RailEraParams, ctx: &ServiceLevelContext) -> Option<u32> {
    let mut market = None;
    let mut ports = false;
    let mut best = f64::NEG_INFINITY;
    let mut dist: Vec<(u32, f64)> = sbr.dist().collect();
    dist.sort_by_key(|x| x.0);
    for (v, d) in dist.into_iter().filter(|x| x.0 != e) {
        if ctx.ports.contains(&v) {
            if !ports || -d > best {
                ports = true;
                best = -d;
                market = Some(v);
            }
            continue;
        }
        let Some(s) = ctx.settlement(v).filter(|_| !ports) else { continue };
        let take = BULK_EXPORT_GOODS.iter().fold(0.0, |t, g| {
            t + f64::min(f64::max(0.0, sd(&from.economy.surplus_deficit, g)), f64::max(0.0, -sd(&s.economy.surplus_deficit, g)))
        });
        let score = take / pow_km(f64::max(DEMAND_MIN_KM, d), params.demand_gamma);
        if take > 0.0 && score > best {
            best = score;
            market = Some(v);
        }
    }
    market
}

/// The rail network bulk goods run over, and the way each track leaves each of its stations.
struct BulkNetwork {
    adj: FxHashMap<u32, Vec<RailAdj>>,
    /// (track direction, facing direction) by (station, route).
    dirs: FxHashMap<(u32, u32), ([f64; 2], [f64; 2])>,
}

impl BulkNetwork {
    fn new(usable: &[&Route], ctx: &ServiceLevelContext) -> Self {
        let mut adj: FxHashMap<u32, Vec<RailAdj>> = FxHashMap::default();
        let mut dirs = FxHashMap::default();
        for r in usable {
            let km = ctx.route_km(r.id).unwrap_or(f64::NAN);
            let (from, to) = (r.from_settlement_id as u32, r.to_settlement_id as u32);
            adj.entry(from).or_default().push(RailAdj { to, route: r.id, km });
            adj.entry(to).or_default().push(RailAdj { to: from, route: r.id, km });
            for sid in [from, to] {
                let Some(s) = ctx.settlement(sid) else { continue };
                let c: &[f32] = &r.coordinates;
                dirs.insert((sid, r.id), (leaving_direction(c, s.lon, s.lat, 0.5), leaving_direction(c, s.lon, s.lat, 1.5)));
            }
        }
        BulkNetwork { adj, dirs }
    }

    /// Whether a train arriving at `v` over `prev_route` can run on over `next_route` without reversing.
    fn can_continue(&self, v: u32, prev_route: u32, next_route: u32) -> bool {
        if prev_route == next_route {
            return false;
        }
        let (Some(&(da, fa)), Some(&(db, fb))) = (self.dirs.get(&(v, prev_route)), self.dirs.get(&(v, next_route))) else {
            return true;
        };
        turn_between(da, db) <= THROUGH_RUNNING_MAX_TURN_DEG
            && (self.adj.get(&v).map_or(0, |a| a.len()) < 3 || turn_between(fa, fb) <= JUNCTION_RUN_ON_MAX_TURN_DEG)
    }
}
