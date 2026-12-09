//! Port of packages/generator/src/tectonics/hs-count.ts.

use super::add_plate::{pair_key, RegimePlatesAddPlate};
use super::build_regime_plates_args::BuildRegimePlatesArgs;
use super::build_warp_grid::{clamp, ContinentTier};
use crate::core::LandmassTemplate as T;
use crate::core::TectonicCrustKind::{Continental, Oceanic};
use fmg_js::math::{cos, hypot2, sin};
use fmg_js::{max, min_n};
use std::f64::consts::PI;

/// `Math.hypot(dx, dy) || d`.
#[inline]
fn hypot_or(dx: f64, dy: f64, d: f64) -> f64 {
    let h = hypot2(dx, dy);
    if h == 0.0 || h.is_nan() {
        d
    } else {
        h
    }
}

#[derive(Clone, Copy)]
struct ContSpec {
    x: f64,
    y: f64,
    vx: f64,
    vy: f64,
}

/// `computeOceanicVelocity` of the `continents` branch.
#[allow(clippy::too_many_arguments)]
fn compute_oceanic_velocity(
    args: &mut BuildRegimePlatesArgs<'_>,
    cont_specs: &[ContSpec],
    min_sep: f64,
    mean_cx: f64,
    mean_cy: f64,
    px: f64,
    py: f64,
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

/// Part of `buildRegimePlates`: `hsCount`.
pub fn regime_plates_hs_count(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) -> u32 {
    let r = args.r;
    let template = args.template;
    if template == T::Continents || template == T::Continent {
        // 1. Place 2 or 3 generously separated continental centers.
        let target_cont = if args.rng.next() < 0.48 { 2 } else { 3 };
        let mut cont_centers: Vec<[f64; 2]> = Vec::new();
        if target_cont == 2 {
            let rng = &mut *args.rng;
            let v1 = rng.range(0.28, 0.72);
            let v2 = clamp(if rng.next() < 0.6 { 1.0 - v1 + rng.range(-0.18, 0.18) } else { rng.range(0.28, 0.72) }, 0.26, 0.74);
            let x1 = rng.range(0.19, 0.31) * r;
            let x2 = rng.range(0.69, 0.81) * r;
            cont_centers.push([x1, v1]);
            cont_centers.push([x2, v2]);
        } else {
            let rng = &mut *args.rng;
            let tri_flip = if rng.next() < 0.5 { 1.0 } else { -1.0 };
            let x0 = rng.range(0.15, 0.24) * r;
            let y0 = if tri_flip > 0.0 { rng.range(0.24, 0.44) } else { rng.range(0.56, 0.76) };
            let x1 = rng.range(0.43, 0.57) * r;
            let y1 = if tri_flip > 0.0 { rng.range(0.62, 0.78) } else { rng.range(0.22, 0.38) };
            let x2 = rng.range(0.76, 0.85) * r;
            let y2 = if tri_flip > 0.0 { rng.range(0.24, 0.46) } else { rng.range(0.54, 0.76) };
            let mut tri = [[x0, y0], [x1, y1], [x2, y2]];
            let mut i = tri.len() - 1;
            while i > 0 {
                let j = rng.int(0.0, i as f64) as usize;
                tri.swap(i, j);
                i -= 1;
            }
            cont_centers.extend_from_slice(&tri);
        }

        // 2. Build interlocking Poisson-relaxed oceanic plates around & between the continents.
        let mut ocean_pts: Vec<[f64; 2]> = Vec::new();
        let cols = 4.0;
        let rows = 3.0;
        for gy in 0..3 {
            for gx in 0..4 {
                let rng = &mut *args.rng;
                let px = ((gx as f64 + 0.5 + rng.range(-0.30, 0.30)) / cols) * (r * 1.06) - 0.03 * r;
                let py = ((gy as f64 + 0.5 + rng.range(-0.30, 0.30)) / rows) * 1.06 - 0.03;
                let too_close = cont_centers.iter().any(|cc| hypot2(px - cc[0], py - cc[1]) < 0.28);
                if !too_close {
                    ocean_pts.push([px, py]);
                }
            }
        }
        let min_sep = ((r * 1.06 * 1.06) / (cont_centers.len() + ocean_pts.len()) as f64).sqrt() * 0.74;
        for _ in 0..2 {
            for i in 0..ocean_pts.len() {
                let mut fx = 0.0;
                let mut fy = 0.0;
                let p = ocean_pts[i];
                for j in 0..ocean_pts.len() {
                    if i == j {
                        continue;
                    }
                    let dx = p[0] - ocean_pts[j][0];
                    let dy = p[1] - ocean_pts[j][1];
                    let d = hypot_or(dx, dy, 1e-4);
                    if d < min_sep {
                        fx += (dx / d) * (min_sep - d) * 0.35;
                        fy += (dy / d) * (min_sep - d) * 0.35;
                    }
                }
                for cc in &cont_centers {
                    let dx = p[0] - cc[0];
                    let dy = p[1] - cc[1];
                    let d = hypot_or(dx, dy, 1e-4);
                    if d < 0.30 {
                        fx += (dx / d) * (0.30 - d) * 0.45;
                        fy += (dy / d) * (0.30 - d) * 0.45;
                    }
                }
                ocean_pts[i][0] = clamp(p[0] + fx, -0.05 * r, 1.05 * r);
                ocean_pts[i][1] = clamp(p[1] + fy, -0.05, 1.05);
            }
        }

        // 3. Create continental plates drifting radially away from their shared centroid.
        let mut mean_cx = 0.0;
        let mut mean_cy = 0.0;
        for cc in &cont_centers {
            mean_cx += cc[0];
            mean_cy += cc[1];
        }
        mean_cx /= max(1.0, cont_centers.len() as f64);
        mean_cy /= max(1.0, cont_centers.len() as f64);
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
            let p = ap.add_plate(args, cc[0], cc[1], Continental, vx, vy, weight, 0.13, tier, hemi);
            cont_plates.push(p);
            cont_specs.push(ContSpec { x: cc[0], y: cc[1], vx, vy });
        }
        for i in 0..cont_plates.len() {
            for j in i + 1..cont_plates.len() {
                let k = pair_key(ap.plates[cont_plates[i]].id, ap.plates[cont_plates[j]].id);
                ap.divergent_pairs.insert(k);
            }
        }

        // 4. Assign oceanic plate velocities physically.
        for pt in &ocean_pts {
            let u = pt[0] / r;
            let v = pt[1];
            let edge_clear = min_n(&[u, 1.0 - u, v, 1.0 - v]);
            let [vx, vy] = compute_oceanic_velocity(args, &cont_specs, min_sep, mean_cx, mean_cy, pt[0], pt[1], edge_clear, 1.95);
            let w = args.rng.range(0.90, 1.06);
            let hemi = if pt[0] >= mean_cx { 1 } else { -1 };
            ap.add_plate(args, pt[0], pt[1], Oceanic, vx, vy, w, 0.24, ContinentTier::None, hemi);
        }

        // 4 lightweight outer abyssal rim plates beyond the frame
        let a0 = [-0.14 * r, 0.5 + args.rng.range(-0.12, 0.12)];
        let a1 = [1.14 * r, 0.5 + args.rng.range(-0.12, 0.12)];
        let a2 = [0.5 * r + args.rng.range(-0.12, 0.12) * r, 1.14];
        let a3 = [0.5 * r + args.rng.range(-0.12, 0.12) * r, -0.14];
        for [ax, ay] in [a0, a1, a2, a3] {
            let [vx, vy] = compute_oceanic_velocity(args, &cont_specs, min_sep, mean_cx, mean_cy, ax, ay, 0.0, 2.35);
            let hemi = if ax >= mean_cx { 1 } else { -1 };
            ap.add_plate(args, ax, ay, Oceanic, vx, vy, 0.78, 0.22, ContinentTier::None, hemi);
        }
    } else if template == T::Pangea {
        let cx = 0.50 * r;
        let cy = 0.50;
        let tilt = args.rng.range(-0.22, 0.22);
        let (vx, vy) = (args.rng.range(-0.15, 0.22), -args.rng.range(0.45, 0.65));
        ap.add_plate(args, cx - 0.06 * r, cy + 0.20 + tilt * 0.2, Continental, vx, vy, 1.15, 0.24, ContinentTier::Primary, 0);
        let (vx, vy) = (args.rng.range(-0.22, 0.15), args.rng.range(0.45, 0.65));
        ap.add_plate(args, cx + 0.05 * r, cy - 0.20 - tilt * 0.2, Continental, vx, vy, 1.12, 0.24, ContinentTier::Primary, 0);
        let (y, vx, vy) = (0.50 + args.rng.range(-0.08, 0.08), -args.rng.range(0.45, 0.68), args.rng.range(-0.14, 0.14));
        ap.add_plate(args, 0.95 * r, y, Oceanic, vx, vy, 0.92, 0.22, ContinentTier::None, 0);
        let (y, vx, vy) = (0.50 + args.rng.range(-0.1, 0.1), args.rng.range(0.55, 0.80), args.rng.range(-0.16, 0.16));
        ap.add_plate(args, 0.05 * r, y, Oceanic, vx, vy, 0.94, 0.22, ContinentTier::None, 0);
        let (vx, vy) = (args.rng.range(-0.15, 0.15), args.rng.range(0.05, 0.18));
        ap.add_plate(args, 0.50 * r, 1.16, Oceanic, vx, vy, 0.90, 0.24, ContinentTier::None, 0);
        let (vx, vy) = (args.rng.range(-0.15, 0.15), -args.rng.range(0.05, 0.18));
        ap.add_plate(args, 0.50 * r, -0.16, Oceanic, vx, vy, 0.90, 0.24, ContinentTier::None, 0);
    } else if template == T::OldWorld {
        let (vx, vy) = (args.rng.range(-0.12, 0.16), -args.rng.range(0.42, 0.62));
        let p_eurasia = ap.add_plate(args, 0.68 * r, 0.78, Continental, vx, vy, 1.24, 0.26, ContinentTier::Primary, 0);
        let (vx, vy) = (args.rng.range(-0.14, 0.14), args.rng.range(0.48, 0.68));
        let p_africa = ap.add_plate(args, 0.70 * r, 0.18, Continental, vx, vy, 1.16, 0.24, ContinentTier::Secondary, 0);
        let (y, vx, vy) = (0.48 + args.rng.range(-0.05, 0.05), -args.rng.range(0.28, 0.45), args.rng.range(0.18, 0.35));
        ap.add_plate(args, 0.40 * r, y, Oceanic, vx, vy, 0.74, 0.16, ContinentTier::None, 0);
        let (vx, vy) = (-args.rng.range(0.55, 0.80), args.rng.range(-0.14, 0.14));
        let p_west_n = ap.add_plate(args, 0.06 * r, 0.72, Oceanic, vx, vy, 1.04, 0.22, ContinentTier::None, 0);
        let (vx, vy) = (-args.rng.range(0.55, 0.80), args.rng.range(-0.14, 0.14));
        let p_west_s = ap.add_plate(args, 0.08 * r, 0.24, Oceanic, vx, vy, 1.04, 0.22, ContinentTier::None, 0);
        let (vx, vy) = (args.rng.range(0.10, 0.25), args.rng.range(-0.10, 0.10));
        ap.add_plate(args, 1.24 * r, 0.50, Oceanic, vx, vy, 0.90, 0.22, ContinentTier::None, 0);
        let (vx, vy) = (args.rng.range(-0.15, 0.15), -args.rng.range(0.08, 0.20));
        ap.add_plate(args, 0.55 * r, -0.22, Oceanic, vx, vy, 0.86, 0.22, ContinentTier::None, 0);
        let k1 = pair_key(ap.plates[p_eurasia].id, ap.plates[p_west_n].id);
        ap.divergent_pairs.insert(k1);
        let k2 = pair_key(ap.plates[p_africa].id, ap.plates[p_west_s].id);
        ap.divergent_pairs.insert(k2);
    } else if template == T::Shattered {
        let frag_count = args.rng.int(6.0, 7.0) as usize;
        let cols = 3usize;
        let rows = (frag_count as f64 / cols as f64).ceil();
        let mut cont_plates: Vec<usize> = Vec::new();
        for i in 0..frag_count {
            let gx = (i % cols) as f64;
            let gy = (i / cols) as f64;
            let rng = &mut *args.rng;
            let px = ((gx + 0.5 + rng.range(-0.18, 0.18)) / cols as f64) * r * 0.72 + 0.14 * r;
            let py = ((gy + 0.5 + rng.range(-0.18, 0.18)) / rows) * 0.68 + 0.16;
            let dx = px - 0.5 * r;
            let dy = py - 0.5;
            let len = hypot_or(dx, dy, 1.0);
            let vx = (dx / len) * rng.range(0.62, 0.92) + rng.range(-0.18, 0.18);
            let vy = (dy / len) * rng.range(0.62, 0.92) + rng.range(-0.18, 0.18);
            let w = rng.range(0.84, 1.02);
            cont_plates.push(ap.add_plate(args, px, py, Continental, vx, vy, w, 0.12, ContinentTier::Micro, 0));
        }
        for i in 0..cont_plates.len() {
            for j in i + 1..cont_plates.len() {
                let k = pair_key(ap.plates[cont_plates[i]].id, ap.plates[cont_plates[j]].id);
                ap.divergent_pairs.insert(k);
            }
        }
        let vy = args.rng.range(-0.16, 0.16);
        ap.add_plate(args, 0.00 * r, 0.50, Oceanic, 0.82, vy, 1.06, 0.22, ContinentTier::None, 0);
        let vy = args.rng.range(-0.16, 0.16);
        ap.add_plate(args, 1.00 * r, 0.50, Oceanic, -0.82, vy, 1.06, 0.22, ContinentTier::None, 0);
        let vx = args.rng.range(-0.16, 0.16);
        ap.add_plate(args, 0.50 * r, 1.00, Oceanic, vx, -0.78, 1.04, 0.22, ContinentTier::None, 0);
        let vx = args.rng.range(-0.16, 0.16);
        ap.add_plate(args, 0.50 * r, 0.00, Oceanic, vx, 0.78, 1.04, 0.22, ContinentTier::None, 0);
    } else {
        // fractious: active tectonic mosaic across open borders
        let cont_specs: [[f64; 2]; 6] = [[0.14, 0.78], [0.54, 0.84], [0.92, 0.70], [0.18, 0.22], [0.58, 0.18], [0.92, 0.24]];
        let mut cont_plates: Vec<usize> = Vec::new();
        for [bx, by] in cont_specs {
            let rng = &mut *args.rng;
            let px = (bx + rng.range(-0.08, 0.08)) * r;
            let py = by + rng.range(-0.08, 0.08);
            let ang = rng.range(0.0, PI * 2.0);
            let spd = rng.range(0.45, 0.82);
            let w = rng.range(0.92, 1.12);
            cont_plates.push(ap.add_plate(args, px, py, Continental, cos(ang) * spd, sin(ang) * spd, w, 0.18, ContinentTier::Secondary, 0));
        }
        for i in 0..cont_plates.len() {
            for j in i + 1..cont_plates.len() {
                if (i + j) % 2 == 1 {
                    let k = pair_key(ap.plates[cont_plates[i]].id, ap.plates[cont_plates[j]].id);
                    ap.divergent_pairs.insert(k);
                }
            }
        }
        let (y, vx, vy) = (0.50 + args.rng.range(-0.08, 0.08), args.rng.range(-0.45, 0.45), args.rng.range(-0.45, 0.45));
        ap.add_plate(args, 0.36 * r, y, Oceanic, vx, vy, 0.88, 0.20, ContinentTier::None, 0);
        let (y, vx, vy) = (0.48 + args.rng.range(-0.08, 0.08), args.rng.range(-0.45, 0.45), args.rng.range(-0.45, 0.45));
        ap.add_plate(args, 0.74 * r, y, Oceanic, vx, vy, 0.86, 0.20, ContinentTier::None, 0);
        let (vx, vy) = (args.rng.range(0.55, 0.82), args.rng.range(-0.2, 0.2));
        ap.add_plate(args, -0.08 * r, 0.50, Oceanic, vx, vy, 0.94, 0.22, ContinentTier::None, 0);
        let (vx, vy) = (-args.rng.range(0.55, 0.82), args.rng.range(-0.2, 0.2));
        ap.add_plate(args, 1.08 * r, 0.50, Oceanic, vx, vy, 0.94, 0.22, ContinentTier::None, 0);
        let (vx, vy) = (args.rng.range(-0.2, 0.2), args.rng.range(0.05, 0.2));
        ap.add_plate(args, 0.50 * r, 1.16, Oceanic, vx, vy, 0.88, 0.22, ContinentTier::None, 0);
        let (vx, vy) = (args.rng.range(-0.2, 0.2), -args.rng.range(0.05, 0.2));
        ap.add_plate(args, 0.50 * r, -0.16, Oceanic, vx, vy, 0.88, 0.22, ContinentTier::None, 0);
    }
    // Mantle hotspots (1-3 stationary plumes whose trails align with overriding plate drift)
    args.rng.int(1.0, 3.0) as u32
}
