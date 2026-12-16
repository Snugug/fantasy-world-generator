//! Travel speeds, and the hours between every two settlements by road and water before rail.

use rustc_hash::FxHashMap;

use crate::core::{LandRouteSurface, Route, RouteMedium};
use crate::core::geo::haversine_meters;
use crate::gen::min_heap::MinHeap;

#[cfg(feature = "parallel")]
use rayon::prelude::*;

/// Travel speeds of the modes the planner reads, km/h (the core's defaults).
pub const SPEED_SEA: f64 = 9.0;
pub const SPEED_RIVER: f64 = 6.0;
pub const SPEED_UNPAVED_ROAD: f64 = 5.0;
pub const SPEED_PAVED_ROAD: f64 = 7.0;
pub const SPEED_RAIL: f64 = 60.0;
/// Hours a train loses at each stretch's station stop.
pub const STOP_HOURS: f64 = 0.25;
/// Rail a landmass is built to, as a share of its paved road before rail.
pub const RAIL_TARGET_SHARE: f64 = 0.5;
/// Branches and other lines laid after the capitals are joined, as a share of the main lines that join them.
pub const BRANCH_SHARE: f64 = 1.0;

/// The stations along a path, and the hours of each stretch between them.
#[derive(Clone, Debug, Default)]
pub struct LegHours {
    pub stops: Vec<u32>,
    pub hours: Vec<f64>,
}

/// A route's length, km (its own where it has one, else along its coordinates).
pub fn route_km_of(r: &Route, r_planet: f64) -> f64 {
    if let Some(m) = r.length_meters.filter(|&m| m > 0.0) {
        return m / 1000.0;
    }
    let c = &r.coordinates;
    let m = (0..c.len().saturating_sub(3)).step_by(2).fold(0.0, |m, i| m + haversine_meters(c[i] as f64, c[i + 1] as f64, c[i + 2] as f64, c[i + 3] as f64, r_planet));
    m / 1000.0
}

/// A route's travel speed, km/h (0: not travelled).
pub fn speed_of(r: &Route) -> f64 {
    match r.medium {
        RouteMedium::Land if r.surface == Some(LandRouteSurface::PavedRoad) => SPEED_PAVED_ROAD,
        RouteMedium::Land => SPEED_UNPAVED_ROAD,
        RouteMedium::Sea => SPEED_SEA,
        RouteMedium::River => SPEED_RIVER,
        _ => 0.0,
    }
}

/// Hours from settlement `s` to every settlement (`row`), by Dijkstra over `adj`.
fn road_hours_from(adj: &[Vec<(usize, f64)>], s: usize, row: &mut [f64], heap: &mut MinHeap) {
    heap.clear();
    row[s] = 0.0;
    heap.push(s as u32, 0.0);
    while let Some((u, key)) = heap.pop() {
        let u = u as usize;
        if key > row[u] + 1e-12 {
            continue;
        }
        for &(v, hr) in &adj[u] {
            let nh = key + hr;
            if nh < row[v] - 1e-12 {
                row[v] = nh;
                heap.push(v as u32, nh);
            }
        }
    }
}

/// Hours between every two settlements by road and water before any rail is laid, row-major.
pub(crate) fn compute_road_hours(n: usize, idx: &FxHashMap<u32, usize>, base_routes: &[Route], r_planet: f64) -> Vec<f64> {
    let mut adj: Vec<Vec<(usize, f64)>> = vec![Vec::new(); n];
    for r in base_routes {
        let v = speed_of(r);
        let end = |id: i32| if id >= 0 { idx.get(&(id as u32)).copied() } else { None };
        let (Some(a), Some(b)) = (end(r.from_settlement_id), end(r.to_settlement_id)) else { continue };
        if !(v > 0.0) || a == b {
            continue;
        }
        let hr = route_km_of(r, r_planet) / v;
        adj[a].push((b, hr));
        adj[b].push((a, hr));
    }
    let mut h = vec![f64::INFINITY; n * n];
    if n == 0 {
        return h;
    }
    #[cfg(feature = "parallel")]
    h.par_chunks_mut(n).enumerate().for_each_init(MinHeap::new, |heap, (s, row)| road_hours_from(&adj, s, row, heap));
    #[cfg(not(feature = "parallel"))]
    {
        let mut heap = MinHeap::new();
        for (s, row) in h.chunks_mut(n).enumerate() {
            road_hours_from(&adj, s, row, &mut heap);
        }
    }
    h
}
