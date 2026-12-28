//! Plate layouts for the `shattered` tectonic regime (#59).
//!
//! Replaces the rigid grid of uniform diverging micro-plates with four structurally
//! distinct continental-shattering topologies in aspect-aware canonical `(along, across)`
//! space (plus random `flip_x`/`flip_y` and free oblique rotations):
//! - `RiftedCore`: one dominant broken core + counter-block + cascading shards across a sound.
//! - `InnerSound`: off-center drowned oceanic sound ringed asymmetrically by varied fragments.
//! - `DiagonalShear`: oblique widening shear/rift sea trough flanked by staggered shards.
//! - `PolyShatter`: grid-free Poisson-relaxed continental mosaic with strong size disparity.

use super::add_plate::{pair_key, PlateSpec, RegimePlatesAddPlate};
use super::build_regime_plates::BuildRegimePlatesArgs;
use super::build_warp_grid::{clamp, ContinentTier, PlateSeed};
use super::regime_plate_layouts::hypot_or;
use crate::core::TectonicCrustKind::{Continental, Oceanic};
use std::f64::consts::{PI, TAU};

#[derive(Clone, Copy, PartialEq, Eq)]
enum ShatterRegime {
    RiftedCore,
    InnerSound,
    DiagonalShear,
    PolyShatter,
}

#[derive(Clone, Copy)]
struct FragPlacement {
    along: f64,
    across: f64,
    weight: f64,
    spread: f64,
    tier: ContinentTier,
    extra_lobe: bool,
}

/// Maps normalized `(along, across)` in `[0, 1]²` to native `(x, y)` in `[0, sx] × [0, sy]`.
#[inline]
fn to_sheet(along: f64, across: f64, sx: f64, sy: f64) -> (f64, f64) {
    if sy > sx {
        (across * sx, along * sy)
    } else {
        (along * sx, across * sy)
    }
}

fn pick_regime(roll: f64) -> ShatterRegime {
    if roll < 0.28 {
        ShatterRegime::RiftedCore
    } else if roll < 0.54 {
        ShatterRegime::InnerSound
    } else if roll < 0.78 {
        ShatterRegime::DiagonalShear
    } else {
        ShatterRegime::PolyShatter
    }
}

/// Regime 0: dominant primary continental core + secondary counter-block + cascading shards
/// separated by an interior oceanic sound pocket.
fn layout_rifted_core(args: &mut BuildRegimePlatesArgs<'_>) -> (Vec<FragPlacement>, Vec<(f64, f64, f64)>) {
    let rng = &mut *args.rng;
    let core_a = rng.range(0.26, 0.38);
    let core_c = rng.range(0.38, 0.64);
    let mut frags = vec![
        FragPlacement {
            along: core_a, across: core_c, weight: rng.range(1.16, 1.28), spread: 0.17,
            tier: ContinentTier::Primary, extra_lobe: true,
        },
        FragPlacement {
            along: rng.range(0.68, 0.80), across: clamp(1.0 - core_c + rng.range(-0.18, 0.18), 0.24, 0.76),
            weight: rng.range(0.96, 1.10), spread: 0.15, tier: ContinentTier::Secondary, extra_lobe: true,
        },
    ];
    let extra = rng.int(3.0, 5.0) as usize;
    let anchors = [
        (rng.range(0.56, 0.70), clamp(core_c + rng.range(0.18, 0.30), 0.20, 0.84)),
        (rng.range(0.46, 0.62), clamp(core_c - rng.range(0.20, 0.34), 0.18, 0.82)),
        (rng.range(0.76, 0.86), rng.range(0.22, 0.78)),
        (rng.range(0.20, 0.36), clamp(if core_c > 0.5 { rng.range(0.18, 0.30) } else { rng.range(0.70, 0.84) }, 0.18, 0.84)),
        (rng.range(0.42, 0.58), rng.range(0.22, 0.78)),
    ];
    for i in 0..extra {
        let (a, c) = anchors[i % anchors.len()];
        let tier = if i < 2 { ContinentTier::Secondary } else { ContinentTier::Micro };
        let w = if tier == ContinentTier::Secondary { rng.range(0.84, 0.98) } else { rng.range(0.66, 0.82) };
        frags.push(FragPlacement { along: a, across: c, weight: w, spread: 0.12, tier, extra_lobe: false });
    }
    let sound = (rng.range(0.46, 0.58), clamp(core_c + rng.range(-0.16, 0.16), 0.30, 0.70), rng.range(0.74, 0.86));
    (frags, vec![sound])
}

/// Regime 1: an off-center drowned interior sea ringed asymmetrically by 5–7 varied fragments.
fn layout_inner_sound(args: &mut BuildRegimePlatesArgs<'_>) -> (Vec<FragPlacement>, Vec<(f64, f64, f64)>) {
    let rng = &mut *args.rng;
    let sa = rng.range(0.43, 0.57);
    let sc = rng.range(0.40, 0.60);
    let count = rng.int(5.0, 7.0) as usize;
    let mut angles = Vec::with_capacity(count);
    let base_ang = rng.range(0.0, TAU);
    let mut acc = 0.0;
    let mut weights = Vec::with_capacity(count);
    for _ in 0..count {
        let step = rng.range(0.55, 1.45);
        weights.push(step);
        acc += step;
    }
    let mut cur = base_ang;
    for w in weights {
        angles.push(cur);
        cur += (w / acc) * TAU;
    }
    let mut frags = Vec::with_capacity(count);
    for (i, &ang) in angles.iter().enumerate() {
        let rad_a = rng.range(0.26, 0.36);
        let rad_c = rng.range(0.24, 0.34);
        let along = clamp(sa + ang.cos() * rad_a, 0.15, 0.85);
        let across = clamp(sc + ang.sin() * rad_c, 0.17, 0.83);
        let (tier, weight, spread, extra_lobe) = match i {
            0 => (ContinentTier::Primary, rng.range(1.10, 1.24), 0.16, true),
            1 => (ContinentTier::Primary, rng.range(1.00, 1.14), 0.15, true),
            2..=4 => (ContinentTier::Secondary, rng.range(0.84, 0.98), 0.13, false),
            _ => (ContinentTier::Micro, rng.range(0.66, 0.80), 0.11, false),
        };
        frags.push(FragPlacement { along, across, weight, spread, tier, extra_lobe });
    }
    let sound = (sa, sc, rng.range(0.80, 0.92));
    (frags, vec![sound])
}

/// Regime 2: oblique shear/rift trough widening asymmetrically across the sheet, flanked by
/// staggered elongated and irregular shards.
fn layout_diagonal_shear(args: &mut BuildRegimePlatesArgs<'_>) -> (Vec<FragPlacement>, Vec<(f64, f64, f64)>) {
    let rng = &mut *args.rng;
    let tilt = rng.range(0.22, 0.58) * if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let (ca, sa) = (tilt.cos(), tilt.sin());
    let (na, nc) = (-sa, ca);
    let side_a_n = rng.int(2.0, 3.0) as usize;
    let side_b_n = rng.int(3.0, 4.0) as usize;
    let mut frags = Vec::with_capacity(side_a_n + side_b_n);
    for i in 0..side_a_n {
        let t = ((i as f64 + 0.5) / side_a_n as f64 - 0.5) * 0.68 + rng.range(-0.07, 0.07);
        let off = rng.range(0.15, 0.26) + (t + 0.35) * 0.08;
        let along = clamp(0.50 + ca * t + na * off, 0.16, 0.84);
        let across = clamp(0.50 + sa * t + nc * off, 0.18, 0.82);
        let tier = if i == 0 { ContinentTier::Primary } else { ContinentTier::Secondary };
        let w = if tier == ContinentTier::Primary { rng.range(1.12, 1.24) } else { rng.range(0.84, 1.00) };
        frags.push(FragPlacement { along, across, weight: w, spread: 0.15, tier, extra_lobe: i == 0 });
    }
    for i in 0..side_b_n {
        let t = ((i as f64 + 0.38) / side_b_n as f64 - 0.5) * 0.72 + rng.range(-0.06, 0.06);
        let off = -(rng.range(0.14, 0.25) + (t + 0.35) * 0.10);
        let along = clamp(0.50 + ca * t + na * off, 0.15, 0.85);
        let across = clamp(0.50 + sa * t + nc * off, 0.17, 0.83);
        let tier = match i {
            0 => ContinentTier::Primary,
            1..=2 => ContinentTier::Secondary,
            _ => ContinentTier::Micro,
        };
        let w = match tier {
            ContinentTier::Primary => rng.range(1.04, 1.18),
            ContinentTier::Secondary => rng.range(0.82, 0.96),
            _ => rng.range(0.64, 0.80),
        };
        frags.push(FragPlacement { along, across, weight: w, spread: 0.13, tier, extra_lobe: i == 0 });
    }
    // Wide oceanic wedge entering from the open end of the scissor shear trough
    let wedge = (clamp(0.50 + ca * 0.20, 0.26, 0.74), clamp(0.50 + sa * 0.20, 0.28, 0.72), rng.range(0.74, 0.86));
    (frags, vec![wedge])
}

/// Regime 3: grid-free Poisson-relaxed mosaic of 6–8 continental fragments with strong size
/// hierarchy plus 1–2 interior oceanic basin pockets in the widest gaps.
fn layout_poly_shatter(args: &mut BuildRegimePlatesArgs<'_>) -> (Vec<FragPlacement>, Vec<(f64, f64, f64)>) {
    let rng = &mut *args.rng;
    let count = rng.int(6.0, 8.0) as usize;
    let mut pts: Vec<(f64, f64)> = Vec::with_capacity(count);
    for _ in 0..count {
        let mut best = (rng.range(0.18, 0.82), rng.range(0.18, 0.82));
        let mut best_d = -1.0;
        for _ in 0..14 {
            let cand = (rng.range(0.16, 0.84), rng.range(0.18, 0.82));
            let min_d = pts
                .iter()
                .map(|&(a, c)| hypot_or(cand.0 - a, cand.1 - c, 1.0))
                .fold(f64::INFINITY, f64::min);
            if min_d > best_d {
                best_d = min_d;
                best = cand;
            }
        }
        pts.push(best);
    }
    let mut frags = Vec::with_capacity(count);
    for (i, &(along, across)) in pts.iter().enumerate() {
        let (tier, weight, spread, extra_lobe) = match i {
            0 => (ContinentTier::Primary, rng.range(1.14, 1.26), 0.16, true),
            1..=3 => (ContinentTier::Secondary, rng.range(0.86, 1.02), 0.13, i == 1),
            _ => (ContinentTier::Micro, rng.range(0.64, 0.80), 0.11, false),
        };
        frags.push(FragPlacement { along, across, weight, spread, tier, extra_lobe });
    }
    // Place an interior oceanic basin pocket at the point farthest from all continental centers
    let mut best_basin = (0.50, 0.50);
    let mut best_gap = -1.0;
    for _ in 0..24 {
        let cand = (rng.range(0.28, 0.72), rng.range(0.28, 0.72));
        let min_d = pts
            .iter()
            .map(|&(a, c)| hypot_or(cand.0 - a, cand.1 - c, 1.0))
            .fold(f64::INFINITY, f64::min);
        if min_d > best_gap {
            best_gap = min_d;
            best_basin = cand;
        }
    }
    (frags, vec![(best_basin.0, best_basin.1, rng.range(0.72, 0.84))])
}

/// Instantiates continental fragments with varied drift/shear velocities and selective rifting.
fn push_continental_fragments(
    args: &mut BuildRegimePlatesArgs<'_>,
    ap: &mut RegimePlatesAddPlate,
    frags: &[FragPlacement],
) {
    let (sx, sy) = (args.span_x, args.span_y);
    let mut cont_indices = Vec::with_capacity(frags.len());
    for f in frags {
        let (px, py) = to_sheet(f.along, f.across, sx, sy);
        let dx = px - 0.5 * sx;
        let dy = py - 0.5 * sy;
        let len = hypot_or(dx, dy, 1.0);
        let rng = &mut *args.rng;
        let rad_spd = rng.range(0.32, 0.78);
        let shear = rng.range(-0.34, 0.34);
        let vx = (dx / len) * rad_spd - (dy / len) * shear;
        let vy = (dy / len) * rad_spd + (dx / len) * shear;
        let idx = ap.add_plate(args, PlateSpec {
            cx: px, cy: py, crust_kind: Continental, vx, vy, weight: f.weight,
            sub_seed_spread: f.spread, tier: f.tier, hemisphere: 0,
        });
        if f.extra_lobe {
            let ang = args.rng.range(0.0, TAU);
            let r = args.rng.range(0.08, 0.14) * sx.min(sy);
            let w_lobe = f.weight * args.rng.range(0.84, 0.94);
            ap.plates[idx].seeds.push(PlateSeed {
                x: clamp(px + ang.cos() * r, 0.12 * sx, 0.88 * sx),
                y: clamp(py + ang.sin() * r, 0.12 * sy, 0.88 * sy),
                weight: w_lobe,
            });
        }
        cont_indices.push(idx);
    }
    // Mark only a selective subset of pairs divergent so boundaries mix rifts, transforms & minor sutures.
    for i in 0..cont_indices.len() {
        for j in (i + 1)..cont_indices.len() {
            if args.rng.next_unit() < 0.58 {
                let k = pair_key(ap.plates[cont_indices[i]].id, ap.plates[cont_indices[j]].id);
                ap.divergent_pairs.insert(k);
            }
        }
    }
}

/// Adds interior drowned-sound oceanic basins and the four surrounding abyssal oceanic plates.
fn push_oceanic_plates(
    args: &mut BuildRegimePlatesArgs<'_>,
    ap: &mut RegimePlatesAddPlate,
    basins: &[(f64, f64, f64)],
) {
    let (sx, sy) = (args.span_x, args.span_y);
    for &(ba, bc, bw) in basins {
        let (bx, by) = to_sheet(ba, bc, sx, sy);
        let ang = args.rng.range(0.0, TAU);
        let spd = args.rng.range(0.18, 0.45);
        let idx = ap.add_plate(args, PlateSpec {
            cx: bx, cy: by, crust_kind: Oceanic, vx: ang.cos() * spd, vy: ang.sin() * spd,
            weight: bw, sub_seed_spread: 0.14, tier: ContinentTier::None, hemisphere: 0,
        });
        let ext_ang = args.rng.range(0.0, PI);
        let ext_r = args.rng.range(0.07, 0.13) * sx.min(sy);
        ap.plates[idx].seeds.push(PlateSeed {
            x: clamp(bx + ext_ang.cos() * ext_r, 0.18 * sx, 0.82 * sx),
            y: clamp(by + ext_ang.sin() * ext_r, 0.18 * sy, 0.82 * sy),
            weight: bw * 0.90,
        });
    }
    // Four surrounding abyssal plates with mixed active/passive flanks and 1–2 asymmetric outer
    // ocean embayment lobes so the overall archipelago hull never looks like a uniform oval/box.
    let active_flank = args.rng.int(0.0, 3.0) as usize;
    let gulf_flank = args.rng.int(0.0, 3.0) as usize;
    let second_gulf = (gulf_flank + args.rng.int(1.0, 2.0) as usize) % 4;
    let rims: [(f64, f64, f64, f64); 4] = [
        (-0.04 * sx, (0.50 + args.rng.range(-0.10, 0.10)) * sy, 1.0, 0.0),
        (1.04 * sx, (0.50 + args.rng.range(-0.10, 0.10)) * sy, -1.0, 0.0),
        ((0.50 + args.rng.range(-0.10, 0.10)) * sx, 1.04 * sy, 0.0, -1.0),
        ((0.50 + args.rng.range(-0.10, 0.10)) * sx, -0.04 * sy, 0.0, 1.0),
    ];
    for (i, (rx, ry, in_x, in_y)) in rims.into_iter().enumerate() {
        let subducting = i == active_flank || i == (active_flank + 2) % 4 && args.rng.next_unit() < 0.45;
        let spd = if subducting { args.rng.range(0.58, 0.84) } else { -args.rng.range(0.12, 0.34) };
        let tan = args.rng.range(-0.22, 0.22);
        let vx = in_x * spd - in_y * tan;
        let vy = in_y * spd + in_x * tan;
        let weight = if i == gulf_flank { args.rng.range(1.08, 1.18) } else { args.rng.range(0.96, 1.06) };
        let idx = ap.add_plate(args, PlateSpec {
            cx: rx, cy: ry, crust_kind: Oceanic, vx, vy, weight, sub_seed_spread: 0.22,
            tier: ContinentTier::None, hemisphere: 0,
        });
        if i == gulf_flank || (i == second_gulf && args.rng.next_unit() < 0.65) {
            let reach = args.rng.range(0.18, 0.28);
            let slide = args.rng.range(-0.26, 0.26);
            let gx = clamp(rx + in_x * reach * sx - in_y * slide * sx, 0.08 * sx, 0.92 * sx);
            let gy = clamp(ry + in_y * reach * sy + in_x * slide * sy, 0.08 * sy, 0.92 * sy);
            ap.plates[idx].seeds.push(PlateSeed { x: gx, y: gy, weight: args.rng.range(0.82, 0.94) });
        }
    }
}

/// Builds the full `shattered` tectonic plate system across four diverse fracture regimes.
pub(super) fn add_shattered_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let regime = pick_regime(args.rng.next_unit());
    let (frags, basins) = match regime {
        ShatterRegime::RiftedCore => layout_rifted_core(args),
        ShatterRegime::InnerSound => layout_inner_sound(args),
        ShatterRegime::DiagonalShear => layout_diagonal_shear(args),
        ShatterRegime::PolyShatter => layout_poly_shatter(args),
    };
    push_continental_fragments(args, ap, &frags);
    push_oceanic_plates(args, ap, &basins);
}
