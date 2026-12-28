//! Splits a large forest into tracts: seeds spread by farthest-point sampling grow at once over a
//! cost of ground distance and relief (multi-source Dijkstra, each seed with its own weight), then
//! tracts too small to name merge into the neighbour they share most edges with.

use super::context::LandmarkContext;
use super::neighbors;
use crate::core::haversine_meters;

#[derive(Clone, Copy)]
struct Frontier {
    cell: u32,
    seed: usize,
    cost: f64,
}

/// A binary min-heap on cost; equal costs leave in the order its sifts give them.
#[derive(Default)]
struct FrontierHeap(Vec<Frontier>);

impl FrontierHeap {
    fn push(&mut self, item: Frontier) {
        let h = &mut self.0;
        h.push(item);
        let mut i = h.len() - 1;
        while i > 0 {
            let p = (i - 1) >> 1;
            if h[p].cost <= h[i].cost {
                break;
            }
            h.swap(p, i);
            i = p;
        }
    }

    fn pop(&mut self) -> Option<Frontier> {
        let h = &mut self.0;
        let last = h.pop()?;
        if h.is_empty() {
            return Some(last);
        }
        let top = std::mem::replace(&mut h[0], last);
        let (mut i, n) = (0, h.len());
        loop {
            let (l, r) = (i * 2 + 1, i * 2 + 2);
            let mut best = i;
            if l < n && h[l].cost < h[best].cost {
                best = l;
            }
            if r < n && h[r].cost < h[best].cost {
                best = r;
            }
            if best == i {
                return Some(top);
            }
            h.swap(i, best);
            i = best;
        }
    }
}

/// Area-proportional `k`-means++ seeds followed by 2 Lloyd centering passes inside `comp`,
/// avoiding farthest-point sampling's convex-hull bias that lines tracts up along clipped borders.
fn spread_seeds(ctx: &mut LandmarkContext, comp: &[u32], k: usize) -> Vec<u32> {
    let m = comp.len();
    if m == 0 || k == 0 {
        return Vec::new();
    }
    let bflags = &ctx.state.mesh.cell_boundary_flags;
    let mut mid_lat = 0.0;
    for &c in comp {
        mid_lat += ctx.cell_lon_lat(c as usize).1;
    }
    let cos_lat = (mid_lat / m as f64).to_radians().cos().max(0.2);
    let coords: Vec<[f64; 2]> = comp
        .iter()
        .map(|&c| {
            let (lon, lat) = ctx.cell_lon_lat(c as usize);
            [lon * cos_lat, lat]
        })
        .collect();
    let interior_count = comp.iter().filter(|&&c| bflags[c as usize] == 0).count();
    let skip_bnd = interior_count >= k;

    let mut seed_idx: Vec<usize> = Vec::with_capacity(k);
    let first = pick_initial_seed(ctx, comp, bflags, skip_bnd);
    seed_idx.push(first);

    let mut min_d2 = vec![f64::INFINITY; m];
    update_min_d2(&coords, first, &mut min_d2);
    while seed_idx.len() < k {
        let mut total_w = 0.0;
        for i in 0..m {
            if skip_bnd && bflags[comp[i] as usize] == 1 {
                continue;
            }
            total_w += min_d2[i];
        }
        if total_w <= 0.0 {
            break;
        }
        let target = ctx.rng.next_unit() * total_w;
        let mut acc = 0.0;
        let mut chosen = None;
        for i in 0..m {
            if skip_bnd && bflags[comp[i] as usize] == 1 {
                continue;
            }
            acc += min_d2[i];
            if acc >= target && min_d2[i] > 0.0 {
                chosen = Some(i);
                break;
            }
        }
        let Some(next_i) = chosen else { break };
        seed_idx.push(next_i);
        update_min_d2(&coords, next_i, &mut min_d2);
    }
    lloyd_recenter(comp, &coords, bflags, &mut seed_idx);
    seed_idx.into_iter().map(|i| comp[i]).collect()
}

fn pick_initial_seed(ctx: &mut LandmarkContext, comp: &[u32], bflags: &[u8], skip_bnd: bool) -> usize {
    if !skip_bnd {
        return (ctx.rng.next_unit() * comp.len() as f64).floor() as usize;
    }
    let interior: Vec<usize> = (0..comp.len()).filter(|&i| bflags[comp[i] as usize] == 0).collect();
    interior[(ctx.rng.next_unit() * interior.len() as f64).floor() as usize]
}

fn update_min_d2(coords: &[[f64; 2]], si: usize, min_d2: &mut [f64]) {
    let [sx, sy] = coords[si];
    for (i, &[cx, cy]) in coords.iter().enumerate() {
        let d2 = (cx - sx) * (cx - sx) + (cy - sy) * (cy - sy);
        if d2 < min_d2[i] {
            min_d2[i] = d2;
        }
    }
}

/// Runs 2 centroidal Voronoi recentering passes so each forest tract seed sits near the interior
/// centroid of its own region instead of hugging a clipped map frame.
fn lloyd_recenter(comp: &[u32], coords: &[[f64; 2]], bflags: &[u8], seed_idx: &mut [usize]) {
    let k = seed_idx.len();
    if k <= 1 {
        return;
    }
    let m = coords.len();
    let mut owner = vec![0usize; m];
    for _ in 0..2 {
        let mut sum_x = vec![0.0; k];
        let mut sum_y = vec![0.0; k];
        let mut cnt = vec![0usize; k];
        let mut has_int = vec![false; k];
        for i in 0..m {
            let [cx, cy] = coords[i];
            let mut best_s = 0;
            let mut best_d2 = f64::INFINITY;
            for (s, &si) in seed_idx.iter().enumerate() {
                let [sx, sy] = coords[si];
                let d2 = (cx - sx) * (cx - sx) + (cy - sy) * (cy - sy);
                if d2 < best_d2 {
                    best_d2 = d2;
                    best_s = s;
                }
            }
            owner[i] = best_s;
            sum_x[best_s] += cx;
            sum_y[best_s] += cy;
            cnt[best_s] += 1;
            if bflags[comp[i] as usize] == 0 {
                has_int[best_s] = true;
            }
        }
        let mut best_cell = seed_idx.to_vec();
        let mut best_d2 = vec![f64::INFINITY; k];
        for i in 0..m {
            let s = owner[i];
            if cnt[s] == 0 || (has_int[s] && bflags[comp[i] as usize] == 1) {
                continue;
            }
            let mx = sum_x[s] / cnt[s] as f64;
            let my = sum_y[s] / cnt[s] as f64;
            let [cx, cy] = coords[i];
            let d2 = (cx - mx) * (cx - mx) + (cy - my) * (cy - my);
            if d2 < best_d2[s] {
                best_d2[s] = d2;
                best_cell[s] = i;
            }
        }
        seed_idx.copy_from_slice(&best_cell);
    }
}

/// The seed (by index) each cell of `comp` is reached from first, by local index.
fn grow_from_seeds(ctx: &LandmarkContext, comp: &[u32], local: &[Option<usize>], seeds: &[u32], weights: &[f64]) -> Vec<Option<usize>> {
    let state = ctx.state;
    let mut assigned: Vec<Option<usize>> = vec![None; comp.len()];
    let mut best_cost = vec![f64::INFINITY; comp.len()];
    let mut heap = FrontierHeap::default();
    for (si, &sc) in seeds.iter().enumerate() {
        best_cost[local[sc as usize].expect("a seed is in its forest")] = 0.0;
        heap.push(Frontier { cell: sc, seed: si, cost: 0.0 });
    }
    while let Some(cur) = heap.pop() {
        let u = cur.cell as usize;
        let lu = local[u].expect("the frontier stays in its forest");
        if assigned[lu].is_some() {
            continue;
        }
        assigned[lu] = Some(cur.seed);
        let (u_lon, u_lat) = ctx.cell_lon_lat(u);
        let u_elev = state.cells.elevation_meters[u] as f64;
        for &v in neighbors(&state.mesh, u) {
            let Some(lv) = local[v as usize] else { continue };
            if assigned[lv].is_some() {
                continue;
            }
            let (v_lon, v_lat) = ctx.cell_lon_lat(v as usize);
            let dist_km = f64::max(ctx.approx_cell_spacing_km * 0.3, haversine_meters(u_lon, u_lat, v_lon, v_lat, ctx.planet_r) / 1000.0);
            let elev_penalty = 1.0 + 2.5 * ((u_elev - state.cells.elevation_meters[v as usize] as f64).abs() / 250.0);
            let next_cost = cur.cost + dist_km * elev_penalty * weights[cur.seed];
            if next_cost < best_cost[lv] {
                best_cost[lv] = next_cost;
                heap.push(Frontier { cell: v, seed: cur.seed, cost: next_cost });
            }
        }
    }
    assigned
}

/// The tract (still active, other than `tid`) sharing the most edges with tract `tid`.
fn merge_target(ctx: &LandmarkContext, buckets: &[Vec<u32>], tid: usize, tract_of: &[Option<usize>], active: &[bool]) -> Option<usize> {
    let mut border: Vec<(usize, usize)> = Vec::new();
    for &u in &buckets[tid] {
        for nb in neighbors(&ctx.state.mesh, u as usize) {
            let Some(t) = tract_of[*nb as usize] else { continue };
            if t == tid || !active[t] {
                continue;
            }
            match border.iter_mut().find(|(id, _)| *id == t) {
                Some(entry) => entry.1 += 1,
                None => border.push((t, 1)),
            }
        }
    }
    let mut best: Option<(usize, usize)> = None;
    for &(t, n) in &border {
        if best.is_none_or(|(_, b)| n > b) {
            best = Some((t, n));
        }
    }
    best.map(|(t, _)| t)
}

/// Merges tracts too small to name into neighbours until none merges, then keeps those large enough.
fn merge_small_tracts(ctx: &LandmarkContext, mut buckets: Vec<Vec<u32>>, mut tract_of: Vec<Option<usize>>) -> Vec<Vec<u32>> {
    let mut active: Vec<bool> = buckets.iter().map(|b| !b.is_empty()).collect();
    let mut merged_any = true;
    while merged_any && active.iter().filter(|&&a| a).count() > 1 {
        merged_any = false;
        let snapshot: Vec<usize> = (0..buckets.len()).filter(|&t| active[t]).collect();
        for tid in snapshot {
            if !active[tid] || buckets[tid].len() >= ctx.min_forest_cells {
                continue;
            }
            let Some(target) = merge_target(ctx, &buckets, tid, &tract_of, &active) else { continue };
            let moved = std::mem::take(&mut buckets[tid]);
            for &c in &moved {
                tract_of[c as usize] = Some(target);
            }
            buckets[target].extend(moved);
            active[tid] = false;
            merged_any = true;
        }
    }
    buckets.into_iter().zip(active).filter(|(b, a)| *a && b.len() >= ctx.min_forest_cells).map(|(b, _)| b).collect()
}

/// Splits the oversized forest `comp` into tracts of about the target size.
pub(super) fn split_forest(ctx: &mut LandmarkContext, comp: &[u32]) -> Vec<Vec<u32>> {
    // Each cell's index in `comp` (`None` outside it).
    let mut local: Vec<Option<usize>> = vec![None; ctx.state.mesh.cell_count as usize];
    for (i, &c) in comp.iter().enumerate() {
        local[c as usize] = Some(i);
    }
    let k = f64::max(2.0, (comp.len() as f64 / ctx.target_forest_cells as f64).round()) as usize;
    let seeds = spread_seeds(ctx, comp, k);
    let weights: Vec<f64> = seeds.iter().map(|_| 0.72 + ctx.rng.next_unit() * 0.65).collect();
    let assigned = grow_from_seeds(ctx, comp, &local, &seeds, &weights);
    let mut buckets: Vec<Vec<u32>> = vec![Vec::new(); seeds.len()];
    let mut tract_of: Vec<Option<usize>> = vec![None; local.len()];
    for (i, &c) in comp.iter().enumerate() {
        let t = assigned[i].unwrap_or(0);
        buckets[t].push(c);
        if assigned[i].is_some() {
            tract_of[c as usize] = Some(t);
        }
    }
    merge_small_tracts(ctx, buckets, tract_of)
}
