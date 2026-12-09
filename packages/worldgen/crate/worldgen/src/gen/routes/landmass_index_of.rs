//! Port of packages/generator/src/routes/landmass-index-of.ts.

use super::land_clearance_at::{clamp_floor, point_in_ring_2d, LandmassBucketEdge, LandmassPolygonIndex, LandmassRingBox, LANDMASS_GRID_SIZE};
use crate::core::WorldState;
use crate::gen::road_graph::{get_route_spatial_cache, RouteSpatialCache};
use std::cell::RefCell;
use std::rc::Rc;

thread_local! {
    /// `landmassIndexCache`: keyed by the route spatial cache object (held, so its identity is stable).
    static LANDMASS_INDEX_CACHE: RefCell<Option<(Rc<RouteSpatialCache>, Rc<LandmassPolygonIndex>)>> = const { RefCell::new(None) };
}

pub fn landmass_index_of(state: &WorldState) -> Rc<LandmassPolygonIndex> {
    let owner = get_route_spatial_cache(state);
    let poly_count = state.landmass_polygons.len();
    let cached = LANDMASS_INDEX_CACHE.with(|c| c.borrow().as_ref().filter(|(o, _)| Rc::ptr_eq(o, &owner)).map(|(_, i)| i.clone()));
    if let Some(cached) = cached {
        if cached.ring_count == poly_count {
            return cached;
        }
    }
    let built = Rc::new(build(state, poly_count));
    LANDMASS_INDEX_CACHE.with(|c| *c.borrow_mut() = Some((owner, built.clone())));
    built
}

fn build(state: &WorldState, poly_count: usize) -> LandmassPolygonIndex {
    if poly_count == 0 {
        return LandmassPolygonIndex {
            empty: true,
            ring_count: 0,
            rings: Vec::new(),
            min_lon: 0.0,
            min_lat: 0.0,
            max_lon: 0.0,
            max_lat: 0.0,
            inv_step_lon: 1.0,
            inv_step_lat: 1.0,
            step_deg: 1.0,
            size: 1,
            edge_ax: Vec::new(),
            edge_ay: Vec::new(),
            edge_bx: Vec::new(),
            edge_by: Vec::new(),
            bucket_offsets: vec![0; 2],
            bucket_edges: Vec::new(),
            bucket_status: vec![0; 1],
            edge_stamp: RefCell::new((Vec::new(), 0)),
            plain_from: vec![1],
            bucket_entries: Vec::new(),
        };
    }

    let bounds = &state.meta.bounds;
    let min_lon = bounds.min_lon;
    let max_lon = bounds.max_lon;
    let min_lat = bounds.min_lat;
    let max_lat = bounds.max_lat;
    let size = LANDMASS_GRID_SIZE;
    let step_lon = fmg_js::max(1e-6, max_lon - min_lon) / size as f64;
    let step_lat = fmg_js::max(1e-6, max_lat - min_lat) / size as f64;
    let inv_step_lon = 1.0 / step_lon;
    let inv_step_lat = 1.0 / step_lat;

    let mut rings: Vec<LandmassRingBox> = Vec::new();
    let mut total_edges = 0usize;
    for (ri, ring) in state.landmass_polygons.iter().enumerate() {
        if ring.len() < 3 {
            continue;
        }
        let mut r_min_x = f64::INFINITY;
        let mut r_min_y = f64::INFINITY;
        let mut r_max_x = f64::NEG_INFINITY;
        let mut r_max_y = f64::NEG_INFINITY;
        for p in ring {
            let (x, y) = (p[0], p[1]);
            if x < r_min_x {
                r_min_x = x;
            }
            if y < r_min_y {
                r_min_y = y;
            }
            if x > r_max_x {
                r_max_x = x;
            }
            if y > r_max_y {
                r_max_y = y;
            }
        }
        rings.push(LandmassRingBox { ring: ri, min_x: r_min_x, min_y: r_min_y, max_x: r_max_x, max_y: r_max_y });
        total_edges += ring.len() - 1;
    }

    let mut edge_ax = vec![0.0; total_edges];
    let mut edge_ay = vec![0.0; total_edges];
    let mut edge_bx = vec![0.0; total_edges];
    let mut edge_by = vec![0.0; total_edges];
    let mut bucket_counts = vec![0u32; size * size];

    let clamp_b = |v: f64| -> usize {
        if v < 0.0 {
            0
        } else if v >= size as f64 {
            size - 1
        } else {
            v as usize
        }
    };
    let edge_pad = 1e-9;
    let bucket_range = |ax: f64, ay: f64, bx: f64, by: f64| {
        let x0 = clamp_b(((fmg_js::min(ax, bx) - edge_pad - min_lon) * inv_step_lon).floor());
        let x1 = clamp_b(((fmg_js::max(ax, bx) + edge_pad - min_lon) * inv_step_lon).floor());
        let y0 = clamp_b(((fmg_js::min(ay, by) - edge_pad - min_lat) * inv_step_lat).floor());
        let y1 = clamp_b(((fmg_js::max(ay, by) + edge_pad - min_lat) * inv_step_lat).floor());
        (x0, x1, y0, y1)
    };

    let mut ei = 0;
    for r in &rings {
        let ring = &state.landmass_polygons[r.ring];
        for i in 0..ring.len() - 1 {
            let (ax, ay, bx, by) = (ring[i][0], ring[i][1], ring[i + 1][0], ring[i + 1][1]);
            edge_ax[ei] = ax;
            edge_ay[ei] = ay;
            edge_bx[ei] = bx;
            edge_by[ei] = by;
            let (x0, x1, y0, y1) = bucket_range(ax, ay, bx, by);
            for by_cell in y0..=y1 {
                let row = by_cell * size;
                for bx_cell in x0..=x1 {
                    bucket_counts[row + bx_cell] += 1;
                }
            }
            ei += 1;
        }
    }

    let mut bucket_offsets = vec![0u32; size * size + 1];
    for b in 0..size * size {
        bucket_offsets[b + 1] = bucket_offsets[b] + bucket_counts[b];
    }
    let mut cursor = bucket_offsets.clone();
    let mut bucket_edges = vec![0u32; bucket_offsets[size * size] as usize];
    let mut bucket_entries =
        vec![LandmassBucketEdge { ay: 0.0, by: 0.0, ax: 0.0, bx: 0.0, first_col: 0 }; bucket_offsets[size * size] as usize];
    for e in 0..total_edges {
        let (x0, x1, y0, y1) = bucket_range(edge_ax[e], edge_ay[e], edge_bx[e], edge_by[e]);
        for by_cell in y0..=y1 {
            let row = by_cell * size;
            for bx_cell in x0..=x1 {
                let b = row + bx_cell;
                bucket_edges[cursor[b] as usize] = e as u32;
                bucket_entries[cursor[b] as usize] =
                    LandmassBucketEdge { ay: edge_ay[e], by: edge_by[e], ax: edge_ax[e], bx: edge_bx[e], first_col: x0 as u32 };
                cursor[b] += 1;
            }
        }
    }

    let mut bucket_status = vec![255u8; size * size];
    for b in 0..size * size {
        if bucket_counts[b] > 0 {
            bucket_status[b] = 2;
        }
    }
    let mut bfs_queue = vec![0usize; size * size];
    for b in 0..size * size {
        if bucket_status[b] != 255 {
            continue;
        }
        let bx0 = b % size;
        let by0 = (b - bx0) / size;
        let cx = min_lon + (bx0 as f64 + 0.5) * step_lon;
        let cy = min_lat + (by0 as f64 + 0.5) * step_lat;
        let mut parity = 0u8;
        for r in &rings {
            if cx < r.min_x || cx > r.max_x || cy < r.min_y || cy > r.max_y {
                continue;
            }
            if point_in_ring_2d(cx, cy, &state.landmass_polygons[r.ring]) {
                parity ^= 1;
            }
        }
        bucket_status[b] = parity;
        let mut head = 0;
        let mut tail = 0;
        bfs_queue[tail] = b;
        tail += 1;
        while head < tail {
            let cur = bfs_queue[head];
            head += 1;
            let cx_b = cur % size;
            let cy_b = (cur - cx_b) / size;
            if cx_b > 0 && bucket_status[cur - 1] == 255 {
                bucket_status[cur - 1] = parity;
                bfs_queue[tail] = cur - 1;
                tail += 1;
            }
            if cx_b + 1 < size && bucket_status[cur + 1] == 255 {
                bucket_status[cur + 1] = parity;
                bfs_queue[tail] = cur + 1;
                tail += 1;
            }
            if cy_b > 0 && bucket_status[cur - size] == 255 {
                bucket_status[cur - size] = parity;
                bfs_queue[tail] = cur - size;
                tail += 1;
            }
            if cy_b + 1 < size && bucket_status[cur + size] == 255 {
                bucket_status[cur + size] = parity;
                bfs_queue[tail] = cur + size;
                tail += 1;
            }
        }
    }

    let mut rings_closed = true;
    for r in &rings {
        let ring = &state.landmass_polygons[r.ring];
        let first = ring[0];
        let last = ring[ring.len() - 1];
        if first[0] != last[0] || first[1] != last[1] {
            rings_closed = false;
        }
    }
    let mut plain_from = vec![0i32; size * size];
    for y in 0..size {
        let mut next = size as i32;
        for x in (0..size).rev() {
            if rings_closed && bucket_status[y * size + x] != 2 {
                next = x as i32;
            }
            plain_from[y * size + x] = next;
        }
    }

    LandmassPolygonIndex {
        empty: false,
        ring_count: poly_count,
        rings,
        min_lon,
        min_lat,
        max_lon,
        max_lat,
        inv_step_lon,
        inv_step_lat,
        step_deg: fmg_js::min(step_lon, step_lat),
        size,
        edge_ax,
        edge_ay,
        edge_bx,
        edge_by,
        bucket_offsets,
        bucket_edges,
        bucket_status,
        edge_stamp: RefCell::new((vec![0; total_edges], 0)),
        plain_from,
        bucket_entries,
    }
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
        for k in idx.bucket_offsets[b] as usize..idx.bucket_offsets[b + 1] as usize {
            let e = &idx.bucket_entries[k];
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
