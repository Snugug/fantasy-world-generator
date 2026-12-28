//! Archetype builders for `atoll` (Epic #28): ClassicRing, HorseshoeCrescent, BarrierReefPeak,
//! TwinLagoon, and AtollCluster across arbitrary sheet aspect ratios.

use super::atoll_layout::{
    build_passes, fit_ring_radii, make_organic_ring, push_inner_sand_cays, wrap_angle, AtollArchetype, AtollLayout,
    AtollRingSpec, InnerIslandSpec, PassSpec,
};
use super::get_blob_power::clamp;
use crate::core::Prng;
use std::f64::consts::{FRAC_PI_2, PI, TAU};

fn pick_archetype(rng: &mut Prng) -> AtollArchetype {
    let r = rng.next_unit();
    if r < 0.24 {
        AtollArchetype::ClassicRing
    } else if r < 0.44 {
        AtollArchetype::HorseshoeCrescent
    } else if r < 0.64 {
        AtollArchetype::BarrierReefPeak
    } else if r < 0.82 {
        AtollArchetype::TwinLagoon
    } else {
        AtollArchetype::AtollCluster
    }
}

/// Places a central eroded residual volcanic peak (and optional small volcanic satellite islet)
/// inside a Bora Bora / Maupiti / Chuuk barrier-reef lagoon with wide clear water all around.
fn add_barrier_volcanic_remnant(rng: &mut Prng, ring: &mut AtollRingSpec) {
    let min_r = ring.rx.min(ring.ry);
    let off_ang = rng.range(0.0, TAU);
    let off_d = rng.range(0.0, 0.14) * min_r;
    let peak_rx = rng.range(0.24, 0.34) * min_r;
    let peak_ry = peak_rx * rng.range(0.68, 0.94);
    let a = rng.range(0.0, PI);
    ring.inner_islands.push(InnerIslandSpec {
        cx: ring.cx + off_ang.cos() * off_d,
        cy: ring.cy + off_ang.sin() * off_d,
        rx: peak_rx,
        ry: peak_ry,
        cos_a: a.cos(),
        sin_a: a.sin(),
        peak_h: rng.range(52.0, 62.0),
        is_volcanic: true,
        salt: rng.range(1.0, 40.0),
    });
    if rng.next_unit() < 0.55 {
        let sat_ang = off_ang + PI + rng.range(-0.6, 0.6);
        let sat_d = rng.range(0.32, 0.42) * min_r;
        let sat_r = rng.range(0.08, 0.13) * min_r;
        let sa = rng.range(0.0, PI);
        ring.inner_islands.push(InnerIslandSpec {
            cx: ring.cx + sat_ang.cos() * sat_d,
            cy: ring.cy + sat_ang.sin() * sat_d,
            rx: sat_r * 1.25,
            ry: sat_r * 0.80,
            cos_a: sa.cos(),
            sin_a: sa.sin(),
            peak_h: rng.range(31.0, 42.0),
            is_volcanic: true,
            salt: rng.range(1.0, 40.0),
        });
    }
}

fn build_single_atoll(rng: &mut Prng, archetype: AtollArchetype, sx: f64, sy: f64) -> Vec<AtollRingSpec> {
    let min_s = sx.min(sy);
    let long_ang = if sx >= sy { 0.0 } else { FRAC_PI_2 };
    let rot = if rng.next_unit() < 0.65 { long_ang + rng.range(-0.72, 0.72) } else { rng.range(0.0, TAU) };
    let aspect = rng.range(0.58, 0.90);
    let raw_rx = rng.range(0.38, 0.50) * min_s;
    let raw_ry = raw_rx * aspect;
    let (rx, ry, ext_x, ext_y) = fit_ring_radii(raw_rx, raw_ry, rot, 1.24, sx, sy, 0.088);

    let jx = (sx * 0.5 - ext_x - 0.088 * sx).max(0.0) * 0.45;
    let jy = (sy * 0.5 - ext_y - 0.088 * sy).max(0.0) * 0.45;
    let cx = 0.5 * sx + rng.range(-jx, jx);
    let cy = 0.5 * sy + rng.range(-jy, jy);
    let rim_hw = match archetype {
        AtollArchetype::HorseshoeCrescent => rng.range(0.038, 0.052) * min_s,
        _ => rng.range(0.035, 0.048) * min_s,
    };

    let (passes, coverage) = match archetype {
        AtollArchetype::HorseshoeCrescent => {
            let jaw = (rng.range(0.0, TAU), rng.range(0.44, 0.72));
            let pass_n = rng.int(3.0, 5.0) as usize;
            let cov = rng.range(0.66, 0.78);
            (build_passes(rng, pass_n, Some(jaw), None), cov)
        }
        AtollArchetype::BarrierReefPeak => {
            let pass_n = rng.int(4.0, 6.0) as usize;
            let cov = rng.range(0.62, 0.74);
            (build_passes(rng, pass_n, None, None), cov)
        }
        _ => {
            let pass_n = rng.int(4.0, 6.0) as usize;
            let cov = rng.range(0.64, 0.76);
            (build_passes(rng, pass_n, None, None), cov)
        }
    };

    let mut ring = make_organic_ring(rng, cx, cy, rx, ry, rot, rim_hw, passes, coverage);
    match archetype {
        AtollArchetype::BarrierReefPeak => add_barrier_volcanic_remnant(rng, &mut ring),
        AtollArchetype::HorseshoeCrescent => {
            if rng.next_unit() < 0.70 {
                push_inner_sand_cays(rng, &mut ring, 1);
            }
        }
        _ => {
            if rng.next_unit() < 0.55 {
                let cay_n = rng.int(1.0, 2.0) as usize;
                push_inner_sand_cays(rng, &mut ring, cay_n);
            }
        }
    }
    vec![ring]
}

fn build_twin_lagoon(rng: &mut Prng, sx: f64, sy: f64) -> Vec<AtollRingSpec> {
    let min_s = sx.min(sy);
    let long_ang = if sx >= sy { 0.0 } else { FRAC_PI_2 };
    let axis = long_ang + rng.range(-0.58, 0.58);
    let (ax, ay) = (axis.cos(), axis.sin());

    let r1 = rng.range(0.24, 0.30) * min_s;
    let r2 = r1 * rng.range(0.74, 0.92);
    let sep = (r1 + r2) * rng.range(0.92, 1.04);
    let half_span_x = (sep * 0.5 * ax.abs() + r1 * 1.18).max(1e-6);
    let half_span_y = (sep * 0.5 * ay.abs() + r1 * 1.18).max(1e-6);
    let fit = f64::min(1.0, f64::min((sx * 0.40) / half_span_x, (sy * 0.40) / half_span_y));
    let (r1, r2, sep) = (r1 * fit, r2 * fit, sep * fit);

    let mid_x = 0.5 * sx + rng.range(-0.04, 0.04) * sx;
    let mid_y = 0.5 * sy + rng.range(-0.04, 0.04) * sy;
    let shift1 = -sep * (r2 / (r1 + r2));
    let shift2 = sep * (r1 / (r1 + r2));
    let rim_hw = rng.range(0.028, 0.039) * min_s * fit.max(0.84);

    let specs = [
        (mid_x + ax * shift1, mid_y + ay * shift1, r1, axis),
        (mid_x + ax * shift2, mid_y + ay * shift2, r2, axis + PI),
    ];
    let mut rings = Vec::with_capacity(2);
    for (cx, cy, r_maj, link_world_ang) in specs {
        let rot = axis + rng.range(-0.35, 0.35);
        let rx = r_maj * rng.range(0.95, 1.12);
        let ry = r_maj * rng.range(0.72, 0.92);
        let link_local = wrap_angle(link_world_ang - rot);
        let pass_n = rng.int(3.0, 5.0) as usize;
        let mut passes = build_passes(rng, pass_n, None, Some(link_local));
        let link_hw = rng.range(0.28, 0.42);
        let link_depth = rng.range(17.5, 18.4);
        passes.push(PassSpec { angle: link_local, half_width_rad: link_hw, depth_h: link_depth });
        let cov = rng.range(0.62, 0.74);
        rings.push(make_organic_ring(rng, cx, cy, rx, ry, rot, rim_hw, passes, cov));
    }
    rings
}

fn build_atoll_cluster(rng: &mut Prng, sx: f64, sy: f64) -> Vec<AtollRingSpec> {
    let min_s = sx.min(sy);
    let max_s = sx.max(sy);
    let count = if max_s / min_s >= 1.28 && rng.next_unit() < 0.58 { 3usize } else { 2usize };
    let long_ang = if sx >= sy { 0.0 } else { FRAC_PI_2 };
    let chain_ang = long_ang + rng.range(-0.42, 0.42);
    let (tx, ty) = (chain_ang.cos(), chain_ang.sin());
    let (nx, ny) = (-ty, tx);
    let bow = (if rng.next_unit() < 0.5 { 1.0 } else { -1.0 }) * rng.range(0.06, 0.14) * min_s;
    let chord = rng.range(0.50, 0.64) * max_s;

    let slots: Vec<(f64, f64)> = if count == 3 {
        vec![(-0.48, rng.range(0.20, 0.25)), (0.04, rng.range(0.16, 0.21)), (0.48, rng.range(0.14, 0.19))]
    } else {
        let flip = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
        vec![(-0.42 * flip, rng.range(0.23, 0.29)), (0.42 * flip, rng.range(0.16, 0.22))]
    };

    let mut rings = Vec::with_capacity(count);
    for (s_t, r_frac) in slots {
        let r_base = r_frac * min_s;
        let rot = rng.range(0.0, TAU);
        let rx = r_base * rng.range(0.95, 1.14);
        let ry = r_base * rng.range(0.68, 0.90);
        let bow_off = (1.0 - 4.0 * s_t * s_t).max(-0.2) * bow;
        let pad = rx.max(ry) * 1.24 + 0.06 * min_s;
        let cx = clamp(0.5 * sx + tx * (s_t * chord) + nx * bow_off, pad, (sx - pad).max(pad));
        let cy = clamp(0.5 * sy + ty * (s_t * chord) + ny * bow_off, pad, (sy - pad).max(pad));
        let rim_hw = clamp(r_base * 0.155, 0.024 * min_s, 0.038 * min_s);
        let pass_n = rng.int(4.0, 5.0) as usize;
        let passes = build_passes(rng, pass_n, None, None);
        let cov = rng.range(0.66, 0.78);
        let mut ring = make_organic_ring(rng, cx, cy, rx, ry, rot, rim_hw, passes, cov);
        if r_base >= 0.22 * min_s && rng.next_unit() < 0.40 {
            push_inner_sand_cays(rng, &mut ring, 1);
        }
        rings.push(ring);
    }
    separate_cluster_rings(&mut rings, sx, sy, min_s);
    rings
}

/// Gently pushes cluster rings apart if their outer rims came too close so a clean deep-ocean
/// channel always separates distinct sister atolls.
fn separate_cluster_rings(rings: &mut [AtollRingSpec], sx: f64, sy: f64, min_s: f64) {
    let min_gap = 0.055 * min_s;
    for _ in 0..4 {
        for i in 0..rings.len() {
            for j in (i + 1)..rings.len() {
                let dx = rings[j].cx - rings[i].cx;
                let dy = rings[j].cy - rings[i].cy;
                let dist = crate::math::len2(dx, dy).max(1e-6);
                let need = rings[i].rx.max(rings[i].ry) * 1.12 + rings[j].rx.max(rings[j].ry) * 1.12 + min_gap;
                if dist < need {
                    let push = (need - dist) * 0.52;
                    let (ux, uy) = (dx / dist, dy / dist);
                    let shrink = if dist < need * 0.84 { 0.93 } else { 1.0 };
                    for (idx, sign) in [(i, -1.0), (j, 1.0)] {
                        rings[idx].rx *= shrink;
                        rings[idx].ry *= shrink;
                        let pad = rings[idx].rx.max(rings[idx].ry) * 1.22 + 0.055 * min_s;
                        rings[idx].cx = clamp(rings[idx].cx + ux * push * sign, pad, (sx - pad).max(pad));
                        rings[idx].cy = clamp(rings[idx].cy + uy * push * sign, pad, (sy - pad).max(pad));
                    }
                }
            }
        }
    }
}

/// Builds the full seed-specific coral-atoll layout in isotropic metric canvas space.
pub fn build_atoll_layout(rng: &mut Prng, span_x: f64, span_y: f64) -> AtollLayout {
    let archetype = pick_archetype(rng);
    let rings = match archetype {
        AtollArchetype::ClassicRing | AtollArchetype::HorseshoeCrescent | AtollArchetype::BarrierReefPeak => {
            build_single_atoll(rng, archetype, span_x, span_y)
        }
        AtollArchetype::TwinLagoon => build_twin_lagoon(rng, span_x, span_y),
        AtollArchetype::AtollCluster => build_atoll_cluster(rng, span_x, span_y),
    };
    AtollLayout { archetype, span_x, span_y, min_span: span_x.min(span_y), rings }
}
