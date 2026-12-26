//! 10-color conflict-graph palette assignment (`assign_rail_service_colors`) and `service_lane_code`
//! encoder matching `packages/tiles/src/rail-service-colors.ts` & `packages/tiles/src/service-stripes.ts`.

use crate::core::rail_stations::RailServiceKind;
use crate::core::{RailService, RailServicePattern, Route, RouteMedium};
use rustc_hash::{FxHashMap, FxHashSet};

const PALETTE: [[f64; 3]; 10] = [
    [0.85, 0.11, 0.11], [0.96, 0.52, 0.04], [0.85, 0.72, 0.00], [0.13, 0.59, 0.20], [0.62, 0.85, 0.10],
    [0.89, 0.13, 0.62], [0.58, 0.29, 0.84], [0.08, 0.08, 0.08], [0.99, 0.60, 0.72], [0.00, 0.80, 0.80],
];

pub(super) fn service_route_paths(sv: &RailService) -> Vec<&[u32]> {
    let mut out = vec![sv.route_ids.as_slice()];
    if let Some(ref sw) = sv.short_workings {
        for p in sw {
            out.push(p.route_ids.as_slice());
        }
    }
    out
}

fn service_station_ids(sv: &RailService) -> Vec<u32> {
    let mut set = FxHashSet::default();
    set.extend(sv.station_ids.iter().copied());
    if let Some(ref sw) = sv.short_workings {
        for p in sw {
            set.extend(p.station_ids.iter().copied());
        }
    }
    set.into_iter().collect()
}

fn palette_dist(a: usize, b: usize) -> f64 {
    let (ca, cb) = (PALETTE[a], PALETTE[b]);
    ((ca[0] - cb[0]).powi(2) + (ca[1] - cb[1]).powi(2) + (ca[2] - cb[2]).powi(2)).sqrt()
}

/// Exact greedy 10-color graph coloring matching `packages/tiles/src/rail-service-colors.ts`.
pub fn assign_rail_service_colors(services: &[RailService], routes: &[Route]) -> FxHashMap<u32, u32> {
    let mut by_route: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut at_station: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut meets: FxHashMap<u32, FxHashSet<u32>> = services.iter().map(|s| (s.id, FxHashSet::default())).collect();
    for sv in services {
        let mut rids = FxHashSet::default();
        for p in service_route_paths(sv) {
            rids.extend(p.iter().copied());
        }
        for rid in rids {
            by_route.entry(rid).or_default().push(sv.id);
        }
        for st in service_station_ids(sv) {
            at_station.entry(st).or_default().push(sv.id);
        }
    }
    for r in routes.iter().filter(|r| r.medium == RouteMedium::Rail) {
        for st in [r.from_settlement_id, r.to_settlement_id].into_iter().filter(|&x| x >= 0).map(|x| x as u32) {
            if let Some(list) = at_station.get_mut(&st) {
                for &sid in by_route.get(&r.id).map(Vec::as_slice).unwrap_or(&[]) {
                    if !list.contains(&sid) {
                        list.push(sid);
                    }
                }
            }
        }
    }
    let add_clique = |m: &mut FxHashMap<u32, FxHashSet<u32>>, grp: &[u32]| {
        for &a in grp {
            for &b in grp {
                if a != b {
                    if let Some(s) = m.get_mut(&a) {
                        s.insert(b);
                    }
                }
            }
        }
    };
    for g in at_station.values() {
        add_clique(&mut meets, g);
    }
    for g in by_route.values() {
        add_clique(&mut meets, g);
    }
    for r in routes.iter().filter(|r| r.medium == RouteMedium::Rail) {
        let mut g: Vec<u32> = [r.from_settlement_id, r.to_settlement_id]
            .into_iter()
            .filter(|&x| x >= 0)
            .flat_map(|st| at_station.get(&(st as u32)).map(Vec::as_slice).unwrap_or(&[]).iter().copied())
            .collect();
        g.sort_unstable();
        g.dedup();
        add_clique(&mut meets, &g);
    }
    color_order_assign(services, &meets)
}

fn color_order_assign(services: &[RailService], meets: &FxHashMap<u32, FxHashSet<u32>>) -> FxHashMap<u32, u32> {
    let goods_ids: FxHashSet<u32> = services.iter().filter(|s| s.kind == RailServiceKind::Goods).map(|s| s.id).collect();
    let rank = |sv: &RailService| {
        if sv.kind == RailServiceKind::Goods {
            2
        } else if sv.pattern == Some(RailServicePattern::Express) {
            1
        } else {
            0
        }
    };
    let tangle = |sv: &RailService| {
        let set = &meets[&sv.id];
        if sv.kind == RailServiceKind::Goods {
            set.len()
        } else {
            set.iter().filter(|o| !goods_ids.contains(o)).count()
        }
    };
    let mut order: Vec<&RailService> = services.iter().collect();
    order.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| tangle(b).cmp(&tangle(a))).then_with(|| a.id.cmp(&b.id)));
    let (mut colour, mut used) = (FxHashMap::default(), [0i32; 10]);
    for sv in order {
        let near: Vec<usize> = meets[&sv.id].iter().filter_map(|o| colour.get(o).map(|&c| c as usize)).collect();
        let (mut best, mut best_key) = (0usize, (-1i32, -1.0_f64, i32::MIN));
        for (k, &times_used) in used.iter().enumerate() {
            let free = if near.contains(&k) { 0 } else { 1 };
            let gap = if near.is_empty() {
                1.0
            } else {
                near.iter().map(|&c| palette_dist(k, c)).fold(f64::INFINITY, f64::min)
            };
            let key = (free, gap, -times_used);
            let better = key.0 > best_key.0
                || (key.0 == best_key.0
                    && (key.1 > best_key.1 + 1e-9 || ((key.1 - best_key.1).abs() <= 1e-9 && key.2 > best_key.2)));
            if better {
                best = k;
                best_key = key;
            }
        }
        colour.insert(sv.id, best as u32);
        used[best] += 1;
    }
    colour
}

/// Encodes open-line service stripe `scalar_b` matching `packages/tiles/src/service-stripes.ts`.
#[inline]
pub fn service_lane_code(copy: u32, slot: f64, lanes: usize, band: usize, through: bool) -> f32 {
    let n = lanes.clamp(1, 99) as i32;
    let k = (band as i32).clamp(0, n - 1);
    let s = slot.clamp(-24.5, 24.5);
    let code = if through { 4_000_000 } else { 0 }
        + (copy as i32) * 1_000_000
        + k * 10_000
        + 100 * n
        + (2.0 * s + 50.0).round() as i32;
    code as f32
}
