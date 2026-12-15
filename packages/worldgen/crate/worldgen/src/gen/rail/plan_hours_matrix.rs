//! Route travel-speed constants and all-pairs baseline road/water hour matrix for `plan_hours`.

use rustc_hash::FxHashMap;

use crate::core::{LandRouteSurface, Route, RouteMedium};
use crate::gen::det_geo::haversine_meters;
use crate::gen::min_heap::MinHeap;

#[cfg(feature = "parallel")]
use rayon::prelude::*;

/// `DEFAULT_TRAVEL_SPEEDS_KMH` (core), the modes the planner reads.
pub const SPEED_SEA: f64 = 9.0;
pub const SPEED_RIVER: f64 = 6.0;
pub const SPEED_TRAIL: f64 = 4.0;
pub const SPEED_UNPAVED_ROAD: f64 = 5.0;
pub const SPEED_PAVED_ROAD: f64 = 7.0;
pub const SPEED_RAIL: f64 = 60.0;
pub const SPEED_AIRSHIP: f64 = 90.0;
/// Hours a train loses at each stretch's station stop.
pub const STOP_HOURS: f64 = 0.25;
/// Rail a landmass is built to, as a share of its paved road before rail.
pub const RAIL_TARGET_SHARE: f64 = 0.5;
/// Branches and other lines laid after the capitals are joined, as a share of the main lines that join them.
pub const BRANCH_SHARE: f64 = 1.0;

/// `legHoursOf`'s result.
#[derive(Clone, Debug, Default)]
pub struct LegHours {
    pub stops: Vec<u32>,
    pub hours: Vec<f64>,
}

/// `routeKmOf(r)`.
pub fn route_km_of(r: &Route, r_planet: f64) -> f64 {
    if r.length_meters.unwrap_or(0.0) > 0.0 {
        return r.length_meters.unwrap() / 1000.0;
    }
    let c = &r.coordinates;
    let mut m = 0.0;
    let mut i = 0;
    while i + 3 < c.len() {
        m += haversine_meters(c[i] as f64, c[i + 1] as f64, c[i + 2] as f64, c[i + 3] as f64, r_planet);
        i += 2;
    }
    m / 1000.0
}

/// `speedOf(r)`.
pub fn speed_of(r: &Route) -> f64 {
    match r.medium {
        RouteMedium::Land => {
            if r.surface == Some(LandRouteSurface::PavedRoad) {
                SPEED_PAVED_ROAD
            } else {
                SPEED_UNPAVED_ROAD
            }
        }
        RouteMedium::Sea => SPEED_SEA,
        RouteMedium::River => SPEED_RIVER,
        _ => 0.0,
    }
}

/// All-pairs road/water travel hours matrix before any rail is laid.
pub(crate) fn compute_road_hours(n: usize, idx: &FxHashMap<u32, usize>, base_routes: &[Route], r_planet: f64) -> Vec<f64> {
    let mut adj: Vec<Vec<(usize, f64)>> = vec![Vec::new(); n];
    for r in base_routes {
        let v = speed_of(r);
        let a = idx.get(&(r.from_settlement_id as u32)).copied().filter(|_| r.from_settlement_id >= 0);
        let b = idx.get(&(r.to_settlement_id as u32)).copied().filter(|_| r.to_settlement_id >= 0);
        let (Some(a), Some(b)) = (a, b) else { continue };
        if !(v > 0.0) || a == b {
            continue;
        }
        let hr = route_km_of(r, r_planet) / v;
        adj[a].push((b, hr));
        adj[b].push((a, hr));
    }
    let mut h = vec![f64::INFINITY; n * n];
    #[cfg(feature = "parallel")]
    {
        h.par_chunks_mut(n).enumerate().for_each_init(MinHeap::new, |heap, (s, row)| {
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
        });
    }
    #[cfg(not(feature = "parallel"))]
    {
        let mut heap = MinHeap::new();
        for s in 0..n {
            heap.clear();
            h[s * n + s] = 0.0;
            heap.push(s as u32, 0.0);
            while let Some((u, key)) = heap.pop() {
                let u = u as usize;
                if key > h[s * n + u] + 1e-12 {
                    continue;
                }
                for &(v, hr) in &adj[u] {
                    let nh = key + hr;
                    if nh < h[s * n + v] - 1e-12 {
                        h[s * n + v] = nh;
                        heap.push(v as u32, nh);
                    }
                }
            }
        }
    }
    h
}
