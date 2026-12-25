//! Deterministic rail service graph-colouring and inspector summary builder matching
//! `packages/tiles/src/rail-service-colors.ts` and `collectHitRailServices`.

use super::geom::polyline_length_meters;
use super::types::HitRailServiceSummary;
use crate::core::{RailService, RailServiceKind, RailServicePattern, Route, RouteMedium, WorldState};
use std::collections::{BTreeSet, HashMap, HashSet};

pub const RAIL_SERVICE_PALETTE: [[f64; 3]; 10] = [
    [0.85, 0.11, 0.11],
    [0.96, 0.52, 0.04],
    [0.85, 0.72, 0.0],
    [0.13, 0.59, 0.2],
    [0.62, 0.85, 0.1],
    [0.89, 0.13, 0.62],
    [0.58, 0.29, 0.84],
    [0.08, 0.08, 0.08],
    [0.99, 0.6, 0.72],
    [0.0, 0.8, 0.8],
];

fn to_hex_channel(unit: f64) -> u8 {
    (unit * 255.0).round().clamp(0.0, 255.0) as u8
}

pub fn palette_hex(idx: usize) -> String {
    let [r, g, b] = RAIL_SERVICE_PALETTE.get(idx).copied().unwrap_or(RAIL_SERVICE_PALETTE[0]);
    format!("#{:02x}{:02x}{:02x}", to_hex_channel(r), to_hex_channel(g), to_hex_channel(b))
}

fn service_unique_routes(sv: &RailService) -> BTreeSet<u32> {
    let mut set: BTreeSet<u32> = sv.route_ids.iter().copied().collect();
    for sw in sv.short_workings.as_deref().unwrap_or(&[]) {
        set.extend(sw.route_ids.iter().copied());
    }
    set
}

fn service_unique_stations(sv: &RailService) -> BTreeSet<u32> {
    let mut set: BTreeSet<u32> = sv.station_ids.iter().copied().collect();
    for sw in sv.short_workings.as_deref().unwrap_or(&[]) {
        set.extend(sw.station_ids.iter().copied());
    }
    set
}

fn add_clique(meets: &mut HashMap<u32, HashSet<u32>>, group: &[u32]) {
    for &a in group {
        if let Some(adj) = meets.get_mut(&a) {
            for &b in group {
                if a != b {
                    adj.insert(b);
                }
            }
        }
    }
}

fn build_service_conflict_graph(services: &[RailService], routes: &[Route]) -> HashMap<u32, HashSet<u32>> {
    let mut by_route: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut at_station: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut meets: HashMap<u32, HashSet<u32>> = services.iter().map(|sv| (sv.id, HashSet::new())).collect();

    for sv in services {
        for rid in service_unique_routes(sv) {
            by_route.entry(rid).or_default().push(sv.id);
        }
        for sid in service_unique_stations(sv) {
            at_station.entry(sid).or_default().push(sv.id);
        }
    }
    for r in routes {
        if r.medium != RouteMedium::Rail {
            continue;
        }
        let Some(r_svcs) = by_route.get(&r.id) else { continue };
        for st_raw in [r.from_settlement_id, r.to_settlement_id] {
            if st_raw < 0 {
                continue;
            }
            if let Some(list) = at_station.get_mut(&(st_raw as u32)) {
                for &id in r_svcs {
                    if !list.contains(&id) {
                        list.push(id);
                    }
                }
            }
        }
    }

    for group in at_station.values() {
        add_clique(&mut meets, group);
    }
    for group in by_route.values() {
        add_clique(&mut meets, group);
    }
    for r in routes {
        if r.medium != RouteMedium::Rail {
            continue;
        }
        let mut combined: Vec<u32> = Vec::new();
        for st_raw in [r.from_settlement_id, r.to_settlement_id] {
            if st_raw >= 0 {
                if let Some(list) = at_station.get(&(st_raw as u32)) {
                    for &id in list {
                        if !combined.contains(&id) {
                            combined.push(id);
                        }
                    }
                }
            }
        }
        add_clique(&mut meets, &combined);
    }
    meets
}

#[inline]
fn palette_color_distance(a: usize, b: usize) -> f64 {
    let ca = RAIL_SERVICE_PALETTE[a];
    let cb = RAIL_SERVICE_PALETTE[b];
    let dr = ca[0] - cb[0];
    let dg = ca[1] - cb[1];
    let db = ca[2] - cb[2];
    (dr * dr + dg * dg + db * db).sqrt()
}

fn pick_best_service_palette_index(near: &[usize], used: &[usize; 10]) -> usize {
    let mut best: Option<usize> = None;
    let mut best_key = (0u8, 0.0_f64, 0isize);
    for (k, &times_used) in used.iter().enumerate().take(RAIL_SERVICE_PALETTE.len()) {
        let free = if near.contains(&k) { 0u8 } else { 1u8 };
        let gap = if near.is_empty() {
            1.0
        } else {
            near.iter().map(|&c| palette_color_distance(k, c)).fold(f64::INFINITY, f64::min)
        };
        let neg_used = -(times_used as isize);
        let better = match best {
            None => true,
            Some(_) => {
                free > best_key.0
                    || (free == best_key.0
                        && (gap > best_key.1 + 1e-9
                            || ((gap - best_key.1).abs() <= 1e-9 && neg_used > best_key.2)))
            }
        };
        if better {
            best = Some(k);
            best_key = (free, gap, neg_used);
        }
    }
    best.unwrap_or(0)
}

/// Assigns each `RailService` a palette index `0..10` using the exact greedy colouring of
/// `packages/tiles/src/rail-service-colors.ts`.
pub fn assign_rail_service_colors(services: &[RailService], routes: &[Route]) -> HashMap<u32, usize> {
    let meets = build_service_conflict_graph(services, routes);
    let goods_ids: HashSet<u32> = services
        .iter()
        .filter(|sv| sv.kind == RailServiceKind::Goods)
        .map(|sv| sv.id)
        .collect();
    let rank = |sv: &RailService| -> u8 {
        if sv.kind == RailServiceKind::Goods {
            2
        } else if sv.pattern == Some(RailServicePattern::Express) {
            1
        } else {
            0
        }
    };
    let tangle = |sv: &RailService| -> usize {
        let adj = &meets[&sv.id];
        if sv.kind == RailServiceKind::Goods {
            adj.len()
        } else {
            adj.iter().filter(|o| !goods_ids.contains(o)).count()
        }
    };
    let mut order: Vec<&RailService> = services.iter().collect();
    order.sort_by(|x, y| rank(x).cmp(&rank(y)).then_with(|| tangle(y).cmp(&tangle(x))).then_with(|| x.id.cmp(&y.id)));

    let mut colour: HashMap<u32, usize> = HashMap::with_capacity(services.len());
    let mut used = [0usize; 10];
    for sv in order {
        let near: Vec<usize> = meets[&sv.id].iter().filter_map(|o| colour.get(o).copied()).collect();
        let chosen = pick_best_service_palette_index(&near, &used);
        colour.insert(sv.id, chosen);
        used[chosen] += 1;
    }
    colour
}

pub struct RailHitServices {
    pub route_service_kinds: Vec<RailServiceKind>,
    pub route_has_express: bool,
    pub rail_services: Option<Vec<HitRailServiceSummary>>,
}

fn build_service_summary(
    state: &WorldState,
    sv: &RailService,
    route_id: u32,
    route_by_id: &HashMap<u32, usize>,
    settlement_by_id: &HashMap<u32, usize>,
    rail_service_color_by_id: &HashMap<u32, usize>,
) -> Option<HitRailServiceSummary> {
    let on_main = sv.route_ids.contains(&route_id);
    let matching_short = sv
        .short_workings
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .find(|sw| sw.route_ids.contains(&route_id));
    if !on_main && matching_short.is_none() {
        return None;
    }
    let (path_routes, path_stations) = if on_main {
        (sv.route_ids.as_slice(), sv.station_ids.as_slice())
    } else {
        let sw = matching_short.unwrap();
        (sw.route_ids.as_slice(), sw.station_ids.as_slice())
    };
    let total_meters = sum_route_path_meters(state, route_by_id, path_routes, state.meta.planet_radius_meters);
    let color_idx = rail_service_color_by_id.get(&sv.id).copied().unwrap_or(0);
    let mut trains_per_day = if on_main { sv.trains_per_day } else { 0.0 };
    for sw in sv.short_workings.as_deref().unwrap_or(&[]) {
        if sw.route_ids.contains(&route_id) {
            trains_per_day += sw.trains_per_day;
        }
    }
    let station_names = path_stations
        .iter()
        .map(|&sid| {
            settlement_by_id
                .get(&sid)
                .map(|&idx| state.settlements[idx].name.clone())
                .unwrap_or_else(|| format!("#{sid}"))
        })
        .collect();
    Some(HitRailServiceSummary {
        id: sv.id,
        kind: sv.kind,
        pattern: sv.pattern.unwrap_or(RailServicePattern::Stopping),
        color_hex: palette_hex(color_idx),
        trains_per_day,
        station_ids: path_stations.to_vec(),
        station_names,
        total_distance_km: ((total_meters / 1000.0) * 10.0).round() / 10.0,
    })
}

pub fn collect_hit_rail_services(
    state: &WorldState,
    route_by_id: &HashMap<u32, usize>,
    settlement_by_id: &HashMap<u32, usize>,
    rail_service_color_by_id: &HashMap<u32, usize>,
    route_id: u32,
) -> RailHitServices {
    let mut kinds: Vec<RailServiceKind> = Vec::new();
    let mut route_has_express = false;
    let mut collected: Vec<HitRailServiceSummary> = Vec::new();

    for sv in state.rail_services.as_deref().unwrap_or(&[]) {
        let Some(summary) =
            build_service_summary(state, sv, route_id, route_by_id, settlement_by_id, rail_service_color_by_id)
        else {
            continue;
        };
        if !kinds.contains(&summary.kind) {
            kinds.push(summary.kind);
        }
        if summary.pattern == RailServicePattern::Express {
            route_has_express = true;
        }
        collected.push(summary);
    }

    collected.sort_by(|a, b| {
        let rank_of = |s: &HitRailServiceSummary| -> u8 {
            if s.kind == RailServiceKind::Goods { 2 } else if s.pattern == RailServicePattern::Express { 0 } else { 1 }
        };
        rank_of(a).cmp(&rank_of(b)).then_with(|| a.id.cmp(&b.id))
    });
    kinds.sort_by(|a, b| a.as_str().cmp(b.as_str()));
    RailHitServices {
        route_service_kinds: kinds,
        route_has_express,
        rail_services: (!collected.is_empty()).then_some(collected),
    }
}

fn sum_route_path_meters(
    state: &WorldState,
    route_by_id: &HashMap<u32, usize>,
    route_ids: &[u32],
    radius_m: f64,
) -> f64 {
    let mut total = 0.0;
    for &rid in route_ids {
        let Some(&idx) = route_by_id.get(&rid) else { continue };
        let r = &state.routes[idx];
        total += r
            .length_meters
            .unwrap_or_else(|| polyline_length_meters(r.coordinates.as_slice(), radius_m));
    }
    total
}
