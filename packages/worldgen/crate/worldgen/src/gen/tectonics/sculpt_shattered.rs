//! Organically fractured landmass sculpting, splinter islands, and rim framing for `shattered` (#59).

use super::build_warp_grid::{clamp, smoothstep, ContinentTier};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::regime_plate_layouts::hypot_or;
use super::shattered_fjords::carve_fjords_and_bays;
use super::shattered_fracture::carve_shattered_seaways;
use crate::core::TectonicCrustKind;
use std::f64::consts::{PI, TAU};

/// Organic superellipse + FBM clearance from the map border (0 at/outside rim, positive inside).
/// Avoids straight rectangular box clipping while using the full canvas generously across aspects.
fn rim_clearance(ctx: &TectonicTopologyFindNearestCell<'_, '_>, c: usize) -> (f64, f64) {
    let cu = ctx.cell_u[c] as f64;
    let cv = ctx.cell_v[c] as f64;
    let raw_edge = cu.min(1.0 - cu).min(cv).min(1.0 - cv);
    // Superellipse (p = 3.2) keeps generous framing while rounding sharp rectangular corners
    let ax = ((cu - 0.5) * 2.0).abs().powf(3.2);
    let ay = ((cv - 0.5) * 2.0).abs().powf(3.2);
    let super_clear = (1.0 - (ax + ay).powf(1.0 / 3.2)) * 0.5;
    let x = ctx.cell_x[c] as f64;
    let y = ctx.cell_y[c] as f64;
    // Strong macro + detail outer-hull warp breaks any stadium/oval envelope into irregular gulfs
    let warp = 0.095 * ctx.noise.fbm(x * 1.45 + 1.9, y * 1.45 - 2.7, 3)
        + 0.028 * ctx.detail_noise.fbm(x * 5.2 - 3.1, y * 5.2 + 4.3, 2);
    (raw_edge, super_clear + warp)
}

/// BFS hill sculptor for shattered fragments: preserves organic coastlines without uniform
/// rift-clearance walls while fading softly onto oceanic plates and toward the warped outer rim.
fn sculpt_fragment_hill(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    start_cell: usize,
    peak_h: f64,
    owner_pid: u32,
    base_pow: f64,
    cap_h: f64,
) {
    let id = ctx.next_bfs_id();
    ctx.bfs_stamp[start_cell] = id;
    ctx.bfs_change[start_cell] = peak_h as f32;
    let salt_x = (id & 63) as f64 * 1.41;
    let salt_y = (id & 63) as f64 * 1.19;
    let mesh = ctx.mesh;
    let mut queue = vec![start_cell];
    let mut touched = vec![start_cell];
    let mut head = 0;

    while head < queue.len() {
        let q = queue[head];
        head += 1;
        let cur = ctx.bfs_change[q] as f64;
        if cur <= 1.2 {
            continue;
        }
        let s = mesh.cell_neighbor_offsets[q] as usize;
        let e = mesh.cell_neighbor_offsets[q + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if ctx.bfs_stamp[nb] == id {
                continue;
            }
            ctx.bfs_stamp[nb] = id;
            let cx = ctx.cell_x[nb] as f64;
            let cy = ctx.cell_y[nb] as f64;
            let nb_pid = ctx.args.cells.plate_id[nb] as u32;
            let mut step_pow = base_pow;
            let mut damp = 1.0;
            if nb_pid > 0 && ctx.plates[nb_pid as usize - 1].crust_kind == TectonicCrustKind::Oceanic {
                step_pow = f64::min(base_pow, ctx.line_power);
                damp *= 0.66;
            } else if owner_pid > 0 && nb_pid != owner_pid {
                damp *= 0.88;
            }
            let (_raw, eff_clear) = rim_clearance(ctx, nb);
            if eff_clear < 0.115 {
                damp *= 0.18 + 0.82 * smoothstep(0.010, 0.115, eff_clear);
            }
            let fbm = 1.0 + 0.058 * ctx.detail_noise.fbm(cx * 4.8 + salt_x, cy * 4.8 - salt_y, 3);
            let val = f64::powf(cur, step_pow) * (0.87 + ctx.rng.next_unit() * 0.26) * fbm * damp;
            ctx.bfs_change[nb] = val as f32;
            if val > 1.0 {
                touched.push(nb);
                queue.push(nb);
            }
        }
    }
    let h = &mut ctx.args.gen.h;
    for &c in &touched {
        let delta = ctx.bfs_change[c] as f64;
        let cur = h[c] as f64;
        let headroom = f64::max(0.0, (cap_h - cur) / cap_h);
        let eff = if cur < 23.0 { delta } else { delta * (0.30 + 0.70 * headroom) };
        h[c] = f64::min(cap_h, cur + eff) as f32;
    }
}

/// Sculpts one continental fragment with an asymmetric bent spine, curved lobes, and jagged capes.
fn sculpt_one_fragment(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, plate_idx: usize) {
    let pid = ctx.plates[plate_idx].id;
    let tier = ctx.plates[plate_idx].tier;
    let (pcx, pcy) = (ctx.plates[plate_idx].cx, ctx.plates[plate_idx].cy);
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let min_span = sx.min(sy);
    let interior: Vec<usize> = ctx.plate_cells[pid as usize]
        .iter()
        .copied()
        .filter(|&c| {
            let (u, v) = (ctx.cell_u[c] as f64, ctx.cell_v[c] as f64);
            u > 0.13 && u < 0.87 && v > 0.13 && v < 0.87
        })
        .collect();
    if interior.is_empty() {
        return;
    }

    let axis = ctx.rng.range(0.0, PI);
    let (ax, ay) = (axis.cos(), axis.sin());
    let (px, py) = (-ay, ax);
    let bend = if ctx.rng.next_unit() < 0.5 { 1.0 } else { -1.0 };

    // Leaner footprint powers so raw sculpted land naturally varies across 25–35% per seed
    let med_pow = 0.45 * ctx.shelf_blob_power + 0.55 * ctx.island_blob_power;
    let tight_pow = 0.65 * ctx.island_blob_power + 0.35 * ctx.line_power;
    let (scale, core_pow, lobe_pow, lobe_cnt, peak_base) = match tier {
        ContinentTier::Primary => (ctx.rng.range(0.88, 1.06), med_pow, ctx.island_blob_power, 3usize, 37.0),
        ContinentTier::Secondary => (ctx.rng.range(0.70, 0.88), ctx.island_blob_power, tight_pow, 2usize, 34.0),
        _ => (ctx.rng.range(0.52, 0.70), tight_pow, tight_pow, 1usize, 31.0),
    };

    let core_cell = ctx.find_nearest_cell(pcx, pcy, Some(&interior));
    let core_peak = peak_base + ctx.rng.range(-2.5, 4.5);
    sculpt_fragment_hill(ctx, core_cell, core_peak, pid, core_pow, 45.0);

    for li in 0..lobe_cnt {
        let along_t = if li % 2 == 0 { ctx.rng.range(0.06, 0.16) } else { -ctx.rng.range(0.06, 0.16) };
        let perp_t = bend * ctx.rng.range(-0.08, 0.11);
        let tx = clamp(pcx + (ax * along_t + px * perp_t) * min_span * scale, 0.13 * sx, 0.87 * sx);
        let ty = clamp(pcy + (ay * along_t + py * perp_t) * min_span * scale, 0.13 * sy, 0.87 * sy);
        let c = ctx.find_nearest_cell(tx, ty, Some(&interior));
        let pk = peak_base - 3.0 + ctx.rng.range(-2.5, 4.5);
        sculpt_fragment_hill(ctx, c, pk, pid, lobe_pow, 44.0);
    }

    let capes = if tier == ContinentTier::Micro { 1 } else { 2 };
    for _ in 0..capes {
        let ang = ctx.rng.range(0.0, TAU);
        let r = ctx.rng.range(0.10, 0.18) * min_span * scale;
        let tx = clamp(pcx + ang.cos() * r, 0.13 * sx, 0.87 * sx);
        let ty = clamp(pcy + ang.sin() * r, 0.13 * sy, 0.87 * sy);
        let c = ctx.find_nearest_cell(tx, ty, Some(&interior));
        let pk = ctx.rng.range(28.0, 36.0);
        sculpt_fragment_hill(ctx, c, pk, pid, tight_pow, 41.0);
    }
}

/// Raises all continental fragments before fracturing and coastal sculpting.
fn raise_fragment_masses(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let cont_indices: Vec<usize> = (0..ctx.plates.len())
        .filter(|&pi| ctx.plates[pi].crust_kind == TectonicCrustKind::Continental)
        .collect();
    for pi in cont_indices {
        sculpt_one_fragment(ctx, pi);
    }
}

/// True when ocean cell `c` sits at least 2 Voronoi rings away from existing land and inside the rim.
fn is_clear_island_site(ctx: &TectonicTopologyFindNearestCell<'_, '_>, c: usize) -> bool {
    let (raw_edge, eff_clear) = rim_clearance(ctx, c);
    if raw_edge < 0.08 || eff_clear < 0.105 || (ctx.args.gen.h[c] as f64) >= 16.0 {
        return false;
    }
    let mesh = ctx.mesh;
    let s1 = mesh.cell_neighbor_offsets[c] as usize;
    let e1 = mesh.cell_neighbor_offsets[c + 1] as usize;
    for &nb1 in &mesh.cell_neighbor_ids[s1..e1] {
        let u1 = nb1 as usize;
        if (ctx.args.gen.h[u1] as f64) >= 18.0 {
            return false;
        }
        let s2 = mesh.cell_neighbor_offsets[u1] as usize;
        let e2 = mesh.cell_neighbor_offsets[u1 + 1] as usize;
        if mesh.cell_neighbor_ids[s2..e2].iter().any(|&nb2| (ctx.args.gen.h[nb2 as usize] as f64) >= 19.5) {
            return false;
        }
    }
    true
}

/// Stamps a crisp multi-cell secondary/splinter island kept cleanly separated from nearby shores.
fn stamp_splinter(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, seed: usize, peak: f64, pow: f64) {
    let id = ctx.next_bfs_id();
    ctx.bfs_stamp[seed] = id;
    ctx.bfs_change[seed] = peak as f32;
    let mesh = ctx.mesh;
    let mut queue = vec![seed];
    let mut touched = vec![seed];
    let mut head = 0;

    while head < queue.len() {
        let q = queue[head];
        head += 1;
        let cur = ctx.bfs_change[q] as f64;
        if cur <= 1.5 {
            continue;
        }
        let s = mesh.cell_neighbor_offsets[q] as usize;
        let e = mesh.cell_neighbor_offsets[q + 1] as usize;
        for &nb in &mesh.cell_neighbor_ids[s..e] {
            let nb = nb as usize;
            if ctx.bfs_stamp[nb] == id {
                continue;
            }
            ctx.bfs_stamp[nb] = id;
            let near_land = {
                let ns = mesh.cell_neighbor_offsets[nb] as usize;
                let ne = mesh.cell_neighbor_offsets[nb + 1] as usize;
                (ctx.args.gen.h[nb] as f64) >= 17.5
                    || mesh.cell_neighbor_ids[ns..ne].iter().any(|&k| (ctx.args.gen.h[k as usize] as f64) >= 19.5)
            };
            if near_land {
                continue;
            }
            let val = f64::powf(cur, pow) * (0.86 + ctx.rng.next_unit() * 0.28);
            ctx.bfs_change[nb] = val as f32;
            if val > 1.5 {
                touched.push(nb);
                queue.push(nb);
            }
        }
    }
    let h = &mut ctx.args.gen.h;
    for &c in &touched {
        let cand = f64::min(48.0, h[c] as f64 + ctx.bfs_change[c] as f64);
        if cand > h[c] as f64 {
            h[c] = cand as f32;
        }
    }
}

/// Scatters stepping-stone islet chains across wide sounds and coastal splinter islands off headlands.
fn scatter_splinter_islands(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let sites: Vec<usize> = (0..ctx.n).filter(|&c| is_clear_island_site(ctx, c)).collect();
    if sites.is_empty() {
        return;
    }
    let min_span = ctx.span_x.min(ctx.span_y);
    let islet_pow = 0.72 * ctx.island_blob_power + 0.28 * ctx.line_power;
    let medium_pow = 0.65 * ctx.shelf_blob_power + 0.35 * ctx.island_blob_power;
    let mut placed: Vec<(f64, f64)> = Vec::new();

    // 1. 2–3 curving stepping-stone islet chains inside wide sounds & open bays
    let chains = ctx.rng.int(2.0, 3.0) as usize;
    for _ in 0..chains {
        let anchor = sites[ctx.rng.int(0.0, (sites.len() - 1) as f64) as usize];
        let mut x = ctx.cell_x[anchor] as f64;
        let mut y = ctx.cell_y[anchor] as f64;
        let mut ang = ctx.rng.range(0.0, TAU);
        let bend = ctx.rng.range(-0.35, 0.35);
        let hops = ctx.rng.int(3.0, 4.0) as usize;
        for step in 0..hops {
            let c = ctx.find_nearest_cell(x, y, None);
            if is_clear_island_site(ctx, c) {
                let pk = if step == 0 { ctx.rng.range(40.0, 48.0) } else { ctx.rng.range(36.0, 43.0) };
                let pow = if step == 0 { medium_pow } else { islet_pow };
                stamp_splinter(ctx, c, pk, pow);
                placed.push((ctx.cell_x[c] as f64, ctx.cell_y[c] as f64));
            }
            let dist = ctx.rng.range(0.080, 0.130) * min_span;
            ang += bend + ctx.rng.range(-0.20, 0.20);
            x = clamp(x + ang.cos() * dist, 0.12 * ctx.span_x, 0.88 * ctx.span_x);
            y = clamp(y + ang.sin() * dist, 0.12 * ctx.span_y, 0.88 * ctx.span_y);
        }
    }

    // 2. 7–11 well-spaced coastal splinter shards & medium secondary islands
    let splinters = ctx.rng.int(7.0, 11.0) as usize;
    for _ in 0..splinters {
        for _ in 0..16 {
            let c = sites[ctx.rng.int(0.0, (sites.len() - 1) as f64) as usize];
            if !is_clear_island_site(ctx, c) {
                continue;
            }
            let (cx, cy) = (ctx.cell_x[c] as f64, ctx.cell_y[c] as f64);
            if placed.iter().any(|&(px, py)| hypot_or(cx - px, cy - py, 1.0) < 0.080 * min_span) {
                continue;
            }
            let is_med = ctx.rng.next_unit() < 0.42;
            let pk = if is_med { ctx.rng.range(40.0, 48.0) } else { ctx.rng.range(36.0, 44.0) };
            let pow = if is_med { medium_pow } else { islet_pow };
            stamp_splinter(ctx, c, pk, pow);
            placed.push((cx, cy));
            break;
        }
    }
}

/// Post-detail outer rim guard for `shattered`: organic superellipse + FBM abyssal margin that
/// eliminates flat rectangular border clipping while keeping zero border land across all aspects.
pub fn sink_shattered_rim(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let mesh = ctx.mesh;
    for c in 0..ctx.n {
        let (raw_edge, eff_clear) = rim_clearance(ctx, c);
        let x = ctx.cell_x[c] as f64;
        let y = ctx.cell_y[c] as f64;
        let abyss = 2.6 + 1.8 * (0.5 + 0.5 * ctx.detail_noise.fbm(x * 4.2 - 1.7, y * 4.2 + 3.1, 2));
        let h = &mut ctx.args.gen.h;
        if mesh.cell_boundary_flags[c] == 1 || raw_edge < 0.036 {
            h[c] = f64::min(h[c] as f64, abyss) as f32;
        } else if eff_clear < 0.110 {
            let t = smoothstep(0.008, 0.110, eff_clear);
            h[c] = f64::min(h[c] as f64, abyss + (h[c] as f64 - abyss) * t) as f32;
        }
    }
}

/// Runs the full `shattered` continental sculpting, variable-aperture fracturing, and splinter stage.
pub fn sculpt_shattered_landmasses(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    raise_fragment_masses(ctx);
    carve_shattered_seaways(ctx);
    carve_fjords_and_bays(ctx);
    scatter_splinter_islands(ctx);
}
