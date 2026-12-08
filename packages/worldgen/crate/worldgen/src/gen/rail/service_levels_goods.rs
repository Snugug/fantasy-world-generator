//! Port of packages/generator/src/rail/service-levels-goods.ts.
//!
//! Goods trains a day, and the goods services a network needs.

use super::service_levels::{pow_km, shortest_by_rail, RailAdj};
use super::service_levels_passengers::{km_along, ServiceLevelContext, ServiceStops, DAYS_PER_YEAR, DEMAND_MIN_KM};
use crate::core::rail_stations::rail_era_params::RailEraParams;
use crate::core::{RailService, RailServiceKind, RailServicePattern, Route, RouteMedium, Settlement};
use crate::gen::bulk_exporters::BULK_EXPORT_GOODS;
use crate::gen::det_math::det_acos;
use crate::gen::rail_services::{leaving_direction, JUNCTION_RUN_ON_MAX_TURN_DEG, THROUGH_RUNNING_MAX_TURN_DEG};
use fmg_js::sort::{sort_default_str, v8_sort_copy};
use fmg_js::{JsSet, JsObject};
use rustc_hash::{FxHashMap, FxHashSet};
use std::f64::consts::PI;

/// `BULK_EXPORT_GOODS` as strings.
fn bulk_goods() -> impl Iterator<Item = &'static str> {
    BULK_EXPORT_GOODS.iter().map(|g| -> &'static str { g.as_ref() })
}

/// `surplusDeficit[g] ?? 0`.
#[inline]
fn sd(m: &JsObject<f64>, g: &str) -> f64 {
    m.get(g).copied().unwrap_or(0.0)
}

/// Goods tonnes a day one way over the service's busiest section (see the TS doc for the flows).
pub fn busiest_section_goods_tonnes(station_ids: &[u32], route_ids: &[u32], params: &RailEraParams, ctx: &ServiceLevelContext) -> f64 {
    let n = station_ids.len();
    if n < 2 {
        return 0.0;
    }
    let at = km_along(station_ids, route_ids, ctx);
    let towns: Vec<Option<&Settlement>> = station_ids.iter().map(|&id| ctx.settlement(id)).collect();
    let mut port_idx: Vec<usize> = Vec::new();
    for (i, id) in station_ids.iter().enumerate() {
        if ctx.ports.contains(id) {
            port_idx.push(i);
        }
    }
    let bulk: FxHashSet<&str> = bulk_goods().collect();
    let mut goods: JsSet<String> = JsSet::default();
    for s in towns.iter().flatten() {
        for (g, _) in s.economy.surplus_deficit.iter() {
            if !goods.contains(g.as_ref()) {
                goods.insert(g.into_owned());
            }
        }
    }
    // Forward (towards the last station) and back, tonnes a year, as difference arrays over sections.
    let mut fwd = vec![0.0f64; n];
    let mut back = vec![0.0f64; n];
    let carry = |fwd: &mut Vec<f64>, back: &mut Vec<f64>, i: usize, j: usize, t: f64| {
        if t <= 0.0 || i == j {
            return;
        }
        let (arr, lo, hi) = if i < j { (fwd, i, j) } else { (back, j, i) };
        arr[lo] += t;
        arr[hi] -= t;
    };
    let mut decay_m = vec![0.0f64; n * n];
    for i in 0..n {
        for j in i + 1..n {
            let d = 1.0 / pow_km(fmg_js::max(DEMAND_MIN_KM, at[j] - at[i]), params.demand_gamma);
            decay_m[i * n + j] = d;
            decay_m[j * n + i] = d;
        }
    }
    let decay = |i: usize, j: usize| -> f64 { decay_m[i * n + j] };
    let mut sorted: Vec<String> = goods.into_iter().collect();
    sort_default_str(&mut sorted);
    for g in &sorted {
        let net: Vec<f64> = towns.iter().map(|s| s.map_or(0.0, |s| sd(&s.economy.surplus_deficit, g))).collect();
        let mut spare: Vec<f64> = net.iter().map(|&v| fmg_js::max(0.0, v)).collect();
        if bulk.contains(g.as_str()) && !port_idx.is_empty() {
            for i in 0..n {
                if spare[i] <= 0.0 || ctx.ports.contains(&station_ids[i]) {
                    continue;
                }
                let mut p = port_idx[0];
                for &q in &port_idx {
                    if (at[q] - at[i]).abs() < (at[p] - at[i]).abs() {
                        p = q;
                    }
                }
                carry(&mut fwd, &mut back, i, p, spare[i]);
                spare[i] = 0.0;
            }
        }
        let short: Vec<f64> = net.iter().map(|&v| fmg_js::max(0.0, -v)).collect();
        let total_spare = spare.iter().fold(0.0, |a, &b| a + b);
        let total_short = short.iter().fold(0.0, |a, &b| a + b);
        let moved = fmg_js::min(total_spare, total_short);
        if moved <= 0.0 {
            continue;
        }
        for i in 0..n {
            if spare[i] <= 0.0 {
                continue;
            }
            let mut pull = 0.0;
            for j in 0..n {
                if j != i && short[j] > 0.0 {
                    pull += short[j] * decay(i, j);
                }
            }
            if pull <= 0.0 {
                continue;
            }
            let out = (moved * spare[i]) / total_spare;
            for j in 0..n {
                if j != i && short[j] > 0.0 {
                    carry(&mut fwd, &mut back, i, j, (out * short[j] * decay(i, j)) / pull);
                }
            }
        }
    }
    let mut f = 0.0;
    let mut b = 0.0;
    let mut max = 0.0;
    for k in 0..n - 1 {
        f += fwd[k];
        b += back[k];
        max = fmg_js::max_n(&[max, f, b]);
    }
    max / DAYS_PER_YEAR
}

/// Goods trains a day each way: ceil(busiest section's tonnes a day / a goods train's load), at least
/// the pick-up goods; at least what each of its short workings would run.
pub fn goods_trains_per_day<S: ServiceStops + ?Sized>(service: &S, params: &RailEraParams, ctx: &ServiceLevelContext) -> f64 {
    let own = |stations: &[u32], routes: &[u32]| -> f64 {
        fmg_js::max(
            params.min_goods_trains,
            (busiest_section_goods_tonnes(stations, routes, params, ctx) / params.goods_tonnes_per_train).ceil(),
        )
    };
    let mut trains = own(service.station_ids(), service.route_ids());
    for sw in service.short_workings() {
        trains = fmg_js::max(trains, own(&sw.station_ids, &sw.route_ids));
    }
    trains
}

/// Bulk goods tonnes a year a settlement has to spare (BULK_EXPORT_GOODS).
fn bulk_spare(s: &Settlement) -> f64 {
    let mut t = 0.0;
    for g in bulk_goods() {
        t += fmg_js::max(0.0, sd(&s.economy.surplus_deficit, g));
    }
    t
}

fn dir_turn_deg(a: [f64; 2], b: [f64; 2]) -> f64 {
    180.0 - det_acos(fmg_js::max(-1.0, fmg_js::min(1.0, a[0] * b[0] + a[1] * b[1]))) * (180.0 / PI)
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
    let mut out: Vec<RailService> = Vec::new();
    let mut next_id = passenger.iter().fold(-1.0f64, |m, s| fmg_js::max(m, s.id as f64)) + 1.0;
    let mut push = |out: &mut Vec<RailService>, station_ids: Vec<u32>, route_ids: Vec<u32>| {
        let mut sv = RailService {
            id: next_id as u32,
            station_ids,
            route_ids,
            kind: RailServiceKind::Goods,
            trains_per_day: 0.0,
            pattern: None,
            short_workings: None,
            through_portions: None,
        };
        next_id += 1.0;
        sv.trains_per_day = goods_trains_per_day(&sv, params, ctx);
        out.push(sv);
    };

    // ---- Pick-up goods.
    let mut claimed: FxHashSet<u32> = FxHashSet::default();
    for sv in passenger {
        // Along the all-stations services.
        if sv.pattern == Some(RailServicePattern::Express) {
            continue;
        }
        let mut stations: Vec<u32> = Vec::new();
        let mut routes: Vec<u32> = Vec::new();
        for k in 0..sv.route_ids.len() {
            let r = sv.route_ids[k];
            if claimed.contains(&r) || ctx.route_km(r).is_none() {
                // flush()
                if !routes.is_empty() {
                    push(&mut out, std::mem::take(&mut stations), std::mem::take(&mut routes));
                }
                stations.clear();
                routes.clear();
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
            push(&mut out, stations, routes);
        }
    }
    let settled = |id: i32| id >= 0 && ctx.settlement(id as u32).is_some();
    let usable: Vec<&Route> = rail_routes
        .iter()
        .copied()
        .filter(|r| r.medium == RouteMedium::Rail && r.from_settlement_id != r.to_settlement_id && settled(r.from_settlement_id) && settled(r.to_settlement_id))
        .collect();
    for r in &usable {
        if claimed.contains(&r.id) {
            continue;
        }
        claimed.insert(r.id);
        push(&mut out, vec![r.from_settlement_id as u32, r.to_settlement_id as u32], vec![r.id]);
    }

    // ---- Bulk goods, exporter to market (without reversing in the middle of a run).
    let mut adj: FxHashMap<u32, Vec<RailAdj>> = FxHashMap::default();
    let mut track_dir: FxHashMap<(u32, u32), [f64; 2]> = FxHashMap::default();
    let mut facing_dir: FxHashMap<(u32, u32), [f64; 2]> = FxHashMap::default();
    for r in &usable {
        let km = ctx.route_km(r.id).unwrap_or(f64::NAN);
        let (from, to) = (r.from_settlement_id as u32, r.to_settlement_id as u32);
        adj.entry(from).or_default().push(RailAdj { to, route: r.id, km });
        adj.entry(to).or_default().push(RailAdj { to: from, route: r.id, km });
        for sid in [from, to] {
            let Some(s) = ctx.settlement(sid) else { continue };
            let k = (sid, r.id);
            track_dir.insert(k, leaving_direction(&r.coordinates, s.lon, s.lat, 0.5));
            facing_dir.insert(k, leaving_direction(&r.coordinates, s.lon, s.lat, 1.5));
        }
    }
    let can_continue = |v: u32, prev_route: u32, next_route: u32| -> bool {
        if prev_route == next_route {
            return false;
        }
        let (Some(&da), Some(&db)) = (track_dir.get(&(v, prev_route)), track_dir.get(&(v, next_route))) else { return true };
        if dir_turn_deg(da, db) > THROUGH_RUNNING_MAX_TURN_DEG {
            return false;
        }
        if adj.get(&v).map_or(0, |a| a.len()) >= 3 {
            if let (Some(&fa), Some(&fb)) = (facing_dir.get(&(v, prev_route)), facing_dir.get(&(v, next_route))) {
                if dir_turn_deg(fa, fb) > JUNCTION_RUN_ON_MAX_TURN_DEG {
                    return false;
                }
            }
        }
        true
    };
    let mut sorted_exporters: Vec<u32> = exporters.iter().copied().collect();
    v8_sort_copy(&mut sorted_exporters, |a, b| a as f64 - b as f64);
    for e in sorted_exporters {
        if !adj.contains_key(&e) || ctx.ports.contains(&e) {
            continue;
        }
        let from = ctx.settlement(e).unwrap();
        if bulk_spare(from) <= 0.0 {
            continue;
        }
        let sbr = shortest_by_rail(e, &adj, &can_continue);
        let mut market: i64 = -1;
        let mut ports = false;
        let mut best = f64::NEG_INFINITY;
        let mut dist: Vec<(u32, f64)> = sbr.dist.iter().map(|(&v, &d)| (v, d)).collect();
        v8_sort_copy(&mut dist, |x, y| x.0 as f64 - y.0 as f64);
        for (v, d) in dist {
            if v == e {
                continue;
            }
            if ctx.ports.contains(&v) {
                if !ports || -d > best {
                    ports = true;
                    best = -d;
                    market = v as i64;
                }
                continue;
            }
            if ports {
                continue;
            }
            let Some(s) = ctx.settlement(v) else { continue };
            let mut take = 0.0;
            for g in bulk_goods() {
                take += fmg_js::min(
                    fmg_js::max(0.0, sd(&from.economy.surplus_deficit, g)),
                    fmg_js::max(0.0, -sd(&s.economy.surplus_deficit, g)),
                );
            }
            let score = take / pow_km(fmg_js::max(DEMAND_MIN_KM, d), params.demand_gamma);
            if take > 0.0 && score > best {
                best = score;
                market = v as i64;
            }
        }
        if market < 0 {
            continue;
        }
        let Some((stations, routes)) = sbr.path_to(market as u32) else { continue };
        if routes.is_empty() {
            continue;
        }
        push(&mut out, stations, routes);
    }
    out
}

