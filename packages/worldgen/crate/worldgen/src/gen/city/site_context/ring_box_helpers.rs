//! Ring projection and outside-box run collapsing helpers for city site context.

use crate::gen::city::geom_helpers::Pt;

/// `projectPolyRingToMetersFast(ring, originLon, originLat, mPerDegLon, mPerDegLat)`.
pub fn project_poly_ring_to_meters_fast(
    ring: &[[f64; 2]],
    origin_lon: f64,
    origin_lat: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
) -> Vec<Pt> {
    ring.iter()
        .map(|pt| [(pt[0] - origin_lon) * m_per_deg_lon, (pt[1] - origin_lat) * m_per_deg_lat])
        .collect()
}

pub fn bbox_overlaps_range(bbox: &[f64; 4], extent: f64) -> bool {
    bbox[2] >= -extent && bbox[0] <= extent && bbox[3] >= -extent && bbox[1] <= extent
}

/// A coastline ring with every run of consecutive vertices in one and the same region outside the box
/// (beyond one side, or beyond a corner) shortened to the run's first and last vertex.
pub fn collapse_runs_outside_box(ring: &[[f64; 2]], min_x: f64, max_x: f64, min_y: f64, max_y: f64) -> Vec<[f64; 2]> {
    let n = ring.len();
    if n < 4 {
        return ring.to_vec();
    }
    let ex = (max_x - min_x) * 1e-4;
    let ey = (max_y - min_y) * 1e-4;
    let code = |p: &[f64; 2]| -> u32 {
        (if p[0] < min_x - ex {
            1
        } else if p[0] > max_x + ex {
            2
        } else if p[0] >= min_x + ex && p[0] <= max_x - ex {
            0
        } else {
            16
        }) | (if p[1] < min_y - ey {
            4
        } else if p[1] > max_y + ey {
            8
        } else if p[1] >= min_y + ey && p[1] <= max_y - ey {
            0
        } else {
            16
        })
    };
    let mut out: Vec<[f64; 2]> = Vec::with_capacity(n);
    out.push(ring[0]);
    let mut prev = code(&ring[0]);
    let mut c = code(&ring[1]);
    for i in 1..n - 1 {
        let next = code(&ring[i + 1]);
        if !(c != 0 && (c & 16) == 0 && prev == c && next == c) {
            out.push(ring[i]);
        }
        prev = c;
        c = next;
    }
    out.push(ring[n - 1]);
    out
}
