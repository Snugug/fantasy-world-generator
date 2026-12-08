//! Port of packages/generator/src/city/site-context/clip-world-ring-to-local-box.ts.

use super::get_world_water_index::{collapse_runs_outside_box, project_poly_ring_to_meters_fast, LonLatRingEntry, MeterRingWithBbox};
use crate::core::lon_lat_to_local_meters;
use crate::core::WorldState;
use crate::gen::city::geom_helpers::{clip_ring_to_square_box, point_in_poly, Pt};
use fmg_js::math;

#[allow(clippy::too_many_arguments)]
pub(crate) fn clip_world_ring_to_local_box(
    state: &WorldState,
    entry: &LonLatRingEntry,
    origin_lon: f64,
    origin_lat: f64,
    q_min_lon: f64,
    q_max_lon: f64,
    q_min_lat: f64,
    q_max_lat: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
    clip_bound_m: f64,
) -> Option<Vec<Pt>> {
    if entry.max_lon < q_min_lon || entry.min_lon > q_max_lon || entry.max_lat < q_min_lat || entry.min_lat > q_max_lat {
        return None;
    }

    let ring = entry.ring(state);
    let n = ring.len();
    if n < 3 {
        return None;
    }

    let mut touches_box = false;
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let pi = ring[i];
        let pj = ring[j];
        let xi = pi[0];
        let yi = pi[1];
        let xj = pj[0];
        let yj = pj[1];

        let seg_min_x = if xi < xj { xi } else { xj };
        let seg_max_x = if xi > xj { xi } else { xj };
        let seg_min_y = if yi < yj { yi } else { yj };
        let seg_max_y = if yi > yj { yi } else { yj };
        if seg_max_x >= q_min_lon && seg_min_x <= q_max_lon && seg_max_y >= q_min_lat && seg_min_y <= q_max_lat {
            touches_box = true;
            break;
        }

        let intersect = (yi > origin_lat) != (yj > origin_lat) && origin_lon < ((xj - xi) * (origin_lat - yi)) / (yj - yi) + xi;
        if intersect {
            inside = !inside;
        }
        j = i;
    }

    if !touches_box {
        if !inside {
            return None;
        }
        return Some(vec![
            [-clip_bound_m, -clip_bound_m],
            [clip_bound_m, -clip_bound_m],
            [clip_bound_m, clip_bound_m],
            [-clip_bound_m, clip_bound_m],
        ]);
    }

    let proj = project_poly_ring_to_meters_fast(
        &collapse_runs_outside_box(ring, q_min_lon, q_max_lon, q_min_lat, q_max_lat),
        origin_lon,
        origin_lat,
        m_per_deg_lon,
        m_per_deg_lat,
    );
    let clipped = clip_ring_to_square_box(&proj, clip_bound_m);
    if clipped.len() >= 3 {
        Some(clipped)
    } else {
        None
    }
}

pub fn point_in_ring_with_bbox(x: f64, y: f64, item: &MeterRingWithBbox) -> bool {
    let [min_x, min_y, max_x, max_y] = item.bbox;
    if x < min_x || x > max_x || y < min_y || y > max_y {
        return false;
    }
    point_in_poly(x, y, &item.ring)
}

/// A ring's edges filed under the horizontal bands they pass through (edge `i` runs from vertex `i - 1` to vertex `i`).
#[derive(Clone, Debug)]
pub struct RingBands {
    pub min_y: f64,
    pub bands_per_meter: f64,
    pub last_band: i32,
    /// Band `b` holds `edges[start[b] .. start[b + 1])`.
    pub start: Vec<i32>,
    pub edges: Vec<i32>,
}

/// Bands for a long ring, or null for one short enough to test edge by edge (or with no usable height).
pub fn build_ring_bands(item: &MeterRingWithBbox) -> Option<RingBands> {
    let ring = &item.ring;
    let n = ring.len();
    if n < 24 {
        return None;
    }
    let min_y = item.bbox[1];
    let span = item.bbox[3] - min_y;
    if !(span > 0.0) || !span.is_finite() {
        return None;
    }
    for p in ring {
        if !p[0].is_finite() || !p[1].is_finite() {
            return None;
        }
    }
    let band_count = std::cmp::min(256, (n >> 1) as i32);
    let last_band = band_count - 1;
    let bands_per_meter = band_count as f64 / span;
    // `Math.max(0, Math.min(lastBand, Math.floor(...)))`: finite here (all y are finite).
    let band_of = |y: f64| -> i32 { fmg_js::max(0.0, fmg_js::min(last_band as f64, ((y - min_y) * bands_per_meter).floor())) as i32 };
    let mut start = vec![0i32; band_count as usize + 1];
    let mut j = n - 1;
    for i in 0..n {
        let yi = ring[i][1];
        let yj = ring[j][1];
        let lo = band_of(if yi < yj { yi } else { yj });
        let hi = band_of(if yi < yj { yj } else { yi });
        for b in lo..=hi {
            start[b as usize + 1] += 1;
        }
        j = i;
    }
    for b in 0..band_count as usize {
        start[b + 1] += start[b];
    }
    let mut edges = vec![0i32; start[band_count as usize] as usize];
    let mut fill: Vec<i32> = start[..band_count as usize].to_vec();
    let mut j = n - 1;
    for i in 0..n {
        let yi = ring[i][1];
        let yj = ring[j][1];
        let lo = band_of(if yi < yj { yi } else { yj });
        let hi = band_of(if yi < yj { yj } else { yi });
        for b in lo..=hi {
            edges[fill[b as usize] as usize] = i as i32;
            fill[b as usize] += 1;
        }
        j = i;
    }
    Some(RingBands { min_y, bands_per_meter, last_band, start, edges })
}

/// `pointInRingWithBbox` for a ring with bands: the same crossing test edge for edge, run only on the
/// edges filed under the point's band. An edge counts only when the point's height lies within the
/// edge's own, and every such edge is in that band, so the crossings counted are the same ones.
pub fn point_in_banded_ring(x: f64, y: f64, item: &MeterRingWithBbox, bands: &RingBands) -> bool {
    let [min_x, min_y, max_x, max_y] = item.bbox;
    if x < min_x || x > max_x || y < min_y || y > max_y {
        return false;
    }
    let ring = &item.ring;
    let n = ring.len();
    // A NaN y passes the box test; its band is NaN and `start[NaN]` undefined, so no edge is tested.
    if y.is_nan() {
        return false;
    }
    // y is within the bbox (so >= minY): the band is >= 0 and finite.
    let mut band = ((y - bands.min_y) * bands.bands_per_meter).floor() as i32;
    if band > bands.last_band {
        band = bands.last_band;
    }
    let edges = &bands.edges;
    let mut inside = false;
    let end = bands.start[band as usize + 1] as usize;
    for &e in &edges[bands.start[band as usize] as usize..end] {
        let i = e as usize;
        let pi = ring[i];
        let pj = ring[if i == 0 { n - 1 } else { i - 1 }];
        let xi = pi[0];
        let yi = pi[1];
        let xj = pj[0];
        let yj = pj[1];
        let intersect = (yi > y) != (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
        if intersect {
            inside = !inside;
        }
    }
    inside
}

fn clip_segment_to_box(ax: f64, ay: f64, bx: f64, by: f64, bound: f64) -> Option<[Pt; 2]> {
    let dx = bx - ax;
    let dy = by - ay;
    let mut t0 = 0.0;
    let mut t1 = 1.0;
    let mut check = |p: f64, q: f64| -> bool {
        if p.abs() < 1e-12 {
            return q >= 0.0;
        }
        let r = q / p;
        if p < 0.0 {
            if r > t1 {
                return false;
            }
            if r > t0 {
                t0 = r;
            }
        } else {
            if r < t0 {
                return false;
            }
            if r < t1 {
                t1 = r;
            }
        }
        true
    };
    if !check(-dx, ax + bound) || !check(dx, bound - ax) || !check(-dy, ay + bound) || !check(dy, bound - ay) {
        return None;
    }
    Some([[ax + t0 * dx, ay + t0 * dy], [ax + t1 * dx, ay + t1 * dy]])
}

pub fn clip_coords_to_local_runs(
    coords: &[f32],
    origin_lon: f64,
    origin_lat: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
    bound_m: f64,
) -> Vec<Vec<Pt>> {
    let mut runs: Vec<Vec<Pt>> = Vec::new();
    let count = coords.len() >> 1;
    if count < 2 {
        return runs;
    }

    let mut cur: Vec<Pt> = Vec::new();
    for i in 0..count - 1 {
        let ax = (coords[i * 2] as f64 - origin_lon) * m_per_deg_lon;
        let ay = (coords[i * 2 + 1] as f64 - origin_lat) * m_per_deg_lat;
        let bx = (coords[(i + 1) * 2] as f64 - origin_lon) * m_per_deg_lon;
        let by = (coords[(i + 1) * 2 + 1] as f64 - origin_lat) * m_per_deg_lat;
        if fmg_js::max(ax, bx) < -bound_m
            || fmg_js::min(ax, bx) > bound_m
            || fmg_js::max(ay, by) < -bound_m
            || fmg_js::min(ay, by) > bound_m
        {
            if cur.len() >= 2 {
                runs.push(std::mem::take(&mut cur));
            } else {
                cur.clear();
            }
            continue;
        }
        let Some([p0, p1]) = clip_segment_to_box(ax, ay, bx, by, bound_m) else {
            if cur.len() >= 2 {
                runs.push(std::mem::take(&mut cur));
            } else {
                cur.clear();
            }
            continue;
        };
        if cur.is_empty() {
            cur.push(p0);
            cur.push(p1);
        } else {
            let prev = cur[cur.len() - 1];
            if math::hypot2(prev[0] - p0[0], prev[1] - p0[1]) < 0.5 {
                if math::hypot2(prev[0] - p1[0], prev[1] - p1[1]) >= 0.25 {
                    cur.push(p1);
                }
            } else {
                if cur.len() >= 2 {
                    runs.push(std::mem::take(&mut cur));
                }
                cur = vec![p0, p1];
            }
        }
    }
    if cur.len() >= 2 {
        runs.push(cur);
    }
    runs
}

pub fn compute_river_half_width_m(discharge: f64) -> f64 {
    let q = fmg_js::max(0.05, discharge);
    fmg_js::max(8.0, fmg_js::min(80.0, (14.0 + 14.0 * math::pow(q, 0.42)) * 0.5))
}

pub fn extract_route_bearing(
    coords: &[f32],
    from_start: bool,
    origin_lon: f64,
    origin_lat: f64,
    radius_meters: f64,
    min_dist_m: f64,
) -> Option<f64> {
    let count = coords.len() >> 1;
    if count < 2 {
        return None;
    }

    let read_pt = |idx: usize| -> Pt {
        lon_lat_to_local_meters(origin_lon, origin_lat, coords[idx * 2] as f64, coords[idx * 2 + 1] as f64, radius_meters)
    };

    let p0 = read_pt(if from_start { 0 } else { count - 1 });
    for step in 1..count {
        let idx = if from_start { step } else { count - 1 - step };
        let p = read_pt(idx);
        let dx = p[0] - p0[0];
        let dy = p[1] - p0[1];
        let d = math::hypot2(dx, dy);
        if (d >= min_dist_m || step == count - 1) && d > 1e-3 {
            return Some(math::atan2(dy, dx));
        }
    }
    None
}
