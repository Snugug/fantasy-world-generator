//! Organic island-spine primitives and non-fusion sea-channel clearance geometry for `archipelago` (#58).
//!
//! Builds realistic, non-circular island morphologies (arcuate spines like Sumatra/Java/Honshu/Cuba,
//! multi-peninsula forked masses like Sulawesi/Luzon/Mindanao, hooked crescent caldera arcs,
//! elongated medium chain islands, and sharp volcanic islets) checked via exact segment distance.

use super::build_warp_grid::clamp;
use crate::core::Prng;

/// One tapered spine segment inside an island (`(ax, ay) -> (bx, by)` with half-widths `ra, rb`).
#[derive(Clone, Copy, Debug)]
pub struct IslandSpineSeg {
    pub ax: f64,
    pub ay: f64,
    pub bx: f64,
    pub by: f64,
    pub ra: f64,
    pub rb: f64,
}

impl IslandSpineSeg {
    #[inline]
    pub fn max_r(self) -> f64 {
        self.ra.max(self.rb)
    }
}

/// One planned island in canonical physical `[0, span_x] × [0, span_y]` space.
#[derive(Clone, Debug)]
pub struct IslandSpec {
    pub segs: Vec<IslandSpineSeg>,
    pub peak_h: f64,
    pub max_r: f64,
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
    pub warp_salt: f64,
    pub bay_freq: f64,
    pub ridge_sharpness: f64,
}

/// Quadratic Bezier arc spine used to arrange volcanic and subduction island chains.
#[derive(Clone, Copy)]
pub struct ArcCurve {
    pub p0: [f64; 2],
    pub p1: [f64; 2],
    pub p2: [f64; 2],
}

impl ArcCurve {
    pub fn eval(&self, t: f64) -> ([f64; 2], f64) {
        let u = 1.0 - t;
        let x = u * u * self.p0[0] + 2.0 * u * t * self.p1[0] + t * t * self.p2[0];
        let y = u * u * self.p0[1] + 2.0 * u * t * self.p1[1] + t * t * self.p2[1];
        let dx = 2.0 * u * (self.p1[0] - self.p0[0]) + 2.0 * t * (self.p2[0] - self.p1[0]);
        let dy = 2.0 * u * (self.p1[1] - self.p0[1]) + 2.0 * t * (self.p2[1] - self.p1[1]);
        ([x, y], dy.atan2(dx))
    }
}

/// Builds an arc curve spanning the canvas along `tangent` with lateral curvature `bow` along `normal`.
pub fn make_canvas_arc(
    center: [f64; 2],
    tangent: [f64; 2],
    normal: [f64; 2],
    half_span: f64,
    bow: f64,
    sx: f64,
    sy: f64,
) -> ArcCurve {
    let clamp_pt = |x: f64, y: f64| [clamp(x, 0.09 * sx, 0.91 * sx), clamp(y, 0.09 * sy, 0.91 * sy)];
    let p0 = clamp_pt(
        center[0] - tangent[0] * half_span - normal[0] * bow * 0.45,
        center[1] - tangent[1] * half_span - normal[1] * bow * 0.45,
    );
    let p1 = clamp_pt(center[0] + normal[0] * bow, center[1] + normal[1] * bow);
    let p2 = clamp_pt(
        center[0] + tangent[0] * half_span - normal[0] * bow * 0.45,
        center[1] + tangent[1] * half_span - normal[1] * bow * 0.45,
    );
    ArcCurve { p0, p1, p2 }
}

/// Closest point distance and parametric `t ∈ [0, 1]` from `(px, py)` to segment `(ax, ay)-(bx, by)`.
#[inline]
pub fn point_seg_dist_t(px: f64, py: f64, seg: IslandSpineSeg) -> (f64, f64) {
    let dx = seg.bx - seg.ax;
    let dy = seg.by - seg.ay;
    let len_sq = dx * dx + dy * dy;
    let t = if len_sq < 1e-12 {
        0.0
    } else {
        clamp(((px - seg.ax) * dx + (py - seg.ay) * dy) / len_sq, 0.0, 1.0)
    };
    let qx = seg.ax + dx * t;
    let qy = seg.ay + dy * t;
    (crate::math::len2(px - qx, py - qy), t)
}

#[inline]
fn orient(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64) -> f64 {
    (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

/// Exact Euclidean distance between two line segments.
pub fn seg_to_seg_dist(s1: IslandSpineSeg, s2: IslandSpineSeg) -> f64 {
    let o1 = orient(s1.ax, s1.ay, s1.bx, s1.by, s2.ax, s2.ay);
    let o2 = orient(s1.ax, s1.ay, s1.bx, s1.by, s2.bx, s2.by);
    let o3 = orient(s2.ax, s2.ay, s2.bx, s2.by, s1.ax, s1.ay);
    let o4 = orient(s2.ax, s2.ay, s2.bx, s2.by, s1.bx, s1.by);
    if o1 * o2 < 0.0 && o3 * o4 < 0.0 {
        return 0.0;
    }
    let d1 = point_seg_dist_t(s1.ax, s1.ay, s2).0;
    let d2 = point_seg_dist_t(s1.bx, s1.by, s2).0;
    let d3 = point_seg_dist_t(s2.ax, s2.ay, s1).0;
    let d4 = point_seg_dist_t(s2.bx, s2.by, s1).0;
    d1.min(d2).min(d3.min(d4))
}

/// True when `cand` stays clear of the map border and maintains `gap` open sea from all `placed`.
pub fn island_fits(cand: &IslandSpec, placed: &[IslandSpec], sx: f64, sy: f64, gap: f64) -> bool {
    let s = (sx * sy).sqrt();
    let pad_x = 0.052 * sx + 0.008 * s;
    let pad_y = 0.052 * sy + 0.008 * s;
    for seg in &cand.segs {
        let r = seg.max_r();
        if seg.ax < pad_x + r || seg.ax > sx - pad_x - r || seg.bx < pad_x + r || seg.bx > sx - pad_x - r {
            return false;
        }
        if seg.ay < pad_y + r || seg.ay > sy - pad_y - r || seg.by < pad_y + r || seg.by > sy - pad_y - r {
            return false;
        }
    }
    for other in placed {
        let bound_pad = (cand.max_r + other.max_r) * 1.12 + gap + 0.01 * s;
        if cand.max_x + bound_pad < other.min_x
            || other.max_x + bound_pad < cand.min_x
            || cand.max_y + bound_pad < other.min_y
            || other.max_y + bound_pad < cand.min_y
        {
            continue;
        }
        for &sa in &cand.segs {
            for &sb in &other.segs {
                let min_clear = (sa.max_r() + sb.max_r()) * 1.12 + gap;
                if seg_to_seg_dist(sa, sb) < min_clear {
                    return false;
                }
            }
        }
    }
    true
}

/// Attempts to place an island from `make_cand` up to `tries` times without breaching `gap`.
pub fn try_place(
    placed: &mut Vec<IslandSpec>,
    sx: f64,
    sy: f64,
    gap: f64,
    tries: usize,
    mut make_cand: impl FnMut(usize) -> IslandSpec,
) -> bool {
    for attempt in 0..tries {
        let cand = make_cand(attempt);
        if island_fits(&cand, placed, sx, sy, gap) {
            placed.push(cand);
            return true;
        }
    }
    false
}

/// Finalizes an `IslandSpec` from its spine segments, computing tight AABB bounds.
pub fn finalize_island(
    segs: Vec<IslandSpineSeg>,
    peak_h: f64,
    bay_freq: f64,
    ridge_sharpness: f64,
    rng: &mut Prng,
) -> IslandSpec {
    let (mut min_x, mut max_x, mut min_y, mut max_y, mut max_r) =
        (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY, 0.0_f64);
    for seg in &segs {
        min_x = min_x.min(seg.ax).min(seg.bx);
        max_x = max_x.max(seg.ax).max(seg.bx);
        min_y = min_y.min(seg.ay).min(seg.by);
        max_y = max_y.max(seg.ay).max(seg.by);
        max_r = max_r.max(seg.ra).max(seg.rb);
    }
    IslandSpec {
        segs,
        peak_h,
        max_r,
        min_x,
        max_x,
        min_y,
        max_y,
        warp_salt: rng.range(-48.0, 48.0),
        bay_freq,
        ridge_sharpness,
    }
}

/// Builds a major anchor island with high-character non-oval geomorphology:
/// - morph 0: elongated sweeping arcuate spine (Sumatra / Java / Honshu / Cuba / Palawan)
/// - morph 1: multi-peninsula forked mass (Sulawesi / Luzon / Mindanao / Halmahera)
/// - morph 2: irregular waisted mountain island with flanking headlands (Crete / Hispaniola)
/// - morph 3: hooked crescent wrapping a deep sheltered gulf (Milos / Maui / Hokkaido)
pub fn build_anchor_island(
    cx: f64,
    cy: f64,
    tangent_ang: f64,
    scale: f64,
    rng: &mut Prng,
) -> IslandSpec {
    let ang = tangent_ang + rng.range(-0.32, 0.32);
    let (tx, ty) = (ang.cos(), ang.sin());
    let (nx, ny) = (-ty, tx);
    let morph = rng.int(0.0, 3.0) as u8;
    let mut segs: Vec<IslandSpineSeg> = Vec::with_capacity(5);
    let (half_len, r_mid) = match morph {
        0 => (rng.range(0.082, 0.122) * scale, rng.range(0.037, 0.048) * scale),
        1 => (rng.range(0.070, 0.104) * scale, rng.range(0.038, 0.049) * scale),
        2 => (rng.range(0.072, 0.108) * scale, rng.range(0.041, 0.052) * scale),
        _ => (rng.range(0.068, 0.102) * scale, rng.range(0.036, 0.047) * scale),
    };
    let bow_sign = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let bow = if morph == 3 {
        bow_sign * rng.range(0.048, 0.072) * scale
    } else {
        bow_sign * rng.range(0.022, 0.046) * scale
    };
    let p0 = (cx - tx * half_len - nx * bow * 0.65, cy - ty * half_len - ny * bow * 0.65);
    let p1 = (cx - tx * half_len * 0.22 + nx * bow * 0.55, cy - ty * half_len * 0.22 + ny * bow * 0.55);
    let p2 = (cx + tx * half_len * 0.34 + nx * bow * 0.38, cy + ty * half_len * 0.34 + ny * bow * 0.38);
    let p3 = (cx + tx * half_len - nx * bow * 0.60, cy + ty * half_len - ny * bow * 0.60);
    let r_a = r_mid * rng.range(0.42, 0.72);
    let r_b = r_mid * rng.range(0.70, 1.04);
    let r_c = r_mid * rng.range(0.38, 0.68);
    segs.push(IslandSpineSeg { ax: p0.0, ay: p0.1, bx: p1.0, by: p1.1, ra: r_a, rb: r_mid });
    segs.push(IslandSpineSeg { ax: p1.0, ay: p1.1, bx: p2.0, by: p2.1, ra: r_mid, rb: r_b });
    segs.push(IslandSpineSeg { ax: p2.0, ay: p2.1, bx: p3.0, by: p3.1, ra: r_b, rb: r_c });
    let spur_count = if morph == 1 { 2 } else if morph == 2 || rng.next_unit() < 0.50 { 1 } else { 0 };
    for si in 0..spur_count {
        let side = if si == 0 { -bow_sign } else { bow_sign };
        let spur_ang = ang + side * rng.range(0.88, 1.75);
        let spur_len = rng.range(0.048, 0.088) * scale;
        let base = if si == 0 { p1 } else { p2 };
        segs.push(IslandSpineSeg {
            ax: base.0,
            ay: base.1,
            bx: base.0 + spur_ang.cos() * spur_len,
            by: base.1 + spur_ang.sin() * spur_len,
            ra: r_mid * 0.78,
            rb: r_mid * rng.range(0.36, 0.58),
        });
    }
    let peak = rng.range(48.0, 64.0);
    let bay_freq = rng.range(4.4, 6.4);
    let sharpness = rng.range(1.36, 1.58);
    finalize_island(segs, peak, bay_freq, sharpness, rng)
}

/// Builds an elongated, irregular medium chain island (curved ridge + optional peninsula headland).
pub fn build_medium_island(
    cx: f64,
    cy: f64,
    tangent_ang: f64,
    scale: f64,
    rng: &mut Prng,
) -> IslandSpec {
    let ang = tangent_ang + rng.range(-0.48, 0.48);
    let (tx, ty) = (ang.cos(), ang.sin());
    let (nx, ny) = (-ty, tx);
    let half_len = rng.range(0.048, 0.092) * scale;
    let r_mid = rng.range(0.034, 0.047) * scale;
    let bow = rng.range(-0.026, 0.026) * scale;
    let p0 = (cx - tx * half_len - nx * bow * 0.4, cy - ty * half_len - ny * bow * 0.4);
    let p1 = (cx + nx * bow * 0.7, cy + ny * bow * 0.7);
    let p2 = (cx + tx * half_len - nx * bow * 0.4, cy + ty * half_len - ny * bow * 0.4);
    let mut segs = vec![
        IslandSpineSeg { ax: p0.0, ay: p0.1, bx: p1.0, by: p1.1, ra: r_mid * rng.range(0.45, 0.78), rb: r_mid },
        IslandSpineSeg { ax: p1.0, ay: p1.1, bx: p2.0, by: p2.1, ra: r_mid, rb: r_mid * rng.range(0.42, 0.75) },
    ];
    if rng.next_unit() < 0.42 {
        let side = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
        let s_ang = ang + side * rng.range(0.95, 1.70);
        let s_len = rng.range(0.028, 0.052) * scale;
        segs.push(IslandSpineSeg {
            ax: p1.0,
            ay: p1.1,
            bx: p1.0 + s_ang.cos() * s_len,
            by: p1.1 + s_ang.sin() * s_len,
            ra: r_mid * 0.75,
            rb: r_mid * rng.range(0.38, 0.58),
        });
    }
    let peak = rng.range(38.0, 54.0);
    let bay_freq = rng.range(5.6, 8.0);
    let sharpness = rng.range(1.30, 1.52);
    finalize_island(segs, peak, bay_freq, sharpness, rng)
}

/// Builds a crisp small volcanic islet, ridge skerry, or coral atoll islet (irregular, not a dot).
pub fn build_small_islet(
    cx: f64,
    cy: f64,
    tangent_ang: f64,
    radius_frac: f64,
    scale: f64,
    peak_h: f64,
    rng: &mut Prng,
) -> IslandSpec {
    let ang = tangent_ang + rng.range(-0.85, 0.85);
    let r = radius_frac * scale * 1.12;
    let half_len = r * rng.range(0.55, 1.45);
    let seg = IslandSpineSeg {
        ax: cx - ang.cos() * half_len,
        ay: cy - ang.sin() * half_len,
        bx: cx + ang.cos() * half_len,
        by: cy + ang.sin() * half_len,
        ra: r * rng.range(0.65, 1.02),
        rb: r * rng.range(0.48, 0.90),
    };
    let bay_freq = rng.range(7.2, 10.5);
    let sharpness = rng.range(1.16, 1.42);
    finalize_island(vec![seg], peak_h, bay_freq, sharpness, rng)
}
