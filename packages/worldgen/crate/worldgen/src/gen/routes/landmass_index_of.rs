//! Landmass index of helpers (`landmass_index_of`, `is_inside_drawn_landmass`) for routes.

use super::land_clearance_at::{clamp_floor, LandmassPolygonIndex};
use super::landmass_index_build::build_landmass_index;
use crate::core::WorldState;
use crate::gen::road_graph::{get_route_spatial_cache, RouteSpatialCache};
use std::cell::RefCell;
use std::sync::Arc;

thread_local! {
    /// This thread's handle on the index, keyed by the route spatial cache object that owns it
    /// (held, so its identity is stable).
    static LANDMASS_INDEX_CACHE: RefCell<Option<(Arc<RouteSpatialCache>, Arc<LandmassPolygonIndex>)>> = const { RefCell::new(None) };
}

pub(crate) fn clear_landmass_index_tls() {
    LANDMASS_INDEX_CACHE.with(|c| *c.borrow_mut() = None);
}

/// The index over the world's drawn landmass. It is built once per world (again if the number of
/// landmass polygons changes) and shared by every thread through the route spatial cache; each
/// thread keeps a handle so later calls take no lock.
pub fn landmass_index_of(state: &WorldState) -> Arc<LandmassPolygonIndex> {
    let owner = get_route_spatial_cache(state);
    let poly_count = state.landmass_polygons.len();
    let cached = LANDMASS_INDEX_CACHE.with(|c| c.borrow().as_ref().filter(|(o, _)| Arc::ptr_eq(o, &owner)).map(|(_, i)| i.clone()));
    if let Some(cached) = cached {
        if cached.ring_count == poly_count {
            return cached;
        }
    }
    let shared = {
        let mut slot = owner.landmass_index.lock().unwrap();
        match slot.as_ref().filter(|idx| idx.ring_count == poly_count) {
            Some(idx) => idx.clone(),
            None => {
                let built = Arc::new(build_landmass_index(state, poly_count));
                *slot = Some(built.clone());
                built
            }
        }
    };
    LANDMASS_INDEX_CACHE.with(|c| *c.borrow_mut() = Some((owner, shared.clone())));
    shared
}

pub fn is_inside_drawn_landmass(idx: &LandmassPolygonIndex, lon: f64, lat: f64) -> bool {
    if idx.empty {
        return false;
    }
    if lon < idx.min_lon || lon > idx.max_lon || lat < idx.min_lat || lat > idx.max_lat {
        return false;
    }
    let size = idx.size;
    let bx = clamp_floor((lon - idx.min_lon) * idx.inv_step_lon, size) as usize;
    let by = clamp_floor((lat - idx.min_lat) * idx.inv_step_lat, size) as usize;
    let st = idx.bucket_status[by * size + bx];
    if st == 0 {
        return false;
    }
    if st == 1 {
        return true;
    }
    let row = by * size;
    let stop = idx.plain_from[row + bx] as usize;
    let mut inside = stop < size && idx.bucket_status[row + stop] == 1;
    // Every edge of the buckets bx..stop is tested once (the TS dedupes with a stamp per edge): an
    // edge covers a contiguous run of columns, so it is tested in the first walked bucket it is
    // in, max(bx, its first column), and skipped in the others. The parity is the same.
    for x in bx..stop {
        let b = row + x;
        let (first, end) = (idx.bucket_offsets[b] as usize, idx.bucket_offsets[b + 1] as usize);
        for e in idx.bucket_entries.iter().take(end).skip(first) {
            if x > bx && (e.first_col as usize) < x {
                continue;
            }
            let ay = e.ay;
            let by_v = e.by;
            if (ay > lat) != (by_v > lat) {
                let ax = e.ax;
                let bx_v = e.bx;
                if lon < ((bx_v - ax) * (lat - ay)) / (by_v - ay) + ax {
                    inside = !inside;
                }
            }
        }
    }
    inside
}
