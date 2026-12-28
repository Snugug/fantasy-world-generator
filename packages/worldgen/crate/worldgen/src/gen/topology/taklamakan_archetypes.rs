//! Five geologically distinct intermontane / endorheic basin archetype builders for `taklamakan`.
//!
//! Every archetype builds generous, asymmetric interior basins framed by broad, curved, two-sided
//! orogenic mountain belts with natural mountain passes, oblique branching spurs, and wide outer
//! steppes/dissected plateaus — never rectangular picture-frame walls or thin uniform ribbons.

use super::taklamakan_layout::{
    make_dep, make_passes, sample_cubic_arc, sample_quad_arc, sprout_spur, BasinDepression, BasinFrame, OrogenicArc,
};
use crate::core::Prng;

pub(super) type ArchetypeParts = (Vec<BasinDepression>, BasinDepression, Vec<OrogenicArc>);

/// 1. `AsymmetricCradle` (Tarim / Fergana): generous asymmetric basin cradled by 2 sweeping
/// cordilleran belts converging at a western/eastern mountain knot, opening to a desert saddle.
pub(super) fn build_asymmetric_cradle(rng: &mut Prng, f: &BasinFrame) -> ArchetypeParts {
    let ms = f.min_span;
    let sgn = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let knot_s = -sgn * rng.range(0.68, 0.82);
    let open_s = sgn * rng.range(0.76, 0.96);

    let d1 = make_dep(f, -sgn * 0.14, rng.range(-0.08, 0.08), 0.66 * f.scale_s, 0.34 * ms, rng.range(-0.2, 0.2), rng.range(28.5, 33.5), 0.50);
    let d2 = make_dep(f, sgn * 0.24, rng.range(-0.10, 0.10), 0.58 * f.scale_s, 0.29 * ms, rng.range(-0.25, 0.25), rng.range(26.5, 31.5), 0.54);
    let playa = make_dep(f, sgn * rng.range(0.06, 0.34), rng.range(-0.14, 0.14), 0.15 * ms, 0.11 * ms, rng.range(-0.4, 0.4), rng.range(24.0, 27.0), 0.45);

    let n_arc = OrogenicArc {
        pts: sample_cubic_arc(
            f.pt(knot_s - sgn * 0.18, rng.range(0.06, 0.22)),
            f.pt(knot_s * 0.34, rng.range(0.58, 0.72)),
            f.pt(open_s * 0.34, rng.range(0.52, 0.68)),
            f.pt(open_s + sgn * 0.22, rng.range(0.30, 0.52)),
        ),
        half_w_pos: rng.range(0.155, 0.205) * ms,
        half_w_neg: rng.range(0.125, 0.165) * ms,
        crest_boost: rng.range(38.0, 46.0),
        taper_start: false,
        taper_end: rng.next_unit() < 0.45,
        passes: make_passes(rng, 2),
        salt: 1.7,
    };
    let s_arc = OrogenicArc {
        pts: sample_cubic_arc(
            f.pt(knot_s - sgn * 0.16, rng.range(-0.26, -0.06)),
            f.pt(knot_s * 0.30, rng.range(-0.72, -0.56)),
            f.pt(open_s * 0.38, rng.range(-0.66, -0.48)),
            f.pt(open_s + sgn * 0.18, rng.range(-0.48, -0.24)),
        ),
        half_w_pos: rng.range(0.125, 0.165) * ms,
        half_w_neg: rng.range(0.160, 0.210) * ms,
        crest_boost: rng.range(37.0, 45.0),
        taper_start: false,
        taper_end: rng.next_unit() < 0.55,
        passes: make_passes(rng, 2),
        salt: 4.3,
    };
    let knot = OrogenicArc {
        pts: sample_quad_arc(
            f.pt(knot_s * 0.90, rng.range(-0.36, -0.18)),
            f.pt(knot_s * 1.04, rng.range(-0.08, 0.08)),
            f.pt(knot_s * 0.88, rng.range(0.18, 0.36)),
        ),
        half_w_pos: rng.range(0.145, 0.185) * ms,
        half_w_neg: rng.range(0.145, 0.185) * ms,
        crest_boost: rng.range(34.0, 42.0),
        taper_start: true,
        taper_end: true,
        passes: make_passes(rng, 1),
        salt: 7.9,
    };
    let sp1 = sprout_spur(rng, &n_arc, [0.28, 0.68], -1.0, [0.20 * ms, 0.30 * ms], [24.0, 33.0], 11.2);
    let sp2 = sprout_spur(rng, &s_arc, [0.26, 0.72], 1.0, [0.20 * ms, 0.30 * ms], [23.0, 32.0], 14.8);
    let sp3 = sprout_spur(rng, &n_arc, [0.35, 0.75], 1.0, [0.18 * ms, 0.28 * ms], [20.0, 29.0], 19.3);
    (vec![d1, d2], playa, vec![n_arc, s_arc, knot, sp1, sp2, sp3])
}

/// 2. `DiagonalCordilleraTrough` (Altiplano / Rift Valley): two bold oblique diagonal cordilleras
/// sweeping across the map with broad stepped basin floors and dissected outer plateaus.
pub(super) fn build_diagonal_trough(rng: &mut Prng, f: &BasinFrame) -> ArchetypeParts {
    let ms = f.min_span;
    let d1 = make_dep(f, -0.26, rng.range(-0.07, 0.07), 0.33 * ms, 0.25 * ms, 0.0, rng.range(27.5, 32.5), 0.48);
    let d2 = make_dep(f, 0.04, rng.range(-0.08, 0.08), 0.35 * ms, 0.27 * ms, 0.0, rng.range(26.0, 31.0), 0.50);
    let d3 = make_dep(f, 0.32, rng.range(-0.07, 0.07), 0.31 * ms, 0.24 * ms, 0.0, rng.range(28.5, 34.0), 0.50);
    let playa = make_dep(f, rng.range(-0.18, 0.22), rng.range(-0.06, 0.06), 0.14 * ms, 0.10 * ms, rng.range(-0.2, 0.2), rng.range(24.0, 27.0), 0.42);

    let (sep_p, sep_n) = (rng.range(0.46, 0.60), rng.range(0.46, 0.60));
    let a1 = OrogenicArc {
        pts: sample_cubic_arc(
            f.pt(-1.14, sep_p * rng.range(0.62, 0.94)),
            f.pt(-0.34, sep_p * rng.range(0.92, 1.16)),
            f.pt(0.36, sep_p * rng.range(0.76, 1.06)),
            f.pt(1.14, sep_p * rng.range(0.56, 0.92)),
        ),
        half_w_pos: rng.range(0.155, 0.205) * ms,
        half_w_neg: rng.range(0.125, 0.165) * ms,
        crest_boost: rng.range(38.0, 46.0),
        taper_start: false,
        taper_end: false,
        passes: make_passes(rng, 2),
        salt: 2.3,
    };
    let a2 = OrogenicArc {
        pts: sample_cubic_arc(
            f.pt(-1.14, -sep_n * rng.range(0.58, 0.92)),
            f.pt(-0.30, -sep_n * rng.range(0.84, 1.12)),
            f.pt(0.34, -sep_n * rng.range(0.88, 1.16)),
            f.pt(1.14, -sep_n * rng.range(0.60, 0.94)),
        ),
        half_w_pos: rng.range(0.125, 0.165) * ms,
        half_w_neg: rng.range(0.155, 0.205) * ms,
        crest_boost: rng.range(37.0, 45.0),
        taper_start: false,
        taper_end: false,
        passes: make_passes(rng, 2),
        salt: 5.9,
    };
    let sp1 = sprout_spur(rng, &a1, [0.30, 0.68], -1.0, [0.22 * ms, 0.32 * ms], [25.0, 34.0], 9.4);
    let sp2 = sprout_spur(rng, &a2, [0.24, 0.72], 1.0, [0.20 * ms, 0.30 * ms], [23.0, 32.0], 13.1);
    let sp3 = sprout_spur(rng, &a1, [0.25, 0.70], 1.0, [0.20 * ms, 0.28 * ms], [21.0, 30.0], 17.5);
    (vec![d1, d2, d3], playa, vec![a1, a2, sp1, sp2, sp3])
}

/// 3. `TwinBasinDivide` (Tarim + Junggar): an oblique central cordillera splitting a deep primary
/// endorheic basin from a higher secondary intermontane basin.
pub(super) fn build_twin_basin_divide(rng: &mut Prng, f: &BasinFrame) -> ArchetypeParts {
    let ms = f.min_span;
    let flip = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };

    let primary = make_dep(f, -0.06, -flip * 0.36, 0.72 * f.scale_s, 0.34 * ms, rng.range(-0.18, 0.18), rng.range(26.0, 30.5), 0.48);
    let secondary = make_dep(f, 0.12, flip * 0.40, 0.56 * f.scale_s, 0.28 * ms, rng.range(-0.22, 0.22), rng.range(31.0, 36.5), 0.50);
    let playa = make_dep(f, rng.range(-0.24, 0.22), -flip * rng.range(0.30, 0.44), 0.16 * ms, 0.12 * ms, rng.range(-0.3, 0.3), rng.range(24.0, 27.0), 0.45);

    let divide = OrogenicArc {
        pts: sample_cubic_arc(
            f.pt(-1.08, flip * rng.range(-0.16, 0.04)),
            f.pt(-0.32, flip * rng.range(0.02, 0.16)),
            f.pt(0.34, flip * rng.range(-0.12, 0.08)),
            f.pt(0.98, flip * rng.range(-0.08, 0.16)),
        ),
        half_w_pos: rng.range(0.105, 0.135) * ms,
        half_w_neg: rng.range(0.105, 0.135) * ms,
        crest_boost: rng.range(38.0, 46.0),
        taper_start: false,
        taper_end: rng.next_unit() < 0.5,
        passes: make_passes(rng, 2),
        salt: 3.1,
    };
    let flank_a = OrogenicArc {
        pts: sample_quad_arc(
            f.pt(-0.90, -flip * rng.range(0.52, 0.66)),
            f.pt(rng.range(-0.15, 0.18), -flip * rng.range(0.66, 0.78)),
            f.pt(0.86, -flip * rng.range(0.50, 0.66)),
        ),
        half_w_pos: rng.range(0.110, 0.145) * ms,
        half_w_neg: rng.range(0.110, 0.145) * ms,
        crest_boost: rng.range(33.0, 41.0),
        taper_start: true,
        taper_end: rng.next_unit() < 0.6,
        passes: make_passes(rng, 2),
        salt: 6.7,
    };
    let flank_b = OrogenicArc {
        pts: sample_quad_arc(
            f.pt(-0.54, flip * rng.range(0.62, 0.74)),
            f.pt(0.14, flip * rng.range(0.66, 0.76)),
            f.pt(0.84, flip * rng.range(0.54, 0.68)),
        ),
        half_w_pos: rng.range(0.100, 0.135) * ms,
        half_w_neg: rng.range(0.100, 0.135) * ms,
        crest_boost: rng.range(29.0, 37.0),
        taper_start: true,
        taper_end: true,
        passes: make_passes(rng, 1),
        salt: 10.5,
    };
    let sp1 = sprout_spur(rng, &divide, [0.28, 0.68], -flip, [0.16 * ms, 0.24 * ms], [23.0, 31.0], 15.3);
    let sp2 = sprout_spur(rng, &divide, [0.30, 0.72], flip, [0.16 * ms, 0.24 * ms], [21.0, 29.0], 18.9);
    (vec![primary, secondary], playa, vec![divide, flank_a, flank_b, sp1, sp2])
}

/// 4. `BasinAndRange` (Great Basin / Iranian Plateau): broad depression laced by staggered,
/// varied-angle curved horst ranges and one dominant flanking cordillera.
pub(super) fn build_basin_and_range(rng: &mut Prng, f: &BasinFrame) -> ArchetypeParts {
    let ms = f.min_span;
    let d_main = make_dep(f, rng.range(-0.10, 0.10), rng.range(-0.08, 0.08), 0.72 * f.scale_s, 0.42 * ms, 0.0, rng.range(30.0, 35.0), 0.56);
    let d_sub = make_dep(f, rng.range(-0.34, 0.34), rng.range(-0.22, 0.22), 0.28 * ms, 0.24 * ms, rng.range(-0.5, 0.5), rng.range(27.0, 31.5), 0.48);
    let playa = make_dep(f, rng.range(-0.28, 0.28), rng.range(-0.20, 0.20), 0.14 * ms, 0.105 * ms, rng.range(-0.4, 0.4), rng.range(24.0, 27.0), 0.44);

    let dom_side = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let dom = OrogenicArc {
        pts: sample_cubic_arc(
            f.pt(-1.02, dom_side * rng.range(0.44, 0.60)),
            f.pt(-0.28, dom_side * rng.range(0.56, 0.70)),
            f.pt(0.34, dom_side * rng.range(0.48, 0.66)),
            f.pt(1.02, dom_side * rng.range(0.36, 0.58)),
        ),
        half_w_pos: rng.range(0.155, 0.200) * ms,
        half_w_neg: rng.range(0.135, 0.175) * ms,
        crest_boost: rng.range(38.0, 45.0),
        taper_start: false,
        taper_end: rng.next_unit() < 0.5,
        passes: make_passes(rng, 2),
        salt: 2.9,
    };
    let dom_spur = sprout_spur(rng, &dom, [0.30, 0.70], -dom_side, [0.22 * ms, 0.32 * ms], [24.0, 32.0], 19.7);
    let mut arcs = vec![dom, dom_spur];

    // 3–4 irregular staggered horst ranges with distinct lengths, strike tilts, and curves
    let horst_count = rng.int(3.0, 4.0) as usize;
    for k in 0..horst_count {
        let u = (k as f64 + 0.5) / horst_count as f64;
        let ls_c = -0.66 + u * 1.32 + rng.range(-0.12, 0.12);
        let lt_c = -dom_side * rng.range(-0.14, 0.48);
        let half_len = rng.range(0.24, 0.42);
        let tilt = rng.range(-0.34, 0.34);
        let bend = rng.range(-0.22, 0.22);
        arcs.push(OrogenicArc {
            pts: sample_quad_arc(
                f.pt(ls_c - tilt * half_len * 1.4, lt_c - half_len),
                f.pt(ls_c + bend, lt_c + rng.range(-0.10, 0.10)),
                f.pt(ls_c + tilt * half_len * 1.4, lt_c + half_len),
            ),
            half_w_pos: rng.range(0.095, 0.145) * ms,
            half_w_neg: rng.range(0.085, 0.135) * ms,
            crest_boost: rng.range(25.0, 39.0),
            taper_start: true,
            taper_end: true,
            passes: make_passes(rng, 1),
            salt: 6.1 + k as f64 * 3.7,
        });
    }
    (vec![d_main, d_sub], playa, arcs)
}

/// 5. `HorseshoeAmphitheater` (Qaidam / Ordos-Rim): bold broad C/U-shaped overlapping cordilleras
/// wrapping 3 sides of a generous offset basin and opening freely in any 360° direction.
pub(super) fn build_horseshoe_amphitheater(rng: &mut Prng, f: &BasinFrame) -> ArchetypeParts {
    let ms = f.min_span;
    let d1 = make_dep(f, 0.10, rng.range(-0.08, 0.08), 0.39 * ms, 0.33 * ms, rng.range(-0.2, 0.2), rng.range(27.0, 32.0), 0.50);
    let d2 = make_dep(f, -0.20, rng.range(-0.10, 0.10), 0.32 * ms, 0.29 * ms, rng.range(-0.25, 0.25), rng.range(28.5, 33.5), 0.52);
    let playa = make_dep(f, rng.range(-0.10, 0.20), rng.range(-0.12, 0.12), 0.145 * ms, 0.11 * ms, rng.range(-0.3, 0.3), rng.range(24.0, 27.0), 0.44);

    let upper = OrogenicArc {
        pts: sample_cubic_arc(f.pt(-0.68, -0.24), f.pt(-0.78, 0.40), f.pt(-0.14, 0.66), f.pt(0.76, 0.44)),
        half_w_pos: rng.range(0.155, 0.205) * ms,
        half_w_neg: rng.range(0.130, 0.170) * ms,
        crest_boost: rng.range(38.0, 46.0),
        taper_start: true,
        taper_end: true,
        passes: make_passes(rng, 2),
        salt: 1.9,
    };
    let lower = OrogenicArc {
        pts: sample_cubic_arc(f.pt(-0.66, 0.20), f.pt(-0.76, -0.42), f.pt(-0.10, -0.66), f.pt(0.72, -0.42)),
        half_w_pos: rng.range(0.130, 0.170) * ms,
        half_w_neg: rng.range(0.155, 0.205) * ms,
        crest_boost: rng.range(37.0, 45.0),
        taper_start: true,
        taper_end: true,
        passes: make_passes(rng, 2),
        salt: 5.4,
    };
    let sp1 = sprout_spur(rng, &upper, [0.34, 0.66], 1.0, [0.22 * ms, 0.34 * ms], [25.0, 34.0], 9.2);
    let sp2 = sprout_spur(rng, &lower, [0.34, 0.66], -1.0, [0.22 * ms, 0.34 * ms], [24.0, 33.0], 12.7);
    let inner = sprout_spur(rng, &upper, [0.48, 0.74], -1.0, [0.16 * ms, 0.24 * ms], [21.0, 29.0], 16.4);
    (vec![d1, d2], playa, vec![upper, lower, sp1, sp2, inner])
}
