//! Port of packages/generator/src/rail/traffic.ts.
//!
//! Rail traffic assigned again once the roads rail made are paved.

use crate::core::{LandRouteSurface, Route, RouteMedium, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::economy_trade::{mode_cost_per_tonne_km, TrafficByClass, TransportMode};
use crate::gen::land_routes::scale_traffic;
use crate::gen::rail_economics::{build_rail_economy_kept, rail_journey_cost, share_by_rail, RailEconomyCache};
use fmg_js::collections::js_map;
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};

struct Feeder {
    station_id: i64,
    leg_cost: f64,
}

struct RailSearch {
    meters: JsMap<i64, f64>,
    via: FxHashMap<i64, i64>,
}

/// Re-assigns `traffic.trade` and `traffic.administrative` on unpinned rail routes after road paving
/// (`paveForRail`) updates base-route surfaces so rail traffic matches the final transport graph.
///
/// `economies`: the world's economy cache (see `RailEconomyCache`).
pub fn refresh_rail_traffic(state: &WorldState, routes: &mut [Route], economies: &mut RailEconomyCache) {
    let rail_idx: Vec<usize> = (0..routes.len()).filter(|&i| routes[i].medium == RouteMedium::Rail).collect();
    if rail_idx.is_empty() {
        return;
    }
    let base_routes: Vec<Route> = routes
        .iter()
        .filter(|r| {
            r.to_rural_site_id.is_none()
                && (r.medium == RouteMedium::Land || r.medium == RouteMedium::Sea || r.medium == RouteMedium::River)
        })
        .cloned()
        .collect();
    let economy = build_rail_economy_kept(state, &base_routes, economies);
    let mesh = &state.mesh;
    let r_m = state.meta.planet_radius_meters;
    let mut links: FxHashMap<i64, Vec<(i64, f64)>> = FxHashMap::default();
    for &ri in &rail_idx {
        let r = &routes[ri];
        let mut m = 0.0;
        if r.cell_path.len() >= 2 {
            for i in 0..r.cell_path.len() - 1 {
                let u = r.cell_path[i] as usize;
                let v = r.cell_path[i + 1] as usize;
                m += haversine_meters(
                    mesh.cell_lon[u] as f64,
                    mesh.cell_lat[u] as f64,
                    mesh.cell_lon[v] as f64,
                    mesh.cell_lat[v] as f64,
                    r_m,
                );
            }
        } else {
            let c: &[f32] = &r.coordinates;
            let mut i = 2;
            while i < c.len() {
                m += haversine_meters(c[i - 2] as f64, c[i - 1] as f64, c[i] as f64, c[i + 1] as f64, r_m);
                i += 2;
            }
        }
        if m <= 0.0 {
            continue;
        }
        let (from, to) = (r.from_settlement_id as i64, r.to_settlement_id as i64);
        links.entry(from).or_default().push((to, m));
        links.entry(to).or_default().push((from, m));
    }
    // Best single-hop feeder from any non-station settlement to an adjacent rail station, matching
    // the feeder model used by `upgradeStationFeeders` (`railFeederTonnes`).
    let mut nearest_station: FxHashMap<i64, Feeder> = FxHashMap::default();
    for r in &base_routes {
        let mode = match r.medium {
            RouteMedium::Land => r.surface.map(|s| match s {
                LandRouteSurface::Trail => TransportMode::Trail,
                LandRouteSurface::UnpavedRoad => TransportMode::UnpavedRoad,
                LandRouteSurface::PavedRoad => TransportMode::PavedRoad,
            }),
            RouteMedium::Sea => Some(TransportMode::Sea),
            RouteMedium::River => Some(TransportMode::River),
            _ => None,
        };
        let Some(mode) = mode else { continue };
        let rate = mode_cost_per_tonne_km(mode);
        let mut km = 0.0;
        let c: &[f32] = &r.coordinates;
        let mut i = 2;
        while i < c.len() {
            km += haversine_meters(c[i - 2] as f64, c[i - 1] as f64, c[i] as f64, c[i + 1] as f64, r_m) / 1000.0;
            i += 2;
        }
        let leg_cost = km * rate;
        let (from, to) = (r.from_settlement_id as i64, r.to_settlement_id as i64);
        for (s_id, st_id) in [(from, to), (to, from)] {
            if links.contains_key(&s_id) || !links.contains_key(&st_id) {
                continue;
            }
            let better = match nearest_station.get(&s_id) {
                None => true,
                Some(cur) => leg_cost < cur.leg_cost,
            };
            if better {
                nearest_station.insert(s_id, Feeder { station_id: st_id, leg_cost });
            }
        }
    }
    let mut rail_meters_cache: FxHashMap<i64, RailSearch> = FxHashMap::default();
    let rail_meters_over = |from: i64| -> RailSearch {
        let mut meters: JsMap<i64, f64> = js_map();
        meters.insert(from, 0.0);
        let mut via: FxHashMap<i64, i64> = FxHashMap::default();
        let mut done: FxHashSet<i64> = FxHashSet::default();
        loop {
            let mut u: i64 = -1;
            let mut d = f64::INFINITY;
            for (&id, &m) in meters.iter() {
                if !done.contains(&id) && (m < d || (m == d && id < u)) {
                    d = m;
                    u = id;
                }
            }
            if u < 0 {
                break;
            }
            done.insert(u);
            if let Some(list) = links.get(&u) {
                for &(v, m) in list {
                    if meters.get(&v).copied().unwrap_or(f64::INFINITY) > d + m {
                        meters.insert(v, d + m);
                        via.insert(v, u);
                    }
                }
            }
        }
        RailSearch { meters, via }
    };
    let mut carried_by_pair: FxHashMap<(i64, i64), TrafficByClass> = FxHashMap::default();
    for p in &economy.pairs {
        let (pa, pb) = (p.a as i64, p.b as i64);
        let st_a = if links.contains_key(&pa) {
            Some((pa, 0.0))
        } else {
            nearest_station.get(&pa).map(|f| (f.station_id, f.leg_cost))
        };
        let st_b = if links.contains_key(&pb) {
            Some((pb, 0.0))
        } else {
            nearest_station.get(&pb).map(|f| (f.station_id, f.leg_cost))
        };
        let (Some(st_a), Some(st_b)) = (st_a, st_b) else { continue };
        if st_a.0 == st_b.0 {
            continue;
        }
        let search = rail_meters_cache.entry(st_a.0).or_insert_with(|| rail_meters_over(st_a.0));
        let Some(&meters) = search.meters.get(&st_b.0) else { continue };
        let by_rail = p.tonnes * share_by_rail(st_a.1 + st_b.1 + rail_journey_cost(meters / 1000.0), p.present_cost);
        if !(by_rail > 0.0) {
            continue;
        }
        let mut at = st_b.0;
        while at != st_a.0 {
            let before = search.via[&at];
            let key = (before.min(at), before.max(at));
            let t = carried_by_pair.entry(key).or_default();
            *t.get_mut(p.cls) += by_rail;
            at = before;
        }
    }
    for &ri in &rail_idx {
        let r = &mut routes[ri];
        if r.pinned {
            continue;
        }
        let (from, to) = (r.from_settlement_id as i64, r.to_settlement_id as i64);
        let carried = carried_by_pair.get(&(from.min(to), from.max(to)));
        let next_trade = scale_traffic(
            carried.map_or(0.0, |c| c.market) + carried.map_or(0.0, |c| c.goods),
            economy.busiest_tonnes,
        );
        let next_adm = scale_traffic(carried.map_or(0.0, |c| c.state), economy.busiest_tonnes);
        if r.shared_spans.as_ref().is_some_and(|s| !s.is_empty()) {
            r.traffic.trade = fmg_js::max(r.traffic.trade, next_trade);
            r.traffic.administrative = fmg_js::max(r.traffic.administrative, next_adm);
        } else {
            r.traffic.trade = next_trade;
            r.traffic.administrative = next_adm;
        }
    }
}
