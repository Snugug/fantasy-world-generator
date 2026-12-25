//! Rail traffic assigned again once the roads rail made are paved.

use crate::core::geo::{flat_line_km, flat_line_meters, haversine_meters};
use crate::core::{LandRouteSurface, Route, RouteMedium, WorldState};
use crate::gen::economy_trade::{mode_cost_per_tonne_km, TrafficByClass, TransportMode};
use crate::gen::land_routes::scale_traffic;
use crate::gen::rail_economics::{build_rail_economy_kept, rail_journey_cost, share_by_rail, RailDemandPair, RailEconomyCache};
use crate::gen::min_heap::MinHeap;
use rustc_hash::{FxHashMap, FxHashSet};

/// For each station, the stations a rail route joins it to and the route's metres.
type Links = FxHashMap<i64, Vec<(i64, f64)>>;

/// A settlement's best single-hop feeder to a rail station: the station and the leg's cost.
struct Feeder {
    station_id: i64,
    leg_cost: f64,
}

/// Shortest metres by rail from one station, and the station each was reached from.
struct RailSearch {
    meters: FxHashMap<i64, f64>,
    via: FxHashMap<i64, i64>,
}

/// Re-assigns `traffic.trade` and `traffic.administrative` on unpinned rail routes after road paving
/// updates base-route surfaces, so rail traffic matches the final transport graph.
/// `economies`: the world's economy cache.
pub fn refresh_rail_traffic(state: &WorldState, routes: &mut [Route], economies: &mut RailEconomyCache) {
    let rail_idx: Vec<usize> = (0..routes.len()).filter(|&i| routes[i].medium == RouteMedium::Rail).collect();
    if rail_idx.is_empty() {
        return;
    }
    let base_routes: Vec<Route> = routes
        .iter()
        .filter(|r| r.to_rural_site_id.is_none() && matches!(r.medium, RouteMedium::Land | RouteMedium::Sea | RouteMedium::River))
        .cloned()
        .collect();
    let economy = build_rail_economy_kept(state, &base_routes, economies);
    let links = rail_links(state, rail_idx.iter().map(|&i| &routes[i]));
    let feeders = nearest_stations(&base_routes, &links, state.meta.planet_radius_meters);
    let carried_by_pair = carried_by_pair(&economy.pairs, &links, &feeders);
    for &ri in &rail_idx {
        let r = &mut routes[ri];
        if r.pinned {
            continue;
        }
        let (from, to) = (r.from_settlement_id as i64, r.to_settlement_id as i64);
        let carried = carried_by_pair.get(&(from.min(to), from.max(to)));
        let next_trade = scale_traffic(carried.map_or(0.0, |c| c.market) + carried.map_or(0.0, |c| c.goods), economy.busiest_tonnes);
        let next_adm = scale_traffic(carried.map_or(0.0, |c| c.state), economy.busiest_tonnes);
        if r.shared_spans.as_ref().is_some_and(|s| !s.is_empty()) {
            r.traffic.trade = f64::max(r.traffic.trade, next_trade);
            r.traffic.administrative = f64::max(r.traffic.administrative, next_adm);
        } else {
            r.traffic.trade = next_trade;
            r.traffic.administrative = next_adm;
        }
    }
}

/// The rail network as links between stations, each route measured along its cells (or as drawn).
fn rail_links<'r>(state: &WorldState, rail: impl Iterator<Item = &'r Route>) -> Links {
    let mesh = &state.mesh;
    let r_m = state.meta.planet_radius_meters;
    let mut links: Links = FxHashMap::default();
    for r in rail {
        let m = if r.cell_path.len() >= 2 {
            r.cell_path.windows(2).fold(0.0, |m, w| {
                let (u, v) = (w[0] as usize, w[1] as usize);
                m + haversine_meters(mesh.cell_lon[u] as f64, mesh.cell_lat[u] as f64, mesh.cell_lon[v] as f64, mesh.cell_lat[v] as f64, r_m)
            })
        } else {
            flat_line_meters(&r.coordinates, r_m)
        };
        if m <= 0.0 {
            continue;
        }
        let (from, to) = (r.from_settlement_id as i64, r.to_settlement_id as i64);
        links.entry(from).or_default().push((to, m));
        links.entry(to).or_default().push((from, m));
    }
    links
}

/// Best single-hop feeder from each settlement that is no station to an adjacent rail station (the
/// feeder model station feeders are upgraded by).
fn nearest_stations(base_routes: &[Route], links: &Links, r_m: f64) -> FxHashMap<i64, Feeder> {
    let mut nearest: FxHashMap<i64, Feeder> = FxHashMap::default();
    for r in base_routes {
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
        let leg_cost = flat_line_km(&r.coordinates, r_m) * mode_cost_per_tonne_km(mode);
        let (from, to) = (r.from_settlement_id as i64, r.to_settlement_id as i64);
        for (s_id, st_id) in [(from, to), (to, from)] {
            if !links.contains_key(&s_id) && links.contains_key(&st_id) && nearest.get(&s_id).is_none_or(|cur| leg_cost < cur.leg_cost) {
                nearest.insert(s_id, Feeder { station_id: st_id, leg_cost });
            }
        }
    }
    nearest
}

/// Shortest metres by rail from station `from` to each station it reaches (ties: the least id first).
fn rail_meters_over(links: &Links, from: i64) -> RailSearch {
    let mut meters: FxHashMap<i64, f64> = FxHashMap::default();
    meters.insert(from, 0.0);
    let mut via: FxHashMap<i64, i64> = FxHashMap::default();
    let mut done: FxHashSet<i64> = FxHashSet::default();
    // The heap takes the least metres first, then the least id.
    let mut heap = MinHeap::new();
    heap.push(from as u32, 0.0);
    while let Some((u, d)) = heap.pop() {
        let u = u as i64;
        if !done.insert(u) {
            continue;
        }
        for &(v, m) in links.get(&u).into_iter().flatten() {
            if meters.get(&v).copied().unwrap_or(f64::INFINITY) > d + m {
                meters.insert(v, d + m);
                via.insert(v, u);
                heap.push(v as u32, d + m);
            }
        }
    }
    RailSearch { meters, via }
}

/// The tonnes by class each pair of stations' stretch carries of the trade `pairs`, by rail where
/// rail wins its share, from and to the stations nearest each end.
fn carried_by_pair(
    pairs: &[RailDemandPair],
    links: &Links,
    feeders: &FxHashMap<i64, Feeder>,
) -> FxHashMap<(i64, i64), TrafficByClass> {
    let station_of = |id: i64| if links.contains_key(&id) { Some((id, 0.0)) } else { feeders.get(&id).map(|f| (f.station_id, f.leg_cost)) };
    let mut searches: FxHashMap<i64, RailSearch> = FxHashMap::default();
    let mut carried: FxHashMap<(i64, i64), TrafficByClass> = FxHashMap::default();
    for p in pairs {
        let (Some(st_a), Some(st_b)) = (station_of(p.a as i64), station_of(p.b as i64)) else { continue };
        if st_a.0 == st_b.0 {
            continue;
        }
        let search = searches.entry(st_a.0).or_insert_with(|| rail_meters_over(links, st_a.0));
        let Some(&meters) = search.meters.get(&st_b.0) else { continue };
        let by_rail = p.tonnes * share_by_rail(st_a.1 + st_b.1 + rail_journey_cost(meters / 1000.0), p.present_cost);
        if by_rail <= 0.0 || by_rail.is_nan() {
            continue;
        }
        let mut at = st_b.0;
        while at != st_a.0 {
            let before = search.via[&at];
            *carried.entry((before.min(at), before.max(at))).or_default().get_mut(p.cls) += by_rail;
            at = before;
        }
    }
    carried
}
