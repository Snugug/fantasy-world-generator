//! Parametric intermontane basin blueprint for `taklamakan` (#28).
//!
//! Defines the 5 structurally distinct geological basin archetypes, curved two-sided orogenic
//! mountain arcs (with passes, asymmetric inner/outer slopes, and branching lateral spurs), and
//! warped basin depressions evaluated in isotropic metric space `[0, span_x] × [0, span_y]`.

use super::get_blob_power::clamp;
use super::taklamakan_archetypes::{
    build_asymmetric_cradle, build_basin_and_range, build_diagonal_trough, build_horseshoe_amphitheater,
    build_twin_basin_divide,
};
use crate::core::Prng;
use std::f64::consts::{FRAC_PI_2, PI};

/// Five genuinely distinct intermontane / endorheic basin morphologies.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaklamakanArchetype {
    /// Tarim / Fergana style: asymmetric basin cradled by 2–3 sweeping curving orogenic arcs,
    /// a convergent mountain knot on one end, and an open desert saddle / corridor opposite.
    AsymmetricCradle,
    /// Altiplano / Rift Valley style: two sweeping oblique diagonal cordilleras enclosing an
    /// elongated stepped intermontane trough, with wide upland plateaus toward opposite corners.
    DiagonalCordilleraTrough,
    /// Tarim + Junggar style: an oblique central dividing mountain chain separating a deep primary
    /// endorheic basin from a higher secondary sub-basin, with asymmetric flanking arcs.
    TwinBasinDivide,
    /// Great Basin / Iranian Plateau style: broad continental depression laced by 4–5 sinuous
    /// en-échelon interior horst ranges and one dominant flanking cordillera.
    BasinAndRange,
    /// Qaidam / Sichuan-rim style: bold C/U-shaped overlapping mountain arc opening in a random
    /// 360° direction onto broad rolling tablelands and outer steppes.
    HorseshoeAmphitheater,
}

/// An anisotropic interior depression lobe carving the basin floor below the surrounding plateau.
#[derive(Clone, Copy, Debug)]
pub struct BasinDepression {
    pub cx: f64,
    pub cy: f64,
    pub rx: f64,
    pub ry: f64,
    pub cos_a: f64,
    pub sin_a: f64,
    /// Target floor height in FMG 0..100 units (typically 25..40; lowest playa sink ~24..28).
    pub floor_h: f64,
    /// Softness of basin rim slope (`0.35..0.65`, larger = gentler alluvial piedmont).
    pub rim_softness: f64,
}

/// A mountain pass / wind gap notched smoothly into an orogenic arc.
#[derive(Clone, Copy, Debug)]
pub struct MountainPass {
    /// Normalized arc position `t ∈ [0.15, 0.85]`.
    pub t: f64,
    /// Gaussian half-width in `t` units (`0.05..0.11`).
    pub width_t: f64,
    /// Fractional dip of crest boost (`0.38..0.68`).
    pub depth: f64,
}

/// A curved two-sided mountain chain (primary cordillera, interior divide, horst, or lateral spur).
#[derive(Clone, Debug)]
pub struct OrogenicArc {
    /// Sampled centerline points in isotropic metric `[0, span_x] × [0, span_y]`.
    pub pts: Vec<[f64; 2]>,
    /// Metric half-width on the `+` normal side.
    pub half_w_pos: f64,
    /// Metric half-width on the `-` normal side (differs from `half_w_pos` for asymmetric scarps).
    pub half_w_neg: f64,
    /// Peak height boost above local plateau in FMG 0..100 units (typically `22..44`).
    pub crest_boost: f64,
    /// Whether start (`t = 0`) tapers smoothly into interior foothills (`true`) or exits the frame.
    pub taper_start: bool,
    /// Whether end (`t = 1`) tapers smoothly into interior foothills (`true`) or exits the frame.
    pub taper_end: bool,
    /// Mountain passes / wind gaps along the spine.
    pub passes: Vec<MountainPass>,
    /// Unique noise salt so each range has independent ridge/peak modulation.
    pub salt: f64,
}

/// Local rotated basin coordinate frame in isotropic metric space `[0, span_x] × [0, span_y]`.
#[derive(Clone, Copy, Debug)]
pub struct BasinFrame {
    pub span_x: f64,
    pub span_y: f64,
    pub min_span: f64,
    /// Center of the primary basin system in metric space.
    pub cx: f64,
    pub cy: f64,
    pub cos_a: f64,
    pub sin_a: f64,
    pub angle: f64,
    /// Scale along major (`s`) and minor (`t`) axes of the basin frame.
    pub scale_s: f64,
    pub scale_t: f64,
}

impl BasinFrame {
    /// Maps local basin coordinates `(ls, lt)` (roughly `[-1, 1]`) to metric `[x, y]`.
    #[inline]
    pub fn pt(&self, ls: f64, lt: f64) -> [f64; 2] {
        let sx = ls * self.scale_s;
        let sy = lt * self.scale_t;
        [
            self.cx + sx * self.cos_a - sy * self.sin_a,
            self.cy + sx * self.sin_a + sy * self.cos_a,
        ]
    }

    /// Clamps a basin depression center safely inside the map interior so the basin never clips
    /// the rectangular border.
    #[inline]
    pub fn interior_pt(&self, ls: f64, lt: f64, margin_frac: f64) -> [f64; 2] {
        let [x, y] = self.pt(ls, lt);
        let mx = margin_frac * self.span_x;
        let my = margin_frac * self.span_y;
        [clamp(x, mx, self.span_x - mx), clamp(y, my, self.span_y - my)]
    }
}

/// Complete parametric plan for one `taklamakan` seed.
#[derive(Clone, Debug)]
pub struct TaklamakanLayout {
    pub span_x: f64,
    pub span_y: f64,
    pub min_span: f64,
    /// Base rolling plateau height in FMG 0..100 units (`~52.5..57.5`, i.e., `~570..775 m`).
    pub plateau_h: f64,
    /// Gentle regional tilt `[dx, dy]` across the outer plateau so edges are asymmetric.
    pub tilt_vec: [f64; 2],
    pub depressions: Vec<BasinDepression>,
    /// Lowest interior playa sink center & radius (guarantees clear endorheic drainage focus).
    pub playa_sink: BasinDepression,
    pub arcs: Vec<OrogenicArc>,
    pub warp_off_a: [f64; 2],
    pub warp_off_b: [f64; 2],
}

fn pick_archetype(roll: f64) -> TaklamakanArchetype {
    if roll < 0.25 {
        TaklamakanArchetype::AsymmetricCradle
    } else if roll < 0.45 {
        TaklamakanArchetype::DiagonalCordilleraTrough
    } else if roll < 0.65 {
        TaklamakanArchetype::TwinBasinDivide
    } else if roll < 0.83 {
        TaklamakanArchetype::BasinAndRange
    } else {
        TaklamakanArchetype::HorseshoeAmphitheater
    }
}

/// Builds an orientation-aware, aspect-adapted rotated basin frame.
fn build_basin_frame(rng: &mut Prng, archetype: TaklamakanArchetype, span_x: f64, span_y: f64) -> BasinFrame {
    let min_span = span_x.min(span_y);
    let long_span = span_x.max(span_y);
    let aspect = long_span / min_span.max(1e-6);

    let base_angle = if aspect < 1.12 {
        rng.range(0.0, PI)
    } else if span_x >= span_y {
        0.0
    } else {
        FRAC_PI_2
    };

    let angle = match archetype {
        TaklamakanArchetype::AsymmetricCradle => base_angle + rng.range(-0.42, 0.42),
        TaklamakanArchetype::DiagonalCordilleraTrough => {
            let sign = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
            base_angle + sign * rng.range(0.32, 0.68)
        }
        TaklamakanArchetype::TwinBasinDivide => base_angle + rng.range(-0.52, 0.52),
        TaklamakanArchetype::BasinAndRange => base_angle + rng.range(-0.85, 0.85),
        TaklamakanArchetype::HorseshoeAmphitheater => rng.range(0.0, PI * 2.0),
    };

    let off_x = rng.range(-0.06, 0.06) * span_x;
    let off_y = rng.range(-0.06, 0.06) * span_y;
    let cx = 0.5 * span_x + off_x;
    let cy = 0.5 * span_y + off_y;

    // Effective half-extents along rotated major/minor axes so framing ranges span generously
    // across the map interior while leaving organic outer steppes/plateaus around the frame.
    let (ca, sa) = (angle.cos(), angle.sin());
    let proj_s = (ca.abs() * span_x + sa.abs() * span_y).min(long_span);
    let proj_t = (sa.abs() * span_x + ca.abs() * span_y).min(long_span);
    let scale_s = 0.50 * proj_s.min(1.52 * min_span);
    let scale_t = 0.48 * proj_t.min(1.24 * min_span);

    BasinFrame {
        span_x,
        span_y,
        min_span,
        cx,
        cy,
        cos_a: ca,
        sin_a: sa,
        angle,
        scale_s,
        scale_t,
    }
}

/// Generates a complete, aspect-ratio-aware `TaklamakanLayout` from `rng`.
pub fn build_taklamakan_layout(rng: &mut Prng, span_x: f64, span_y: f64) -> TaklamakanLayout {
    let archetype = pick_archetype(rng.next_unit());
    let frame = build_basin_frame(rng, archetype, span_x, span_y);
    let plateau_h = rng.range(53.5, 58.0);
    let tilt_ang = rng.range(0.0, PI * 2.0);
    let tilt_mag = rng.range(3.5, 6.5);
    let tilt_vec = [tilt_ang.cos() * tilt_mag, tilt_ang.sin() * tilt_mag];

    let (depressions, playa_sink, arcs) = match archetype {
        TaklamakanArchetype::AsymmetricCradle => build_asymmetric_cradle(rng, &frame),
        TaklamakanArchetype::DiagonalCordilleraTrough => build_diagonal_trough(rng, &frame),
        TaklamakanArchetype::TwinBasinDivide => build_twin_basin_divide(rng, &frame),
        TaklamakanArchetype::BasinAndRange => build_basin_and_range(rng, &frame),
        TaklamakanArchetype::HorseshoeAmphitheater => build_horseshoe_amphitheater(rng, &frame),
    };

    TaklamakanLayout {
        span_x,
        span_y,
        min_span: frame.min_span,
        plateau_h,
        tilt_vec,
        depressions,
        playa_sink,
        arcs,
        warp_off_a: [rng.range(-9.0, 9.0), rng.range(-9.0, 9.0)],
        warp_off_b: [rng.range(-9.0, 9.0), rng.range(-9.0, 9.0)],
    }
}

const ARC_SAMPLES: usize = 20;

/// Samples a quadratic Bézier curve `p0 -> ctrl -> p1` into `ARC_SAMPLES` points.
pub(super) fn sample_quad_arc(p0: [f64; 2], ctrl: [f64; 2], p1: [f64; 2]) -> Vec<[f64; 2]> {
    (0..ARC_SAMPLES)
        .map(|i| {
            let t = i as f64 / (ARC_SAMPLES - 1) as f64;
            let u = 1.0 - t;
            [
                u * u * p0[0] + 2.0 * u * t * ctrl[0] + t * t * p1[0],
                u * u * p0[1] + 2.0 * u * t * ctrl[1] + t * t * p1[1],
            ]
        })
        .collect()
}

/// Samples a cubic Bézier curve `p0 -> c1 -> c2 -> p1` into `ARC_SAMPLES` points.
pub(super) fn sample_cubic_arc(p0: [f64; 2], c1: [f64; 2], c2: [f64; 2], p1: [f64; 2]) -> Vec<[f64; 2]> {
    (0..ARC_SAMPLES)
        .map(|i| {
            let t = i as f64 / (ARC_SAMPLES - 1) as f64;
            let u = 1.0 - t;
            let (u2, t2) = (u * u, t * t);
            [
                u2 * u * p0[0] + 3.0 * u2 * t * c1[0] + 3.0 * u * t2 * c2[0] + t2 * t * p1[0],
                u2 * u * p0[1] + 3.0 * u2 * t * c1[1] + 3.0 * u * t2 * c2[1] + t2 * t * p1[1],
            ]
        })
        .collect()
}

/// Generates `count` spaced natural mountain passes along an orogenic arc.
pub(super) fn make_passes(rng: &mut Prng, count: usize) -> Vec<MountainPass> {
    (0..count)
        .map(|k| {
            let lo = 0.18 + (k as f64) * (0.64 / count.max(1) as f64);
            let hi = (lo + 0.50 / count.max(1) as f64).min(0.84);
            MountainPass {
                t: rng.range(lo, hi),
                width_t: rng.range(0.055, 0.105),
                depth: rng.range(0.36, 0.62),
            }
        })
        .collect()
}

/// Creates a lateral spur range branching obliquely off `parent`.
pub(super) fn sprout_spur(
    rng: &mut Prng,
    parent: &OrogenicArc,
    t_range: [f64; 2],
    side: f64,
    len_range: [f64; 2],
    boost_range: [f64; 2],
    salt: f64,
) -> OrogenicArc {
    let t = rng.range(t_range[0], t_range[1]);
    let length = rng.range(len_range[0], len_range[1]);
    let boost = rng.range(boost_range[0], boost_range[1]);
    let idx = clamp((t * (parent.pts.len() - 1) as f64).round(), 1.0, (parent.pts.len() - 2) as f64) as usize;
    let (p0, prev, next) = (parent.pts[idx], parent.pts[idx - 1], parent.pts[idx + 1]);
    let (tx, ty) = (next[0] - prev[0], next[1] - prev[1]);
    let tl = crate::math::len2(tx, ty).max(1e-6);
    let (ux, uy) = (tx / tl, ty / tl);
    let (nx, ny) = (-uy * side, ux * side);
    let sweep = rng.range(-0.45, 0.45);
    let (dx, dy) = (nx * 0.85 + ux * sweep, ny * 0.85 + uy * sweep);
    let dl = crate::math::len2(dx, dy).max(1e-6);
    let p1 = [p0[0] + (dx / dl) * length, p0[1] + (dy / dl) * length];
    let bend = rng.range(-0.22, 0.22) * length;
    let ctrl = [0.5 * (p0[0] + p1[0]) - (dy / dl) * bend, 0.5 * (p0[1] + p1[1]) + (dx / dl) * bend];
    let hw = length * rng.range(0.24, 0.34);
    OrogenicArc {
        pts: sample_quad_arc(p0, ctrl, p1),
        half_w_pos: hw,
        half_w_neg: hw * rng.range(0.82, 1.18),
        crest_boost: boost,
        taper_start: false,
        taper_end: true,
        passes: Vec::new(),
        salt,
    }
}

/// Builds a depression lobe clamped cleanly inside the interior.
pub(super) fn make_dep(
    frame: &BasinFrame,
    ls: f64,
    lt: f64,
    rx: f64,
    ry: f64,
    ang_off: f64,
    floor_h: f64,
    rim_softness: f64,
) -> BasinDepression {
    let [cx, cy] = frame.interior_pt(ls, lt, 0.22);
    let a = frame.angle + ang_off;
    BasinDepression { cx, cy, rx, ry, cos_a: a.cos(), sin_a: a.sin(), floor_h, rim_softness }
}
