//! Orchestrates the `atoll` landmass template (Epic #28): multi-archetype coral-atoll blueprint,
//! metric reef/lagoon heightfield, pass-safe coastal detail, open-ocean framing, and a
//! deterministic lagoon-to-ocean continuity guard so no lagoon is ever landlocked into a flat slab.

use super::atoll_archetypes::build_atoll_layout;
use super::atoll_field::{evaluate_atoll_field, smoothstep};
use super::atoll_layout::{ring_contour_scale, AtollLayout, AtollRingSpec};
use super::get_blob_power::clamp;
use super::heightmap_generator::{HeightmapGenerator, InvertAxes};

/// Applies fine organic coastal crenellation to coral motus while protecting pass channels and
/// shallow lagoon interiors from being pushed above sea level.
fn apply_pass_safe_coastal_detail(
    gen: &mut HeightmapGenerator<'_>,
    is_pass_cell: &[bool],
    is_lagoon_cell: &[bool],
) {
    let n = gen.mesh.cell_count as usize;
    let pre = gen.h.clone();
    gen.apply_coastal_detail(if n < 2500 { 2.6 } else { 3.6 });
    for c in 0..n {
        if is_pass_cell[c] {
            gen.h[c] = f64::min(gen.h[c] as f64, pre[c] as f64).min(18.4) as f32;
        } else if is_lagoon_cell[c] {
            gen.h[c] = f64::min(gen.h[c] as f64, 19.45) as f32;
        }
    }
    gen.smooth(2.6);
    // Re-clamp pass channels and lagoon water cleanly below sea level after smoothing
    for c in 0..n {
        if is_pass_cell[c] {
            gen.h[c] = f64::min(gen.h[c] as f64, 18.2) as f32;
        } else if is_lagoon_cell[c] {
            gen.h[c] = f64::min(gen.h[c] as f64, 19.45) as f32;
        }
    }
}

/// Keeps the outer map perimeter cleanly submerged in deep abyssal ocean so atolls never clip edges.
fn apply_abyssal_ocean_frame(gen: &mut HeightmapGenerator<'_>, layout: &AtollLayout) {
    let n = gen.mesh.cell_count as usize;
    for c in 0..n {
        let u = gen.cell_nx(c);
        let v = gen.cell_ny(c);
        let raw_edge = u.min(1.0 - u).min(v).min(1.0 - v);
        let x = u * layout.span_x;
        let y = v * layout.span_y;
        let abyss = 2.6 + 1.5 * (0.5 + 0.5 * gen.warp_noise.fbm(x * 3.8 + 1.2, y * 3.8 - 2.4, 2));
        if gen.mesh.cell_boundary_flags[c] == 1 || raw_edge < 0.042 {
            gen.h[c] = f64::min(gen.h[c] as f64, abyss) as f32;
        } else if raw_edge < 0.085 {
            let t = smoothstep(0.042, 0.085, raw_edge);
            let cur = gen.h[c] as f64;
            gen.h[c] = f64::min(cur, abyss + (cur - abyss) * t) as f32;
        }
    }
}

/// BFS from map-boundary ocean cells across all `gen.h < 20.0` cells.
fn compute_ocean_reachable(gen: &HeightmapGenerator<'_>) -> Vec<bool> {
    let n = gen.mesh.cell_count as usize;
    let mut reach = vec![false; n];
    let mut q = Vec::with_capacity(n / 2);
    for c in 0..n {
        if gen.mesh.cell_boundary_flags[c] == 1 && (gen.h[c] as f64) < 20.0 {
            reach[c] = true;
            q.push(c);
        }
    }
    let mut head = 0;
    while head < q.len() {
        let u = q[head];
        head += 1;
        let s = gen.mesh.cell_neighbor_offsets[u] as usize;
        let e = gen.mesh.cell_neighbor_offsets[u + 1] as usize;
        for &nb in &gen.mesh.cell_neighbor_ids[s..e] {
            let nb = nb as usize;
            if !reach[nb] && (gen.h[nb] as f64) < 20.0 {
                reach[nb] = true;
                q.push(nb);
            }
        }
    }
    reach
}

/// Carves a guaranteed open-ocean channel from the lagoon out through `pass_angle` whenever a
/// lagoon cell was accidentally pinched off from the boundary-connected ocean at coarse resolution.
fn carve_pass_corridor(gen: &mut HeightmapGenerator<'_>, layout: &AtollLayout, ring: &AtollRingSpec, cell_spacing: f64) {
    let Some(pass) = ring.passes.first() else {
        return;
    };
    let ang = pass.angle;
    let r_c = ring_contour_scale(ring, ang);
    let lx = ang.cos() * ring.rx * r_c;
    let ly = ang.sin() * ring.ry * r_c;
    let p_dx = lx * ring.cos_r - ly * ring.sin_r;
    let p_dy = lx * ring.sin_r + ly * ring.cos_r;
    let ax = ring.cx + p_dx * 0.45;
    let ay = ring.cy + p_dy * 0.45;
    let bx = ring.cx + p_dx * 1.45;
    let by = ring.cy + p_dy * 1.45;
    let (abx, aby) = (bx - ax, by - ay);
    let ab2 = (abx * abx + aby * aby).max(1e-9);
    let corridor_r = (1.85 * cell_spacing).max(0.022 * layout.min_span);

    for c in 0..gen.mesh.cell_count as usize {
        let x = gen.cell_nx(c) * layout.span_x;
        let y = gen.cell_ny(c) * layout.span_y;
        let t = clamp(((x - ax) * abx + (y - ay) * aby) / ab2, 0.0, 1.0);
        let d = crate::math::len2(x - (ax + abx * t), y - (ay + aby * t));
        if d <= corridor_r {
            gen.h[c] = f64::min(gen.h[c] as f64, 17.6) as f32;
        }
    }
}

/// Guarantees that every atoll's central lagoon is open to the boundary-connected ocean so
/// `flood_fill_ocean` NEVER lifts a lagoon into a flat solid island.
fn guard_lagoon_ocean_connectivity(gen: &mut HeightmapGenerator<'_>, layout: &AtollLayout, cell_spacing: f64) {
    let reach = compute_ocean_reachable(gen);
    for ring in &layout.rings {
        // Sample cells inside this ring's lagoon annulus (`r_norm in [0.15, 0.72]`, below sea level)
        let mut lagoon_water = 0usize;
        let mut reachable_water = 0usize;
        for c in 0..gen.mesh.cell_count as usize {
            if (gen.h[c] as f64) >= 20.0 {
                continue;
            }
            let dx = gen.cell_nx(c) * layout.span_x - ring.cx;
            let dy = gen.cell_ny(c) * layout.span_y - ring.cy;
            let lx = dx * ring.cos_r + dy * ring.sin_r;
            let ly = -dx * ring.sin_r + dy * ring.cos_r;
            let r = crate::math::len2(lx / ring.rx, ly / ring.ry);
            if r < 0.72 {
                lagoon_water += 1;
                if reach[c] {
                    reachable_water += 1;
                }
            }
        }
        if lagoon_water > 0 && reachable_water * 4 < lagoon_water * 3 {
            carve_pass_corridor(gen, layout, ring, cell_spacing);
        }
    }
}

/// Heightmap template script for `atoll` (Epic #28): authentic coral atolls and barrier-reef
/// complexes with fragmented curved motus, open tidal passes, and clearly submerged turquoise lagoons.
pub fn template_script_atoll(gen: &mut HeightmapGenerator<'_>) -> [f64; 2] {
    gen.invert(0.5, InvertAxes::XY);
    let n = gen.mesh.cell_count as usize;
    let cell_spacing = ((gen.span_x * gen.span_y) / (n as f64).max(100.0)).sqrt();
    let layout = build_atoll_layout(&mut gen.rng, gen.span_x, gen.span_y);
    let (is_pass_cell, is_lagoon_cell) = evaluate_atoll_field(gen, &layout, cell_spacing);
    apply_pass_safe_coastal_detail(gen, &is_pass_cell, &is_lagoon_cell);
    apply_abyssal_ocean_frame(gen, &layout);
    guard_lagoon_ocean_connectivity(gen, &layout, cell_spacing);
    [0.025, 0.25]
}
