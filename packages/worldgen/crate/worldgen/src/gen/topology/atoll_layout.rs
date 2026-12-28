//! Core types, contour math, and ring primitives for the `atoll` landmass template (Epic #28).

use crate::core::Prng;
use std::f64::consts::{PI, TAU};

/// Five structurally distinct coral-atoll archetypes so no two seeds collapse into a cookie-cutter circle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AtollArchetype {
    /// Asymmetric elongated / boomerang coral ring (Rangiroa, Kwajalein, Tarawa, Fakarava).
    ClassicRing,
    /// Open-jawed horseshoe or crescent reef rim with a wide ocean mouth (Aldabra, Cocos Keeling).
    HorseshoeCrescent,
    /// Barrier-reef motu ring enclosing a spacious lagoon and central eroded volcanic peak (Bora Bora, Chuuk).
    BarrierReefPeak,
    /// Figure-8 / joined double-lagoon faro complex with a broken central reef sill (Maldives, Jaluit).
    TwinLagoon,
    /// Chain or cluster of 2–3 distinct coral atolls separated by deep abyssal channels (Maldives / Tuamotu).
    AtollCluster,
}

/// Guaranteed navigable tidal reef pass connecting an atoll lagoon to the outer ocean.
#[derive(Clone, Copy, Debug)]
pub struct PassSpec {
    pub angle: f64,
    pub half_width_rad: f64,
    pub depth_h: f64,
}

/// Optional emergent island inside a lagoon: either a low sandy cay or a barrier-reef volcanic peak.
#[derive(Clone, Copy, Debug)]
pub struct InnerIslandSpec {
    pub cx: f64,
    pub cy: f64,
    pub rx: f64,
    pub ry: f64,
    pub cos_a: f64,
    pub sin_a: f64,
    pub peak_h: f64,
    pub is_volcanic: bool,
    pub salt: f64,
}

/// Parametric specification of one organic, multi-harmonic coral atoll ring in isotropic canvas space.
#[derive(Clone, Debug)]
pub struct AtollRingSpec {
    pub cx: f64,
    pub cy: f64,
    pub rx: f64,
    pub ry: f64,
    pub cos_r: f64,
    pub sin_r: f64,
    pub h2_amp: f64,
    pub h2_phase: f64,
    pub h3_amp: f64,
    pub h3_phase: f64,
    pub h4_amp: f64,
    pub h4_phase: f64,
    pub windward_angle: f64,
    pub rim_half_width: f64,
    pub motu_peak_h: f64,
    pub hoa_freq: f64,
    pub hoa_phase: f64,
    pub motu_coverage: f64,
    pub lagoon_floor_h: f64,
    pub passes: Vec<PassSpec>,
    pub inner_islands: Vec<InnerIslandSpec>,
    pub salt: f64,
}

/// Complete multi-ring blueprint for one `atoll` world.
#[derive(Clone, Debug)]
pub struct AtollLayout {
    pub archetype: AtollArchetype,
    pub span_x: f64,
    pub span_y: f64,
    pub min_span: f64,
    pub rings: Vec<AtollRingSpec>,
}

/// Wraps an angular difference into `[-PI, PI]`.
#[inline]
pub fn wrap_angle(a: f64) -> f64 {
    let mut d = a;
    while d > PI {
        d -= TAU;
    }
    while d < -PI {
        d += TAU;
    }
    d
}

/// Evaluates the organic multi-harmonic radius multiplier `r_contour(theta)` around a ring.
#[inline]
pub fn ring_contour_scale(ring: &AtollRingSpec, theta: f64) -> f64 {
    1.0 + ring.h2_amp * (2.0 * theta + ring.h2_phase).cos()
        + ring.h3_amp * (3.0 * theta + ring.h3_phase).cos()
        + ring.h4_amp * (4.0 * theta + ring.h4_phase).cos()
}

/// Fits semi-axes `(rx, ry)` rotated by `rot` cleanly inside the sheet margins with room for the rim.
pub(super) fn fit_ring_radii(
    rx: f64,
    ry: f64,
    rot: f64,
    pad_mult: f64,
    sx: f64,
    sy: f64,
    margin_frac: f64,
) -> (f64, f64, f64, f64) {
    let (cr, sr) = (rot.cos(), rot.sin());
    let ext_x = crate::math::len2(rx * cr, ry * sr) * pad_mult;
    let ext_y = crate::math::len2(rx * sr, ry * cr) * pad_mult;
    let max_x = sx * (0.5 - margin_frac);
    let max_y = sy * (0.5 - margin_frac);
    let scale = f64::min(1.0, f64::min(max_x / ext_x.max(1e-6), max_y / ext_y.max(1e-6)));
    (rx * scale, ry * scale, ext_x * scale, ext_y * scale)
}

/// Generates `count` well-separated angular reef passes around `[0, TAU)` with optional jaw opening.
/// When a wide horseshoe jaw is present, secondary passes are placed across the remaining reef arc
/// so none are discarded and the rim always fragments cleanly into curved motus.
pub(super) fn build_passes(
    rng: &mut Prng,
    count: usize,
    wide_jaw: Option<(f64, f64)>,
    avoid_angle: Option<f64>,
) -> Vec<PassSpec> {
    let mut passes = Vec::with_capacity(count + 1);
    let (arc_start, arc_span) = if let Some((jaw_ang, jaw_hw)) = wide_jaw {
        passes.push(PassSpec { angle: jaw_ang, half_width_rad: jaw_hw, depth_h: rng.range(15.8, 17.4) });
        let pad = jaw_hw + 0.36;
        (jaw_ang + pad, (TAU - 2.0 * pad).max(1.2))
    } else {
        (rng.range(0.0, TAU), TAU)
    };
    let n = count.max(1);
    let step = arc_span / n as f64;
    for i in 0..n {
        let jitter = if wide_jaw.is_some() { rng.range(0.28, 0.72) } else { rng.range(0.24, 0.76) };
        let mut ang = (arc_start + (i as f64 + jitter) * step) % TAU;
        if let Some(av) = avoid_angle {
            if wrap_angle(ang - av).abs() < 0.44 {
                ang = (ang + 0.48) % TAU;
            }
        }
        passes.push(PassSpec {
            angle: ang,
            half_width_rad: rng.range(0.17, 0.32),
            depth_h: rng.range(16.4, 17.8),
        });
    }
    passes
}

/// Constructs an organic coral ring spec with multi-harmonic non-circular perturbations.
pub(super) fn make_organic_ring(
    rng: &mut Prng,
    cx: f64,
    cy: f64,
    rx: f64,
    ry: f64,
    rot: f64,
    rim_half_width: f64,
    passes: Vec<PassSpec>,
    motu_coverage: f64,
) -> AtollRingSpec {
    AtollRingSpec {
        cx,
        cy,
        rx,
        ry,
        cos_r: rot.cos(),
        sin_r: rot.sin(),
        h2_amp: rng.range(0.04, 0.10),
        h2_phase: rng.range(0.0, TAU),
        h3_amp: rng.range(0.04, 0.11),
        h3_phase: rng.range(0.0, TAU),
        h4_amp: rng.range(0.015, 0.055),
        h4_phase: rng.range(0.0, TAU),
        windward_angle: rng.range(0.0, TAU),
        rim_half_width,
        motu_peak_h: rng.range(28.0, 35.5),
        hoa_freq: rng.int(5.0, 9.0),
        hoa_phase: rng.range(0.0, TAU),
        motu_coverage,
        lagoon_floor_h: rng.range(18.0, 18.85),
        passes,
        inner_islands: Vec::new(),
        salt: rng.range(1.0, 50.0),
    }
}

/// Adds 1–2 tiny low sandy cays strictly inside the central lagoon of a large atoll.
pub(super) fn push_inner_sand_cays(rng: &mut Prng, ring: &mut AtollRingSpec, count: usize) {
    let min_r = ring.rx.min(ring.ry);
    if min_r < 0.18 {
        return;
    }
    for i in 0..count {
        let ang = rng.range(0.0, TAU) + i as f64 * 2.3;
        let off = rng.range(0.04, 0.30) * min_r;
        let a = rng.range(0.0, PI);
        let r_base = rng.range(0.08, 0.14) * min_r;
        ring.inner_islands.push(InnerIslandSpec {
            cx: ring.cx + ang.cos() * off,
            cy: ring.cy + ang.sin() * off,
            rx: r_base * rng.range(1.0, 1.45),
            ry: r_base * rng.range(0.65, 1.0),
            cos_a: a.cos(),
            sin_a: a.sin(),
            peak_h: rng.range(24.2, 29.0),
            is_volcanic: false,
            salt: rng.range(1.0, 40.0),
        });
    }
}
