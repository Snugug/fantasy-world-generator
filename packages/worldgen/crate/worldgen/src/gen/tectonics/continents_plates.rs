//! Plate layout for the `continents` and `continent` regimes: two or three continental plates
//! drifting apart, ringed by oceanic plates.

use super::add_plate::{pair_key, RegimePlatesAddPlate, PlateSpec};
use super::build_regime_plates::BuildRegimePlatesArgs;
use super::build_warp_grid::{clamp, ContinentTier};
use super::regime_plate_layouts::hypot_or;
use crate::core::TectonicCrustKind::{Continental, Oceanic};

#[derive(Clone, Copy)]
struct ContSpec {
    x: f64,
    y: f64,
    vx: f64,
    vy: f64,
}

/// The continental plates as the oceanic plates see them: where they are, how they drift, their
/// shared centroid and the spacing of the plate centres.
struct ContinentDrift {
    cont_specs: Vec<ContSpec>,
    min_sep: f64,
    mean_cx: f64,
    mean_cy: f64,
}

/// `computeOceanicVelocity` of the `continents` branch.
fn compute_oceanic_velocity(
    args: &mut BuildRegimePlatesArgs<'_>,
    cont_specs: &[ContSpec],
    min_sep: f64,
    [mean_cx, mean_cy]: [f64; 2],
    [px, py]: [f64; 2],
    edge_clear: f64,
    reach_mult: f64,
) -> [f64; 2] {
    let mut best_lead_dot = f64::NEG_INFINITY;
    let mut lead_cont: Option<ContSpec> = None;
    for c_spec in cont_specs {
        let dx = px - c_spec.x;
        let dy = py - c_spec.y;
        let d = hypot_or(dx, dy, 1.0);
        if d > min_sep * reach_mult {
            continue;
        }
        let approach = (dx * c_spec.vx + dy * c_spec.vy) / d;
        if approach > best_lead_dot {
            best_lead_dot = approach;
            lead_cont = Some(*c_spec);
        }
    }
    let rng = &mut *args.rng;
    if let Some(lead) = lead_cont {
        if best_lead_dot > 0.12 {
            let to_cx = lead.x - px;
            let to_cy = lead.y - py;
            let to_len = hypot_or(to_cx, to_cy, 1.0);
            let spd = rng.range(0.38, 0.64);
            let skew = rng.range(-0.24, 0.24);
            return [(to_cx / to_len) * spd - (to_cy / to_len) * skew, (to_cy / to_len) * spd + (to_cx / to_len) * skew];
        }
    }
    let dx = px - mean_cx;
    let dy = py - mean_cy;
    let d_len = hypot_or(dx, dy, 1.0);
    let spd = if edge_clear < 0.24 { rng.range(0.26, 0.48) } else { rng.range(0.36, 0.60) };
    let skew = rng.range(-0.35, 0.35);
    [(dx / d_len) * spd - (dy / d_len) * skew, (dy / d_len) * spd + (dx / d_len) * skew]
}

/// 1. Place 2 or 3 generously separated continental centers along the sheet's longer axis.
fn continent_centers(args: &mut BuildRegimePlatesArgs<'_>) -> Vec<[f64; 2]> {
    let (sx, sy) = (args.span_x, args.span_y);
    let portrait = sy > sx;
    let (long_span, short_span) = if portrait { (sy, sx) } else { (sx, sy) };
    let to_xy = |along: f64, across: f64| if portrait { [across, along] } else { [along, across] };
    let target_cont = if args.rng.next_unit() < 0.48 { 2 } else { 3 };
    let mut cont_centers: Vec<[f64; 2]> = Vec::new();
    if target_cont == 2 {
        let rng = &mut *args.rng;
        let a1 = rng.range(0.28, 0.72);
        let a2 = clamp(if rng.next_unit() < 0.6 { 1.0 - a1 + rng.range(-0.18, 0.18) } else { rng.range(0.28, 0.72) }, 0.26, 0.74);
        let l1 = rng.range(0.19, 0.31) * long_span;
        let l2 = rng.range(0.69, 0.81) * long_span;
        cont_centers.push(to_xy(l1, a1 * short_span));
        cont_centers.push(to_xy(l2, a2 * short_span));
    } else {
        let rng = &mut *args.rng;
        let tri_flip = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
        let l0 = rng.range(0.15, 0.24) * long_span;
        let a0 = (if tri_flip > 0.0 { rng.range(0.24, 0.44) } else { rng.range(0.56, 0.76) }) * short_span;
        let l1 = rng.range(0.43, 0.57) * long_span;
        let a1 = (if tri_flip > 0.0 { rng.range(0.62, 0.78) } else { rng.range(0.22, 0.38) }) * short_span;
        let l2 = rng.range(0.76, 0.85) * long_span;
        let a2 = (if tri_flip > 0.0 { rng.range(0.24, 0.46) } else { rng.range(0.54, 0.76) }) * short_span;
        let mut tri = [to_xy(l0, a0), to_xy(l1, a1), to_xy(l2, a2)];
        let mut i = tri.len() - 1;
        while i > 0 {
            let j = rng.int(0.0, i as f64) as usize;
            tri.swap(i, j);
            i -= 1;
        }
        cont_centers.extend_from_slice(&tri);
    }
    cont_centers
}

/// 2. Scatters a jittered grid of oceanic plate centres around & between the continents.
fn scatter_ocean_points(args: &mut BuildRegimePlatesArgs<'_>, cont_centers: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let (sx, sy) = (args.span_x, args.span_y);
    let mut ocean_pts: Vec<[f64; 2]> = Vec::new();
    let (cols, rows) = if sx >= sy { (4usize, 3usize) } else { (3usize, 4usize) };
    for gy in 0..rows {
        for gx in 0..cols {
            let rng = &mut *args.rng;
            let px = ((gx as f64 + 0.5 + rng.range(-0.30, 0.30)) / cols as f64) * (sx * 1.06) - 0.03 * sx;
            let py = ((gy as f64 + 0.5 + rng.range(-0.30, 0.30)) / rows as f64) * (sy * 1.06) - 0.03 * sy;
            let too_close = cont_centers.iter().any(|cc| crate::math::len2(px - cc[0], py - cc[1]) < 0.28);
            if !too_close {
                ocean_pts.push([px, py]);
            }
        }
    }
    ocean_pts
}

/// Poisson-relaxes the oceanic plate centres away from each other and from the continents.
fn relax_ocean_points(ocean_pts: &mut [[f64; 2]], cont_centers: &[[f64; 2]], min_sep: f64, sx: f64, sy: f64) {
    for _ in 0..2 {
        for i in 0..ocean_pts.len() {
            let mut fx = 0.0;
            let mut fy = 0.0;
            let p = ocean_pts[i];
            for (j, other) in ocean_pts.iter().enumerate() {
                if i == j {
                    continue;
                }
                let dx = p[0] - other[0];
                let dy = p[1] - other[1];
                let d = hypot_or(dx, dy, 1e-4);
                if d < min_sep {
                    fx += (dx / d) * (min_sep - d) * 0.35;
                    fy += (dy / d) * (min_sep - d) * 0.35;
                }
            }
            for cc in cont_centers {
                let dx = p[0] - cc[0];
                let dy = p[1] - cc[1];
                let d = hypot_or(dx, dy, 1e-4);
                if d < 0.30 {
                    fx += (dx / d) * (0.30 - d) * 0.45;
                    fy += (dy / d) * (0.30 - d) * 0.45;
                }
            }
            ocean_pts[i][0] = clamp(p[0] + fx, -0.05 * sx, 1.05 * sx);
            ocean_pts[i][1] = clamp(p[1] + fy, -0.05 * sy, 1.05 * sy);
        }
    }
}

/// 3. Create continental plates drifting radially away from their shared centroid `(mean_cx,
/// mean_cy)`; every pair of them diverges. Returns each plate's position and drift.
fn add_continental_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, cont_centers: &[[f64; 2]], mean_cx: f64, mean_cy: f64) -> Vec<ContSpec> {
    let global_shear = args.rng.range(-0.18, 0.18);
    let mut cont_specs: Vec<ContSpec> = Vec::new();
    let mut cont_plates: Vec<usize> = Vec::new();

    for (i, cc) in cont_centers.iter().enumerate() {
        let dx = cc[0] - mean_cx;
        let dy = cc[1] - mean_cy;
        let d_len = hypot_or(dx, dy, 1.0);
        let rx = dx / d_len;
        let ry = dy / d_len;
        let tx = -ry;
        let ty = rx;
        let speed = args.rng.range(0.56, 0.84);
        let tan_drift = args.rng.range(-0.24, 0.24) + global_shear;
        let vx = rx * speed + tx * tan_drift;
        let vy = ry * speed + ty * tan_drift;
        let tier = if i == 0 { ContinentTier::Primary } else { ContinentTier::Secondary };
        let weight = args.rng.range(1.12, 1.26);
        let hemi = if dx >= 0.0 { 1 } else { -1 };
        let p = ap.add_plate(args, PlateSpec {
            cx: cc[0], cy: cc[1], crust_kind: Continental, vx, vy, weight, sub_seed_spread: 0.13, tier,
            hemisphere: hemi,
        });
        cont_plates.push(p);
        cont_specs.push(ContSpec { x: cc[0], y: cc[1], vx, vy });
    }
    for i in 0..cont_plates.len() {
        for j in i + 1..cont_plates.len() {
            let k = pair_key(ap.plates[cont_plates[i]].id, ap.plates[cont_plates[j]].id);
            ap.divergent_pairs.insert(k);
        }
    }
    cont_specs
}

/// 4. Assign oceanic plate velocities physically.
fn add_oceanic_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, ocean_pts: &[[f64; 2]], drift: &ContinentDrift) {
    let (sx, sy) = (args.span_x, args.span_y);
    let ContinentDrift { cont_specs, min_sep, mean_cx, mean_cy } = drift;
    let (min_sep, mean_cx, mean_cy) = (*min_sep, *mean_cx, *mean_cy);
    for pt in ocean_pts {
        let u = pt[0] / sx;
        let v = pt[1] / sy;
        let edge_clear = [u, 1.0 - u, v, 1.0 - v].iter().copied().fold(f64::INFINITY, f64::min);
        let [vx, vy] = compute_oceanic_velocity(args, cont_specs, min_sep, [mean_cx, mean_cy], *pt, edge_clear, 1.95);
        let w = args.rng.range(0.90, 1.06);
        let hemi = if pt[0] >= mean_cx { 1 } else { -1 };
        ap.add_plate(args, PlateSpec {
            cx: pt[0], cy: pt[1], crust_kind: Oceanic, vx, vy, weight: w, sub_seed_spread: 0.24,
            tier: ContinentTier::None, hemisphere: hemi,
        });
    }
}

/// 4 lightweight outer abyssal rim plates beyond the frame.
fn add_rim_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, drift: &ContinentDrift) {
    let (sx, sy) = (args.span_x, args.span_y);
    let ContinentDrift { cont_specs, min_sep, mean_cx, mean_cy } = drift;
    let (min_sep, mean_cx, mean_cy) = (*min_sep, *mean_cx, *mean_cy);
    let a0 = [-0.14 * sx, (0.5 + args.rng.range(-0.12, 0.12)) * sy];
    let a1 = [1.14 * sx, (0.5 + args.rng.range(-0.12, 0.12)) * sy];
    let a2 = [0.5 * sx + args.rng.range(-0.12, 0.12) * sx, 1.14 * sy];
    let a3 = [0.5 * sx + args.rng.range(-0.12, 0.12) * sx, -0.14 * sy];
    for [ax, ay] in [a0, a1, a2, a3] {
        let [vx, vy] = compute_oceanic_velocity(args, cont_specs, min_sep, [mean_cx, mean_cy], [ax, ay], 0.0, 2.35);
        let hemi = if ax >= mean_cx { 1 } else { -1 };
        ap.add_plate(args, PlateSpec {
            cx: ax, cy: ay, crust_kind: Oceanic, vx, vy, weight: 0.78, sub_seed_spread: 0.22,
            tier: ContinentTier::None, hemisphere: hemi,
        });
    }
}

/// The plates of the `continents` and `continent` regimes.
pub(super) fn add_continents_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let (sx, sy) = (args.span_x, args.span_y);
    let cont_centers = continent_centers(args);
    // 2. Build interlocking Poisson-relaxed oceanic plates around & between the continents.
    let mut ocean_pts = scatter_ocean_points(args, &cont_centers);
    let min_sep = ((sx * sy * 1.06 * 1.06) / (cont_centers.len() + ocean_pts.len()) as f64).sqrt() * 0.74;
    relax_ocean_points(&mut ocean_pts, &cont_centers, min_sep, sx, sy);
    let mut mean_cx = 0.0;
    let mut mean_cy = 0.0;
    for cc in &cont_centers {
        mean_cx += cc[0];
        mean_cy += cc[1];
    }
    mean_cx /= f64::max(1.0, cont_centers.len() as f64);
    mean_cy /= f64::max(1.0, cont_centers.len() as f64);
    let cont_specs = add_continental_plates(args, ap, &cont_centers, mean_cx, mean_cy);
    let drift = ContinentDrift { cont_specs, min_sep, mean_cx, mean_cy };
    add_oceanic_plates(args, ap, &ocean_pts, &drift);
    add_rim_plates(args, ap, &drift);
}
