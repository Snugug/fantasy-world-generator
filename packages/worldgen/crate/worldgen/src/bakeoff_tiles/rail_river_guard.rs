//! Pure pointwise ocean-, lake-, harbor-quay-, civic-plaza-, and same-bank-river-preserving
//! rail warp guard matching `rail-river-guard.ts` and `river-chord-queries.ts`.

use super::local_poly_geom::{dist_sq_point_to_segment, point_in_flat_poly, seg_seg_dist_sq, LocalWaterPoly};
use super::macro_adjust::{map_onto_station_axis, throat_end_radius, StationThroat, THROAT_LEAD_M, THROAT_SWITCH_HEEL_M};
use super::rail_river_guard_index::{
    classify_point_in_ocean_or_lake, classify_point_in_poly, classify_point_in_poly_list, classify_point_in_river,
    segment_hits_ocean_or_lake, segment_hits_poly_list, CityLocalRiverGuard, CityLocalWaterIndex, LocalRiverPolygon,
    LocalRiverSegment,
};
use crate::math::len2;

const BANK_PAD_M: f64 = 8.0;
const SHORE_PAD_M: f64 = 8.0;
const QUAY_PAD_M: f64 = 4.0;
const PLAZA_PAD_M: f64 = 6.0;
const HUB_PLAZA_EXCLUSION_M: f64 = 12.0;

#[derive(Clone, Copy, Debug)]
pub struct RailDeflectionBell {
    pub cx: f64,
    pub cy: f64,
    pub sx: f64,
    pub sy: f64,
    pub bell_r: f64,
    pub hx: f64,
    pub hy: f64,
}

fn segment_hits_river_poly(ax: f64, ay: f64, bx: f64, by: f64, p: &LocalRiverPolygon, pad_m: f64) -> bool {
    let (s_min_x, s_max_x) = (ax.min(bx) - pad_m, ax.max(bx) + pad_m);
    let (s_min_y, s_max_y) = (ay.min(by) - pad_m, ay.max(by) + pad_m);
    if p.max_x < s_min_x || p.min_x > s_max_x || p.max_y < s_min_y || p.min_y > s_max_y {
        return false;
    }
    let pad2 = pad_m * pad_m;
    let n = p.outer.len() >> 1;
    let mut j = n.saturating_sub(1);
    for i in 0..n {
        let (ex0, ey0, ex1, ey1) = (p.outer[j * 2], p.outer[j * 2 + 1], p.outer[i * 2], p.outer[i * 2 + 1]);
        j = i;
        if ex0.max(ex1) < s_min_x || ex0.min(ex1) > s_max_x { continue; }
        if ey0.max(ey1) < s_min_y || ey0.min(ey1) > s_max_y { continue; }
        let d2 = seg_seg_dist_sq(ax, ay, bx, by, ex0, ey0, ex1, ey1);
        if if pad_m > 0.0 { d2 < pad2 } else { d2 <= 1e-12 } { return true; }
    }
    point_in_flat_poly(bx, by, &p.outer)
}

/// Collects all river IDs crossed or grazed by segment `(ax, ay) -> (bx, by)` within `pad_m`.
pub fn find_chord_hit_river_ids(
    guard: &CityLocalRiverGuard,
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    pad_m: f64,
) -> Vec<u32> {
    if !guard.has_rivers { return Vec::new(); }
    let (s_min_x, s_max_x) = (ax.min(bx) - pad_m, ax.max(bx) + pad_m);
    let (s_min_y, s_max_y) = (ay.min(by) - pad_m, ay.max(by) + pad_m);
    if guard.river_max_x < s_min_x || guard.river_min_x > s_max_x
        || guard.river_max_y < s_min_y || guard.river_min_y > s_max_y
    {
        return Vec::new();
    }
    let mut hits = Vec::new();
    for s in &guard.segments {
        let r = s.half_w + pad_m;
        if s.max_x + r < s_min_x || s.min_x - r > s_max_x || s.max_y + r < s_min_y || s.min_y - r > s_max_y {
            continue;
        }
        if seg_seg_dist_sq(ax, ay, bx, by, s.ax, s.ay, s.bx, s.by) < r * r && !hits.contains(&s.river_id) {
            hits.push(s.river_id);
        }
    }
    for p in &guard.polygons {
        if !hits.contains(&p.river_id) && segment_hits_river_poly(ax, ay, bx, by, p, pad_m) {
            hits.push(p.river_id);
        }
    }
    hits
}

fn segment_hits_blocked_rivers(
    guard: &CityLocalRiverGuard,
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    pad_m: f64,
    blocked: &[u32],
) -> bool {
    let (s_min_x, s_max_x) = (ax.min(bx) - pad_m, ax.max(bx) + pad_m);
    let (s_min_y, s_max_y) = (ay.min(by) - pad_m, ay.max(by) + pad_m);
    for s in &guard.segments {
        if !blocked.contains(&s.river_id) { continue; }
        let r = s.half_w + pad_m;
        if s.max_x + r < s_min_x || s.min_x - r > s_max_x || s.max_y + r < s_min_y || s.min_y - r > s_max_y {
            continue;
        }
        if seg_seg_dist_sq(ax, ay, bx, by, s.ax, s.ay, s.bx, s.by) < r * r { return true; }
    }
    guard.polygons.iter().any(|p| blocked.contains(&p.river_id) && segment_hits_river_poly(ax, ay, bx, by, p, pad_m))
}

#[allow(clippy::too_many_arguments)]
fn is_same_bank_as_hub(
    guard: &CityLocalRiverGuard,
    ox_m: f64,
    oy_m: f64,
    wx_m: f64,
    wy_m: f64,
    hx_m: f64,
    hy_m: f64,
    river_id: u32,
) -> bool {
    let (dx_oh, dy_oh) = (hx_m - ox_m, hy_m - oy_m);
    let l2_oh = dx_oh * dx_oh + dy_oh * dy_oh;
    if l2_oh < 1e-6 { return true; }
    let (n_ox, n_oy) = (-dy_oh, dx_oh);
    let (mid_x, mid_y) = ((ox_m + wx_m) * 0.5, (oy_m + wy_m) * 0.5);
    let (mut cross_count, mut has_main, mut ref_d2, mut ref_seg): (u32, bool, f64, Option<&LocalRiverSegment>) =
        (0, false, f64::INFINITY, None);
    for s in &guard.segments {
        if s.river_id != river_id { continue; }
        let d2 = dist_sq_point_to_segment(mid_x, mid_y, s.ax, s.ay, s.bx, s.by);
        if d2 < ref_d2 { ref_d2 = d2; ref_seg = Some(s); }
        if s.channel_idx != 0 { continue; }
        has_main = true;
        let da = (s.ax - ox_m) * n_ox + (s.ay - oy_m) * n_oy;
        let db = (s.bx - ox_m) * n_ox + (s.by - oy_m) * n_oy;
        if (da > 0.0) != (db > 0.0) {
            let u = da / (da - db);
            let ix = s.ax + u * (s.bx - s.ax);
            let iy = s.ay + u * (s.by - s.ay);
            let t = ((ix - ox_m) * dx_oh + (iy - oy_m) * dy_oh) / l2_oh;
            if t > 0.0 && t < 1.0 { cross_count += 1; }
        }
    }
    if has_main {
        if (cross_count & 1) == 1 { return false; }
        if cross_count >= 2 { return true; }
        let Some(eps) = guard.main_endpoints.get(&river_id) else { return true };
        if eps.is_empty() { return true; }
        let near_lim2 = (l2_oh.sqrt() * 0.65 + 150.0).powi(2);
        if !eps.iter().any(|&ep| dist_sq_point_to_segment(ep[0], ep[1], ox_m, oy_m, hx_m, hy_m) < near_lim2) {
            return true;
        }
    }
    let Some(rs) = ref_seg else { return false };
    let (rdx, rdy) = (rs.bx - rs.ax, rs.by - rs.ay);
    let s_orig = -(ox_m - rs.ax) * rdy + (oy_m - rs.ay) * rdx;
    let s_hub = -(hx_m - rs.ax) * rdy + (hy_m - rs.ay) * rdx;
    if s_orig.abs() < 1e-4 || s_hub.abs() < 1e-4 { return false; }
    (s_orig > 0.0) == (s_hub > 0.0)
}

fn invert_deflect_bell(p_bent: [f64; 2], bell: &RailDeflectionBell) -> [f64; 2] {
    if bell.bell_r <= 1e-6 || (bell.sx == 0.0 && bell.sy == 0.0) { return p_bent; }
    if len2(p_bent[0] - bell.cx, p_bent[1] - bell.cy) >= bell.bell_r { return p_bent; }
    let inv_r = std::f64::consts::PI / bell.bell_r;
    let (mut ox, mut oy) = (p_bent[0], p_bent[1]);
    for _ in 0..14 {
        let r = len2(ox - bell.cx, oy - bell.cy);
        let w = if r < bell.bell_r { 0.5 * (1.0 + (r * inv_r).cos()) } else { 0.0 };
        let (nx, ny) = (p_bent[0] - w * bell.sx, p_bent[1] - w * bell.sy);
        if (nx - ox).abs() + (ny - oy).abs() < 1e-3 { return [nx, ny]; }
        ox = nx;
        oy = ny;
    }
    [ox, oy]
}

fn bisect_safe_fraction(hi_start: f64, violates: impl Fn(f64) -> bool) -> f64 {
    let (mut lo, mut hi) = (0.0, hi_start);
    for _ in 0..12 {
        let mid = (lo + hi) * 0.5;
        if violates(mid) { hi = mid; } else { lo = mid; }
    }
    lo
}

pub fn is_warped_rail_point_clear(
    p_warped: [f64; 2],
    hx: f64,
    hy: f64,
    origin_x: f64,
    origin_y: f64,
    scale: f64,
    guard: &CityLocalRiverGuard,
) -> bool {
    if guard.is_empty || scale <= 1e-9 { return true; }
    let inv = 1.0 / scale;
    let (wx_m, wy_m) = ((p_warped[0] - origin_x) * inv, (origin_y - p_warped[1]) * inv);
    if guard.has_rivers && classify_point_in_river(guard, wx_m, wy_m, 0.0).0 { return false; }
    let w = &guard.water;
    if (w.has_local_ocean || !w.lake_polys.is_empty()) && classify_point_in_ocean_or_lake(w, wx_m, wy_m, 0.0) {
        return false;
    }
    if !w.quay_polys.is_empty() && classify_point_in_poly_list(&w.quay_polys, wx_m, wy_m, 0.0) { return false; }
    if !w.plaza_polys.is_empty() {
        let (hx_m, hy_m) = ((hx - origin_x) * inv, (origin_y - hy) * inv);
        for plaza in &w.plaza_polys {
            if classify_point_in_poly(plaza, hx_m, hy_m, HUB_PLAZA_EXCLUSION_M, 0.0) { continue; }
            if classify_point_in_poly(plaza, wx_m, wy_m, 0.0, 0.0) { return false; }
        }
    }
    true
}

fn shore_safe_fraction(w: &CityLocalWaterIndex, ox: f64, oy: f64, dx: f64, dy: f64, mut t_max: f64) -> f64 {
    if segment_hits_ocean_or_lake(w, ox, oy, ox + dx * t_max, oy + dy * t_max, SHORE_PAD_M)
        && !classify_point_in_ocean_or_lake(w, ox, oy, 0.0)
    {
        let pad = if classify_point_in_ocean_or_lake(w, ox, oy, SHORE_PAD_M) { 0.0 } else { SHORE_PAD_M };
        if pad == SHORE_PAD_M || segment_hits_ocean_or_lake(w, ox, oy, ox + dx * t_max, oy + dy * t_max, 0.0) {
            t_max = bisect_safe_fraction(t_max, |t| segment_hits_ocean_or_lake(w, ox, oy, ox + dx * t, oy + dy * t, pad));
        }
    }
    t_max
}

fn quay_safe_fraction(w: &CityLocalWaterIndex, ox: f64, oy: f64, dx: f64, dy: f64, mut t_max: f64) -> f64 {
    if !classify_point_in_poly_list(&w.quay_polys, ox, oy, 0.0) {
        let pad = if classify_point_in_poly_list(&w.quay_polys, ox, oy, QUAY_PAD_M) { 0.0 } else { QUAY_PAD_M };
        if segment_hits_poly_list(&w.quay_polys, ox, oy, ox + dx * t_max, oy + dy * t_max, pad) {
            t_max = bisect_safe_fraction(t_max, |t| segment_hits_poly_list(&w.quay_polys, ox, oy, ox + dx * t, oy + dy * t, pad));
        }
    }
    t_max
}

#[allow(clippy::too_many_arguments)]
fn plaza_safe_fraction(w: &CityLocalWaterIndex, ox: f64, oy: f64, dx: f64, dy: f64, hx: f64, hy: f64, mut t_max: f64) -> f64 {
    let active: Vec<LocalWaterPoly> = w.plaza_polys.iter().filter(|p| {
        !classify_point_in_poly(p, hx, hy, HUB_PLAZA_EXCLUSION_M, 0.0)
            && !classify_point_in_poly(p, ox, oy, 0.0, 0.0)
    }).cloned().collect();
    if !active.is_empty() {
        let pad = if classify_point_in_poly_list(&active, ox, oy, PLAZA_PAD_M) { 0.0 } else { PLAZA_PAD_M };
        if segment_hits_poly_list(&active, ox, oy, ox + dx * t_max, oy + dy * t_max, pad) {
            t_max = bisect_safe_fraction(t_max, |t| segment_hits_poly_list(&active, ox, oy, ox + dx * t, oy + dy * t, pad));
        }
    }
    t_max
}

#[allow(clippy::too_many_arguments)]
fn same_bank_safe_fraction(g: &CityLocalRiverGuard, ox: f64, oy: f64, dx: f64, dy: f64, hx: f64, hy: f64, mut t_max: f64) -> f64 {
    let (cx, cy) = (ox + dx * t_max, oy + dy * t_max);
    let hits = find_chord_hit_river_ids(g, ox, oy, cx, cy, BANK_PAD_M);
    if !hits.is_empty() && !classify_point_in_river(g, ox, oy, 0.0).0 {
        let pad = if classify_point_in_river(g, ox, oy, BANK_PAD_M).0 { 0.0 } else { BANK_PAD_M };
        let active = if pad == BANK_PAD_M { hits } else { find_chord_hit_river_ids(g, ox, oy, cx, cy, 0.0) };
        let blocked: Vec<u32> = active.into_iter().filter(|&rid| is_same_bank_as_hub(g, ox, oy, cx, cy, hx, hy, rid)).collect();
        if !blocked.is_empty() {
            t_max = bisect_safe_fraction(t_max, |t| segment_hits_blocked_rivers(g, ox, oy, ox + dx * t, oy + dy * t, pad, &blocked));
        }
    }
    t_max
}

fn near_any_poly(polys: &[LocalWaterPoly], x: f64, y: f64, pad: f64) -> bool {
    polys.iter().any(|p| x >= p.min_x - pad && x <= p.max_x + pad && y >= p.min_y - pad && y <= p.max_y + pad)
}

/// Pure pointwise ocean-, lake-, quay-, plaza-, and same-bank-river-preserving rail warp guard.
pub fn guard_same_bank_rail_point(
    p_bent: [f64; 2],
    p_warped: [f64; 2],
    bell: &RailDeflectionBell,
    origin_x: f64,
    origin_y: f64,
    scale: f64,
    guard: &CityLocalRiverGuard,
) -> [f64; 2] {
    if guard.is_empty || scale <= 1e-9 { return p_warped; }
    let same_as_bent = p_bent[0] == p_warped[0] && p_bent[1] == p_warped[1];
    if same_as_bent && len2(p_bent[0] - bell.cx, p_bent[1] - bell.cy) >= bell.bell_r { return p_warped; }
    let inv = 1.0 / scale;
    let (wx_m, wy_m) = ((p_warped[0] - origin_x) * inv, (origin_y - p_warped[1]) * inv);
    let (hx_m, hy_m) = ((bell.hx - origin_x) * inv, (origin_y - bell.hy) * inv);
    if (wx_m - hx_m).powi(2) + (wy_m - hy_m).powi(2) <= 4.0 { return p_warped; }
    let w = &guard.water;
    if let Some(ref st) = w.station_outline {
        if classify_point_in_poly(st, wx_m, wy_m, 2.0, 0.0) { return p_warped; }
    }
    let extra = if same_as_bent { 0.0 } else { len2(p_warped[0] - p_bent[0], p_warped[1] - p_bent[1]) };
    let max_disp = (len2(bell.sx, bell.sy) + extra) * inv + BANK_PAD_M;
    let near_shore = (w.has_local_ocean || !w.lake_polys.is_empty())
        && (w.shore_edges.is_empty()
            || (wx_m >= w.shore_min_x - max_disp && wx_m <= w.shore_max_x + max_disp
                && wy_m >= w.shore_min_y - max_disp && wy_m <= w.shore_max_y + max_disp));
    let near_rivers = guard.has_rivers
        && wx_m >= guard.river_min_x - max_disp && wx_m <= guard.river_max_x + max_disp
        && wy_m >= guard.river_min_y - max_disp && wy_m <= guard.river_max_y + max_disp;
    let near_quay = near_any_poly(&w.quay_polys, wx_m, wy_m, max_disp + QUAY_PAD_M);
    let near_plaza = near_any_poly(&w.plaza_polys, wx_m, wy_m, max_disp + PLAZA_PAD_M);
    if !near_shore && !near_rivers && !near_quay && !near_plaza { return p_warped; }

    let p_orig = invert_deflect_bell(p_bent, bell);
    if (p_orig[0] - p_warped[0]).abs() + (p_orig[1] - p_warped[1]).abs() < 1e-4 { return p_warped; }
    let (ox_m, oy_m) = ((p_orig[0] - origin_x) * inv, (origin_y - p_orig[1]) * inv);
    let (dx_m, dy_m) = (wx_m - ox_m, wy_m - oy_m);
    let mut t_max = 1.0;
    if near_shore { t_max = shore_safe_fraction(w, ox_m, oy_m, dx_m, dy_m, t_max); }
    if t_max > 0.0 && near_quay { t_max = quay_safe_fraction(w, ox_m, oy_m, dx_m, dy_m, t_max); }
    if t_max > 0.0 && near_plaza { t_max = plaza_safe_fraction(w, ox_m, oy_m, dx_m, dy_m, hx_m, hy_m, t_max); }
    if t_max > 0.0 && near_rivers { t_max = same_bank_safe_fraction(guard, ox_m, oy_m, dx_m, dy_m, hx_m, hy_m, t_max); }
    if t_max >= 1.0 { return p_warped; }
    [p_orig[0] + (p_warped[0] - p_orig[0]) * t_max, p_orig[1] + (p_warped[1] - p_orig[1]) * t_max]
}

/// Maps a deflected point onto the station axis and applies the water/plaza/river guard outside the throat.
#[allow(clippy::too_many_arguments)]
pub fn map_and_guard_throat_point(
    p: [f64; 2],
    throat: &StationThroat,
    forced_side: i8,
    bell: &RailDeflectionBell,
    origin_x: f64,
    origin_y: f64,
    scale: f64,
    guard: Option<&CityLocalRiverGuard>,
) -> [f64; 2] {
    let mapped = map_onto_station_axis(throat, p[0], p[1], forced_side);
    let Some(g) = guard else { return mapped };
    let (dx, dy) = (p[0] - throat.hx, p[1] - throat.hy);
    let len = throat_end_radius(throat, dx, dy, forced_side);
    let r2 = dx * dx + dy * dy;
    if r2 <= len * len + 1e-6 { return mapped; }
    let heel_r = len + (throat.lead * 0.25).min((throat.lead / THROAT_LEAD_M) * THROAT_SWITCH_HEEL_M);
    if r2 <= heel_r * heel_r + 1e-6 { return mapped; }
    let lead_r = len + throat.lead;
    if r2 <= lead_r * lead_r + 1e-6 && is_warped_rail_point_clear(mapped, throat.hx, throat.hy, origin_x, origin_y, scale, g) {
        return mapped;
    }
    guard_same_bank_rail_point(p, mapped, bell, origin_x, origin_y, scale, g)
}
