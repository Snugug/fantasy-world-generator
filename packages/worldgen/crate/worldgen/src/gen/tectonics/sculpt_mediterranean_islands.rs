//! Major islands, curving island chains, and post-detail margin guards
//! for the `mediterranean` / `inland-sea` tectonic regime (#60).

use super::build_warp_grid::clamp;
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::mediterranean_plan::{IslandChainSpec, IslandSpec, MediterraneanPlan};
use rustc_hash::FxHashSet;

/// Builds a guard mask (`1`) covering existing mainland/peninsula land, its 1-ring coastal moat,
/// map boundary cells, and protected strait throats so sculpted islands stay crisp and navigable.
fn build_island_guard_mask(ctx: &TectonicTopologyFindNearestCell<'_, '_>) -> Vec<u8> {
    let n = ctx.n;
    let mut guard = vec![0u8; n];
    for c in 0..n {
        if ctx.mesh.cell_boundary_flags[c] == 1 || (ctx.args.gen.h[c] as f64) >= 18.0 {
            guard[c] = 1;
            let s = ctx.mesh.cell_neighbor_offsets[c] as usize;
            let e = ctx.mesh.cell_neighbor_offsets[c + 1] as usize;
            for &nb in &ctx.mesh.cell_neighbor_ids[s..e] {
                guard[nb as usize] = 1;
            }
        }
    }
    if let Some(sb) = &ctx.continents_strait_block {
        for c in 0..n {
            if sb[c] != 0 {
                guard[c] = 1;
            }
        }
    }
    guard
}

/// True when cell `c` sits in unguarded open sea water inside the map interior.
fn is_clear_basin_water(ctx: &TectonicTopologyFindNearestCell<'_, '_>, guard: &[u8], c: usize) -> bool {
    let u = ctx.cell_u[c] as f64;
    let v = ctx.cell_v[c] as f64;
    (0.08..=0.92).contains(&u)
        && (0.08..=0.92).contains(&v)
        && guard[c] == 0
        && (ctx.args.gen.h[c] as f64) < 15.5
}

/// Collects clear basin water cells for fallback anchoring when a planned island site lands on a cape.
fn clear_basin_water_pool(ctx: &TectonicTopologyFindNearestCell<'_, '_>, guard: &[u8]) -> Vec<usize> {
    (0..ctx.n).filter(|&c| is_clear_basin_water(ctx, guard, c)).collect()
}

/// Finds the clear water cell nearest to `(tx, ty)` if any clear water cell exists within `max_r`.
fn nearest_clear_water(ctx: &TectonicTopologyFindNearestCell<'_, '_>, pool: &[usize], tx: f64, ty: f64, max_r: f64) -> Option<usize> {
    let mut best = None;
    let mut best_d2 = max_r * max_r;
    for &c in pool {
        let dx = ctx.cell_x[c] as f64 - tx;
        let dy = ctx.cell_y[c] as f64 - ty;
        let d2 = dx * dx + dy * dy;
        if d2 < best_d2 {
            best_d2 = d2;
            best = Some(c);
        }
    }
    best
}

/// Non-fusing Voronoi-BFS island sculptor: decays with `pow` and stops cleanly at `guard`
/// cells so islands never merge into mainland coasts or clog strait channels.
fn sculpt_crisp_island_hill(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    guard: &[u8],
    start: usize,
    peak: f64,
    pow: f64,
    max_hops: u8,
) -> Vec<usize> {
    if guard[start] != 0 {
        return Vec::new();
    }
    let id = ctx.next_bfs_id();
    ctx.bfs_stamp[start] = id;
    ctx.bfs_change[start] = peak as f32;
    let salt_x = (id & 63) as f64 * 1.31;
    let salt_y = (id & 63) as f64 * 1.17;
    let mut queue = vec![(start, 0u8)];
    let mut head = 0;

    while head < queue.len() {
        let (q, hop) = queue[head];
        head += 1;
        if hop >= max_hops {
            continue;
        }
        let cur = ctx.bfs_change[q] as f64;
        let next_base = cur.powf(pow);
        let s = ctx.mesh.cell_neighbor_offsets[q] as usize;
        let e = ctx.mesh.cell_neighbor_offsets[q + 1] as usize;
        for i in s..e {
            let nb = ctx.mesh.cell_neighbor_ids[i] as usize;
            if ctx.bfs_stamp[nb] == id || guard[nb] != 0 {
                continue;
            }
            ctx.bfs_stamp[nb] = id;
            let cx = ctx.cell_x[nb] as f64;
            let cy = ctx.cell_y[nb] as f64;
            let bias = 1.0 + 0.08 * ctx.detail_noise.fbm(cx * 5.2 + salt_x, cy * 5.2 - salt_y, 2);
            let val = next_base * (0.88 + ctx.rng.next_unit() * 0.24) * bias;
            ctx.bfs_change[nb] = val as f32;
            if val > 6.0 {
                queue.push((nb, hop + 1));
            }
        }
    }
    let mut raised = Vec::new();
    for &(c, _) in &queue {
        let target = 5.5 + ctx.bfs_change[c] as f64;
        if target > ctx.args.gen.h[c] as f64 {
            ctx.args.gen.h[c] = clamp(target, 0.0, 74.0) as f32;
        }
        if (ctx.args.gen.h[c] as f64) >= 19.0 {
            raised.push(c);
        }
    }
    raised
}

/// Marks a newly stamped island's cells + 1-ring water moat in `guard` so nearby islands stay distinct.
fn mark_island_moat(ctx: &TectonicTopologyFindNearestCell<'_, '_>, guard: &mut [u8], cells: &[usize]) {
    for &c in cells {
        guard[c] = 1;
        let s = ctx.mesh.cell_neighbor_offsets[c] as usize;
        let e = ctx.mesh.cell_neighbor_offsets[c + 1] as usize;
        for &nb in &ctx.mesh.cell_neighbor_ids[s..e] {
            guard[nb as usize] = 1;
        }
    }
}

/// Sculpts one major Mediterranean island (Sicily / Sardinia / Crete / Cyprus scale) using a short
/// 2–3 node elongated ridge spine bounded cleanly by `guard`.
fn stamp_major_island(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, guard: &mut [u8], pool: &[usize], spec: &IslandSpec) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let min_span = sx.min(sy);
    let Some(center) = nearest_clear_water(ctx, pool, spec.cx * sx, spec.cy * sy, 0.28 * min_span) else {
        return;
    };
    let cx = ctx.cell_x[center] as f64;
    let cy = ctx.cell_y[center] as f64;
    let half_l = spec.length * 0.52 * min_span;
    let dx = spec.angle.cos() * half_l;
    let dy = spec.angle.sin() * half_l;
    let a = ctx.find_nearest_cell(clamp(cx - dx, 0.10 * sx, 0.90 * sx), clamp(cy - dy, 0.10 * sy, 0.90 * sy), None);
    let b = ctx.find_nearest_cell(clamp(cx + dx, 0.10 * sx, 0.90 * sx), clamp(cy + dy, 0.10 * sy, 0.90 * sy), None);

    let main_pow = 0.942_f64.powf(ctx.hop_scale);
    let tip_pow = 0.922_f64.powf(ctx.hop_scale);
    let max_h = (5.0 / ctx.hop_scale).round().clamp(3.0, 10.0) as u8;
    let peak = spec.peak + 15.0;
    let mut raised = sculpt_crisp_island_hill(ctx, guard, center, peak, main_pow, max_h);
    if a != center && guard[a] == 0 {
        raised.extend(sculpt_crisp_island_hill(ctx, guard, a, peak * 0.86, tip_pow, max_h.saturating_sub(1)));
    }
    if b != center && b != a && guard[b] == 0 {
        raised.extend(sculpt_crisp_island_hill(ctx, guard, b, peak * 0.84, tip_pow, max_h.saturating_sub(1)));
    }
    mark_island_moat(ctx, guard, &raised);
}

/// Sculpts one curving Aegean / Balearic / Barrier island chain of 3–6 varied multi-cell islands.
fn stamp_basin_island_chain(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, guard: &mut [u8], pool: &[usize], spec: &IslandChainSpec) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let min_span = sx.min(sy);
    let Some(anchor) = nearest_clear_water(ctx, pool, spec.start[0] * sx, spec.start[1] * sy, 0.30 * min_span) else {
        return;
    };
    let islet_pow = 0.925_f64.powf(ctx.hop_scale);
    let lead_pow = 0.938_f64.powf(ctx.hop_scale);
    let max_h = (3.5 / ctx.hop_scale).round().clamp(2.0, 8.0) as u8;
    let mut x = ctx.cell_x[anchor] as f64;
    let mut y = ctx.cell_y[anchor] as f64;
    let mut angle = spec.angle;

    for step in 0..spec.count {
        let c = ctx.find_nearest_cell(x, y, None);
        if is_clear_basin_water(ctx, guard, c) {
            let is_lead = step == 0 || step == 2 || step == 4;
            let peak = if is_lead { ctx.rng.range(50.0, 58.0) } else { ctx.rng.range(45.0, 53.0) };
            let pow = if is_lead { lead_pow } else { islet_pow };
            let raised = sculpt_crisp_island_hill(ctx, guard, c, peak, pow, if is_lead { max_h } else { max_h.max(2) });
            mark_island_moat(ctx, guard, &raised);
        } else {
            angle += 0.55;
        }
        let hop = spec.step_frac * ctx.rng.range(1.05, 1.40) * min_span;
        angle += spec.curve + ctx.rng.range(-0.14, 0.14);
        x = clamp(x + angle.cos() * hop, 0.11 * sx, 0.89 * sx);
        y = clamp(y + angle.sin() * hop, 0.11 * sy, 0.89 * sy);
    }
}

/// Populates the Mediterranean sea with non-fusing major islands and curving island chains.
pub(super) fn sculpt_mediterranean_islands(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, plan: &MediterraneanPlan) {
    let mut guard = build_island_guard_mask(ctx);
    for spec in &plan.major_islands {
        let pool = clear_basin_water_pool(ctx, &guard);
        if pool.is_empty() {
            break;
        }
        stamp_major_island(ctx, &mut guard, &pool, spec);
    }
    for chain in &plan.island_chains {
        let fresh_pool = clear_basin_water_pool(ctx, &guard);
        if fresh_pool.is_empty() {
            break;
        }
        stamp_basin_island_chain(ctx, &mut guard, &fresh_pool, chain);
    }
}

/// True if boundary cell `c` lies near any planned oceanic strait mouth.
fn near_strait_mouth(ctx: &TectonicTopologyFindNearestCell<'_, '_>, plan: &MediterraneanPlan, c: usize) -> bool {
    let u = ctx.cell_u[c] as f64;
    let v = ctx.cell_v[c] as f64;
    plan.straits.iter().any(|st| {
        let r = st.outer_gulf_radius * 1.35 + st.half_width + 0.04;
        crate::math::len2(u - st.mouth_u, v - st.mouth_v) < r
    })
}

/// Ensures each strait has at least one guaranteed below-sea-level map-boundary cell linked to its spine.
fn ensure_strait_reaches_boundary(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, plan: &MediterraneanPlan) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let boundary_cells: Vec<usize> = (0..ctx.n).filter(|&c| ctx.mesh.cell_boundary_flags[c] == 1).collect();
    if boundary_cells.is_empty() {
        return;
    }
    let mut used = FxHashSet::default();
    for st in &plan.straits {
        let b_cell = ctx.find_nearest_cell(st.mouth_u * sx, st.mouth_v * sy, Some(&boundary_cells));
        let wp1 = st.waypoints.get(1).copied().unwrap_or([st.mouth_u, st.mouth_v]);
        let target = ctx.find_nearest_cell(wp1[0] * sx, wp1[1] * sy, None);
        let spine = ctx.walk_spine(b_cell, target, &mut used, false, None);
        for &c in &spine {
            ctx.args.gen.h[c] = f64::min(ctx.args.gen.h[c] as f64, 7.5) as f32;
            ctx.args.gen.strait_channel_cells.push(c);
        }
    }
}

/// Raises disconnected inland water pockets (outside the dominant sea component) into organic
/// coastal lowland so stray hinterland depressions never fragment the sea or confuse ocean flood-fill.
fn fill_detached_inland_puddles(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let n = ctx.n;
    let mut comp = vec![-1i32; n];
    let (mut best_id, mut best_sz, mut next_id) = (-1i32, 0usize, 0i32);
    for c in 0..n {
        if (ctx.args.gen.h[c] as f64) >= 20.0 || comp[c] != -1 {
            continue;
        }
        let cid = next_id;
        next_id += 1;
        let mut q = vec![c];
        comp[c] = cid;
        let mut head = 0;
        while head < q.len() {
            let u = q[head];
            head += 1;
            let s = ctx.mesh.cell_neighbor_offsets[u] as usize;
            let e = ctx.mesh.cell_neighbor_offsets[u + 1] as usize;
            for &nb in &ctx.mesh.cell_neighbor_ids[s..e] {
                let nb = nb as usize;
                if comp[nb] == -1 && (ctx.args.gen.h[nb] as f64) < 20.0 {
                    comp[nb] = cid;
                    q.push(nb);
                }
            }
        }
        if q.len() > best_sz {
            best_sz = q.len();
            best_id = cid;
        }
    }
    if best_id < 0 {
        return;
    }
    for (c, &cid) in comp.iter().enumerate() {
        if cid >= 0 && cid != best_id {
            let cx = ctx.cell_x[c] as f64;
            let cy = ctx.cell_y[c] as f64;
            let bump = ctx.detail_noise.fbm(cx * 7.5 + 1.3, cy * 7.5 - 2.1, 2).max(0.0) * 2.4;
            ctx.args.gen.h[c] = (22.2 + bump) as f32;
        }
    }
}

/// Post-detail margin guard for `mediterranean` / `inland-sea`:
/// - For `LandlockedGreatSea` (zero straits), keeps every map boundary cell solidly above sea
///   level so `flood_fill_ocean` assigns `waterbody_id = 0` cleanly to the enclosed central sea.
/// - For open-strait archetypes, guarantees strait mouth continuity to the map edge while
///   shielding far-away framing continental edges against stray 1-cell border water pinholes.
pub fn guard_mediterranean_margins(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let Some(plan) = ctx.mediterranean_plan.clone() else {
        return;
    };
    let n = ctx.n;
    if plan.straits.is_empty() {
        for c in 0..n {
            if ctx.mesh.cell_boundary_flags[c] == 1 {
                let cx = ctx.cell_x[c] as f64;
                let cy = ctx.cell_y[c] as f64;
                let organic = (ctx.detail_noise.fbm(cx * 5.2 + 1.1, cy * 5.2 - 2.3, 2) * 0.5 + 0.5) * 1.4;
                let floor = 22.0 + organic;
                ctx.args.gen.h[c] = f64::max(ctx.args.gen.h[c] as f64, floor) as f32;
                ctx.args.gen.island_land_cells.push(c);
            }
        }
        fill_detached_inland_puddles(ctx);
        return;
    }

    ensure_strait_reaches_boundary(ctx, &plan);
    for c in 0..n {
        if ctx.mesh.cell_boundary_flags[c] == 1 && !near_strait_mouth(ctx, &plan, c) {
            if (ctx.args.gen.h[c] as f64) < 21.8 {
                let cx = ctx.cell_x[c] as f64;
                let cy = ctx.cell_y[c] as f64;
                let organic = (ctx.detail_noise.fbm(cx * 5.2 + 1.1, cy * 5.2 - 2.3, 2) * 0.5 + 0.5) * 1.4;
                ctx.args.gen.h[c] = (21.6 + organic) as f32;
            }
            ctx.args.gen.island_land_cells.push(c);
        }
    }
    fill_detached_inland_puddles(ctx);
}
