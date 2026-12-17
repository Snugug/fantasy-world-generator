//! Splits a large forest into tracts: seeds spread by farthest-point sampling grow at once over a
//! cost of ground distance and relief (multi-source Dijkstra, each seed with its own weight), then
//! tracts too small to name merge into the neighbour they share most edges with.

use super::context::LandmarkContext;
use super::neighbors;
use crate::core::haversine_meters;
use crate::js_round;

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

/// `k` seeds: one drawn at random, then each next the cell farthest from all seeds so far.
fn spread_seeds(ctx: &mut LandmarkContext, comp: &[u32], k: usize) -> Vec<u32> {
    let mut seeds = vec![comp[(ctx.rng.next() * comp.len() as f64).floor() as usize]];
    while seeds.len() < k {
        let mut best: Option<(u32, f64)> = None;
        for &c in comp {
            let (cx, cy) = ctx.cell_lon_lat(c as usize);
            let min_d2 = seeds.iter().fold(f64::INFINITY, |m, &s| {
                let (sx, sy) = ctx.cell_lon_lat(s as usize);
                let d2 = (cx - sx) * (cx - sx) + (cy - sy) * (cy - sy);
                if d2 < m { d2 } else { m }
            });
            if best.is_none_or(|(_, b)| min_d2 > b) {
                best = Some((c, min_d2));
            }
        }
        match best {
            Some((c, _)) if !seeds.contains(&c) => seeds.push(c),
            _ => break,
        }
    }
    seeds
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
    let k = f64::max(2.0, js_round(comp.len() as f64 / ctx.target_forest_cells as f64)) as usize;
    let seeds = spread_seeds(ctx, comp, k);
    let weights: Vec<f64> = seeds.iter().map(|_| 0.72 + ctx.rng.next() * 0.65).collect();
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
