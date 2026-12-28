//! Crooked tapering fjords/rias and asymmetric drowned coastal embayments for `shattered` (#59).

use super::build_warp_grid::{clamp, smoothstep};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::regime_plate_layouts::hypot_or;
use rustc_hash::FxHashSet;

/// Collects coastal land cells (adjacent to ocean) well inside the map frame.
fn coastal_land_cells(ctx: &TectonicTopologyFindNearestCell<'_, '_>) -> Vec<usize> {
    let mesh = ctx.mesh;
    let mut out = Vec::new();
    for c in 0..ctx.n {
        if (ctx.args.gen.h[c] as f64) < 20.5 {
            continue;
        }
        let (u, v) = (ctx.cell_u[c] as f64, ctx.cell_v[c] as f64);
        if u < 0.12 || u > 0.88 || v < 0.12 || v > 0.88 {
            continue;
        }
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        if mesh.cell_neighbor_ids[s..e].iter().any(|&nb| (ctx.args.gen.h[nb as usize] as f64) < 19.0) {
            out.push(c);
        }
    }
    out
}

/// Carves one crooked tapering fjord/ria inlet biting inward along `spine`.
fn depress_fjord_spine(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, spine: &[usize], salt: f64) {
    if spine.len() < 3 {
        return;
    }
    let min_span = ctx.span_x.min(ctx.span_y);
    let base_mouth = ctx.rng.range(0.034, 0.060) * min_span;
    let tip_w = ctx.rng.range(0.011, 0.020) * min_span;
    let mesh = ctx.mesh;
    let id = ctx.next_bfs_id();
    let mut queue: Vec<(usize, usize)> = Vec::new();
    for (i, &c) in spine.iter().enumerate() {
        if ctx.bfs_stamp[c] == id {
            continue;
        }
        ctx.bfs_stamp[c] = id;
        queue.push((c, i));
    }
    let mut q_idx = 0;
    while q_idx < queue.len() {
        let (u, seg_i) = queue[q_idx];
        q_idx += 1;
        let t_along = seg_i as f64 / (spine.len() - 1).max(1) as f64;
        let anchor = spine[seg_i];
        let rad = base_mouth * (1.0 - t_along) + tip_w * t_along;
        let x = ctx.cell_x[u] as f64;
        let y = ctx.cell_y[u] as f64;
        let d = hypot_or(x - ctx.cell_x[anchor] as f64, y - ctx.cell_y[anchor] as f64, 0.0);
        let warp = 1.0 + 0.44 * ctx.detail_noise.fbm(x * 7.2 + salt, y * 7.2 - salt, 2);
        let eff_r = rad * clamp(warp, 0.52, 1.58);
        if d <= eff_r {
            let cut = smoothstep(eff_r, eff_r * 0.14, d);
            let target = 9.0 + 4.5 * t_along;
            let cur = ctx.args.gen.h[u] as f64;
            ctx.args.gen.h[u] = (cur * (1.0 - cut) + f64::min(cur, target) * cut) as f32;
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for &nb in &mesh.cell_neighbor_ids[s..e] {
                let nb = nb as usize;
                if ctx.bfs_stamp[nb] != id {
                    ctx.bfs_stamp[nb] = id;
                    queue.push((nb, seg_i));
                }
            }
        }
    }
}

/// Carves 5–8 asymmetric drowned coastal embayments chewing irregularly into shorelines.
fn carve_coastal_bays(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, coast: &[usize]) {
    let min_span = ctx.span_x.min(ctx.span_y);
    let bay_count = ctx.rng.int(5.0, 8.0) as usize;
    for bi in 0..bay_count {
        let c = coast[ctx.rng.int(0.0, (coast.len() - 1) as f64) as usize];
        let (bx, by) = (ctx.cell_x[c] as f64, ctx.cell_y[c] as f64);
        let rad = ctx.rng.range(0.050, 0.105) * min_span;
        let salt = bi as f64 * 4.3 + 5.7;
        for cell in 0..ctx.n {
            let cur = ctx.args.gen.h[cell] as f64;
            if cur < 14.0 {
                continue;
            }
            let x = ctx.cell_x[cell] as f64;
            let y = ctx.cell_y[cell] as f64;
            let dist = hypot_or(x - bx, y - by, 0.0);
            let warp = 0.032 * min_span * ctx.detail_noise.fbm(x * 6.5 + salt, y * 6.5 - salt, 3);
            if dist + warp < rad {
                let cut = smoothstep(rad, rad * 0.14, dist + warp);
                ctx.args.gen.h[cell] = (cur * (1.0 - cut) + f64::min(cur, 10.0) * cut) as f32;
            }
        }
    }
}

/// Carves crooked tapering fjords/rias and asymmetric drowned coastal bays into the fragments.
pub(super) fn carve_fjords_and_bays(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let coast = coastal_land_cells(ctx);
    if coast.is_empty() {
        return;
    }
    let min_span = ctx.span_x.min(ctx.span_y);
    let fjord_count = ctx.rng.int(6.0, 9.0) as usize;
    let mut picked: Vec<(f64, f64)> = Vec::new();
    for fi in 0..fjord_count {
        let mut chosen = None;
        for _ in 0..16 {
            let c = coast[ctx.rng.int(0.0, (coast.len() - 1) as f64) as usize];
            let (cx, cy) = (ctx.cell_x[c] as f64, ctx.cell_y[c] as f64);
            if picked.iter().all(|&(px, py)| hypot_or(cx - px, cy - py, 1.0) > 0.14 * min_span) {
                chosen = Some(c);
                picked.push((cx, cy));
                break;
            }
        }
        let Some(mouth) = chosen else { continue };
        let pid = ctx.args.cells.plate_id[mouth] as usize;
        if pid == 0 {
            continue;
        }
        let (pcx, pcy) = (ctx.plates[pid - 1].cx, ctx.plates[pid - 1].cy);
        let (mx, my) = (ctx.cell_x[mouth] as f64, ctx.cell_y[mouth] as f64);
        let (dx, dy) = (pcx - mx, pcy - my);
        let d = hypot_or(dx, dy, 1.0);
        let reach = ctx.rng.range(0.095, 0.185) * min_span;
        let skew = ctx.rng.range(-0.58, 0.58);
        let dir_x = (dx / d) * skew.cos() - (dy / d) * skew.sin();
        let dir_y = (dx / d) * skew.sin() + (dy / d) * skew.cos();
        let head = ctx.find_nearest_cell(
            clamp(mx + dir_x * reach, 0.12 * ctx.span_x, 0.88 * ctx.span_x),
            clamp(my + dir_y * reach, 0.12 * ctx.span_y, 0.88 * ctx.span_y),
            None,
        );
        let mut used = FxHashSet::default();
        let spine = ctx.walk_spine(mouth, head, &mut used, true, None);
        depress_fjord_spine(ctx, &spine, fi as f64 * 2.9 + 1.1);
    }
    carve_coastal_bays(ctx, &coast);
}
