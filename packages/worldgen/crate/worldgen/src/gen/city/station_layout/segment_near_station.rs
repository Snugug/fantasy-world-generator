//! Segment near station helpers (`footprint_outline_samples`, `on_station_footprint`, `on_station_street_block`) for station layout.

use super::station_layout::{FootprintSeg, StationLayout};

/// Points round the outline of a footprint's segments, about every `stepM` metres along each side and
/// across each end: [x, y, …] pairs, for testing ground the footprint would stand on.
/// `footprintOutlineSamples(segs, stepM = 8)`.
pub fn footprint_outline_samples(segs: &[FootprintSeg], step_m: f64) -> Vec<f64> {
    let mut out: Vec<f64> = Vec::new();
    for &[ax, ay, bx, by, r] in segs {
        let len = crate::math::len2(bx - ax, by - ay);
        let ux = if len > 1e-9 { (bx - ax) / len } else { 1.0 };
        let uy = if len > 1e-9 { (by - ay) / len } else { 0.0 };
        let nx = -uy;
        let ny = ux;
        let k = f64::max(1.0, (len / step_m).ceil());
        let mut i = 0.0;
        while i <= k {
            let x = ax + ((bx - ax) * i) / k;
            let y = ay + ((by - ay) * i) / k;
            out.extend_from_slice(&[x + nx * r, y + ny * r, x - nx * r, y - ny * r]);
            if i == 0.0 {
                out.extend_from_slice(&[x - ux * r, y - uy * r]);
            }
            if i == k {
                out.extend_from_slice(&[x + ux * r, y + uy * r]);
            }
            i += 1.0;
        }
    }
    out
}

/// Whether a point (with a radius) touches the station's tracks, platforms, goods shed, building or
/// forecourt. `forStreets`: leave out the freight branch line, which streets cross at level crossings.
pub fn on_station_footprint(layout: Option<&StationLayout>, x: f64, y: f64, r: f64, for_streets: bool) -> bool {
    let Some(layout) = layout else { return false };
    let b = layout.bbox;
    if x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r {
        return false;
    }
    let e = layout.local_box;
    let dx = x - layout.hub[0];
    let dy = y - layout.hub[1];
    let s = dx * layout.u[0] + dy * layout.u[1];
    if s < e[0] - r || s > e[1] + r {
        return false;
    }
    let c = dx * layout.l[0] + dy * layout.l[1];
    if c < e[2] - r || c > e[3] + r {
        return false;
    }
    (if for_streets { &layout.street_cut } else { &layout.footprint }).overlaps(x, y, r, 0.0)
}

/// Whether a point (with a radius) touches what a street may not cross at the station.
pub fn on_station_street_block(layout: &StationLayout, x: f64, y: f64, r: f64) -> bool {
    let b = layout.bbox;
    if x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r {
        return false;
    }
    layout.street_block.overlaps(x, y, r, 0.0)
}

/// Whether a point (with a radius) touches a platform or the goods shed.
pub fn on_station_platform(layout: &StationLayout, x: f64, y: f64, r: f64) -> bool {
    let b = layout.bbox;
    if x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r {
        return false;
    }
    layout.platform_block.overlaps(x, y, r, 0.0)
}

/// Whether a segment may come within r of the station (its box along the axis); false means it cannot.
pub fn segment_near_station(layout: &StationLayout, ax: f64, ay: f64, bx: f64, by: f64, r: f64) -> bool {
    let e = layout.local_box;
    let h = layout.hub;
    let s0 = (ax - h[0]) * layout.u[0] + (ay - h[1]) * layout.u[1];
    let s1 = (bx - h[0]) * layout.u[0] + (by - h[1]) * layout.u[1];
    let c0 = (ax - h[0]) * layout.l[0] + (ay - h[1]) * layout.l[1];
    let c1 = (bx - h[0]) * layout.l[0] + (by - h[1]) * layout.l[1];
    let mut t_min = 0.0;
    let mut t_max = 1.0;
    let ds = s1 - s0;
    if ds.abs() < 1e-12 {
        if s0 < e[0] - r || s0 > e[1] + r {
            return false;
        }
    } else {
        let mut a = (e[0] - r - s0) / ds;
        let mut b = (e[1] + r - s0) / ds;
        if a > b {
            std::mem::swap(&mut a, &mut b);
        }
        if a > t_min {
            t_min = a;
        }
        if b < t_max {
            t_max = b;
        }
        if t_min > t_max {
            return false;
        }
    }
    let dc = c1 - c0;
    if dc.abs() < 1e-12 {
        if c0 < e[2] - r || c0 > e[3] + r {
            return false;
        }
    } else {
        let mut a = (e[2] - r - c0) / dc;
        let mut b = (e[3] + r - c0) / dc;
        if a > b {
            std::mem::swap(&mut a, &mut b);
        }
        if a > t_min {
            t_min = a;
        }
        if b < t_max {
            t_max = b;
        }
        if t_min > t_max {
            return false;
        }
    }
    true
}
