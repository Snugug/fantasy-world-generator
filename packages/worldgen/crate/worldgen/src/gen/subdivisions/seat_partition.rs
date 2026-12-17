//! Part of preserved-provinces.ts and preserved-municipalities.ts: the multi-source least-cost
//! partition both subdivision tiers share — every region grows from its seat cell over the
//! cheapest overland paths, never leaving its parent (a province its polity, a municipality its
//! province).

use super::assign_greedy_tint_indices::biome_mult_table;
use crate::core::{deg_to_rad, MeshGraph, WorldState};
use crate::gen::min_heap::MinHeap;

/// The per-directed-edge base step costs, computed on first use and shared by both partitions.
pub struct EdgeCostCache {
    /// `cachedEdgeCost` (a `Float32Array`; `0` = uncomputed).
    pub cached: Vec<f32>,
    pub cos_lat_arr: Vec<f32>,
    pub cell_static_mult: Vec<f32>,
    pub deg_to_meters: f64,
}

impl EdgeCostCache {
    /// The cache, empty, with each polity-held dry cell's cosLat (engine-independent detCos) and
    /// biome × river multiplier precomputed.
    pub(super) fn new(state: &WorldState, dry_mask: &[u8], deg_to_meters: f64) -> Self {
        let n = dry_mask.len();
        let river_threshold = f64::min(26.0, f64::max(9.5, 13.5 * f64::powf(f64::max(1.0, n as f64) / 4000.0, -0.22)));
        let major_river_flux = river_threshold * 1.5;
        let inv_major_river2 = 1.0 / (major_river_flux * 2.0);
        let biome_mult = biome_mult_table();
        let mut cos_lat_arr = vec![0f32; n];
        let mut cell_static_mult = vec![0f32; n];
        let cells = &state.cells;
        for c in (0..n).filter(|&c| dry_mask[c] == 1 && cells.polity_id[c] > 0) {
            cos_lat_arr[c] = f64::cos(deg_to_rad(state.mesh.cell_lat[c] as f64)) as f32;
            let bm = biome_mult.get(cells.biome_id[c] as usize).copied().unwrap_or(1.0) as f64;
            let flux = cells.runoff_flux[c] as f64;
            let rf = if flux > major_river_flux { f64::min(5.5, 3.2 + (flux - major_river_flux) * inv_major_river2) } else { 1.0 };
            cell_static_mult[c] = (bm * rf) as f32;
        }
        let cached = vec![0f32; state.mesh.cell_neighbor_ids.len()];
        EdgeCostCache { cached, cos_lat_arr, cell_static_mult, deg_to_meters }
    }

    /// The base cost of the step along half-edge `i`, from `cur` (at `elev_from`) to `nb`.
    fn cost(&mut self, mesh: &MeshGraph, elevation_meters: &[f32], i: usize, cur: usize, nb: usize, elev_from: f64) -> f64 {
        let mut base_cost = self.cached[i] as f64;
        if base_cost == 0.0 {
            base_cost = self.base_cost(mesh, elevation_meters, cur, nb, elev_from);
            self.cached[i] = base_cost as f32;
        }
        base_cost
    }

    /// The per-directed-edge base step cost shared by both partitions (unrounded; the caller caches
    /// it as a float32).
    fn base_cost(&self, mesh: &MeshGraph, elevation_meters: &[f32], cur: usize, nb: usize, elev_from: f64) -> f64 {
        let (cos_lat_arr, deg_to_meters) = (&self.cos_lat_arr, self.deg_to_meters);
        let lon_cur = mesh.cell_lon[cur] as f64;
        let lat_cur = mesh.cell_lat[cur] as f64;
        let cos_cur = cos_lat_arr[cur] as f64;
        let d_lat_m = (mesh.cell_lat[nb] as f64 - lat_cur) * deg_to_meters;
        let d_lon_m = (mesh.cell_lon[nb] as f64 - lon_cur) * deg_to_meters * (cos_cur + cos_lat_arr[nb] as f64) * 0.5;
        let step_dist = (d_lon_m * d_lon_m + d_lat_m * d_lat_m).sqrt();
        let elev_to = elevation_meters[nb] as f64;
        let climb = if elev_to >= elev_from { elev_to - elev_from } else { elev_from - elev_to };
        let elev_factor = if elev_to <= 550.0 {
            0.85 + climb / 900.0
        } else if elev_to <= 1300.0 {
            1.15 + (elev_to - 550.0) / 650.0 + climb / 750.0
        } else {
            f64::min(8.0, 3.6 + (elev_to - 1300.0) / 360.0 + climb / 500.0)
        };
        f64::max(1e-3, step_dist * elev_factor * self.cell_static_mult[nb] as f64)
    }
}

/// The search buffers, reused from one partition to the next.
pub struct GrowScratch {
    pub best_cost: Vec<f64>,
    pub heap: MinHeap,
}

/// What a partition grows over: the dry cells outside `pin`ned ones, each region confined to
/// the cells whose `parent_of_cell` is its `parent_of_region`.
pub(super) struct SeatGrowth<'a> {
    pub(super) mesh: &'a MeshGraph,
    pub(super) dry_mask: &'a [u8],
    pub(super) pinned_mask: &'a [u16],
    pub(super) pin: u16,
    pub(super) elevation_meters: &'a [f32],
    pub(super) parent_of_cell: &'a [u16],
    pub(super) parent_of_region: &'a [u16],
}

/// A region's seat: its id, its seat cell (`-1` = none) and its parent's id.
pub(super) struct Seat {
    pub(super) region: u32,
    pub(super) cell: i32,
    pub(super) parent: u32,
}

/// Writes each reachable cell's region into `region_of_cell`: seeds every region at its seat cell
/// (where that is dry, in its parent, unpinned and unclaimed), then grows them all at once by
/// least cost, `step(region, nb, base)` giving the cost of entering `nb`.
pub(super) fn grow_from_seats(
    g: &SeatGrowth<'_>,
    seats: impl Iterator<Item = Seat>,
    (costs, scratch): (&mut EdgeCostCache, &mut GrowScratch),
    region_of_cell: &mut [u16],
    step: impl Fn(u16, usize, f64) -> f64,
) {
    let n = g.dry_mask.len();
    scratch.best_cost.clear();
    scratch.best_cost.resize(n, 1e15);
    let (best_cost, heap) = (&mut scratch.best_cost, &mut scratch.heap);
    let mut owner = vec![0u16; n];
    for seat in seats {
        if seat.cell < 0 {
            continue;
        }
        let sc = seat.cell as usize;
        if g.dry_mask[sc] == 0 || g.parent_of_cell[sc] as u32 != seat.parent || (g.pinned_mask[sc] & g.pin) != 0 || owner[sc] != 0 {
            continue;
        }
        best_cost[sc] = 0.0;
        owner[sc] = seat.region as u16;
        region_of_cell[sc] = seat.region as u16;
        heap.push(sc as u32, 0.0);
    }
    let mesh = g.mesh;
    while heap.size() > 0 {
        let cur_cost = heap.peek_key();
        let cur = heap.pop_id() as usize;
        if cur_cost > best_cost[cur] + 1e-4 {
            continue;
        }
        let region = owner[cur];
        let parent = g.parent_of_region[region as usize];
        if parent == 0 {
            continue;
        }
        let e_cur = g.elevation_meters[cur] as f64;
        let elev_from = if e_cur > 0.0 { e_cur } else { 0.0 };
        for i in mesh.cell_neighbor_offsets[cur] as usize..mesh.cell_neighbor_offsets[cur + 1] as usize {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if g.dry_mask[nb] == 0 || g.parent_of_cell[nb] != parent || (g.pinned_mask[nb] & g.pin) != 0 {
                continue;
            }
            let base_cost = costs.cost(mesh, g.elevation_meters, i, cur, nb, elev_from);
            let next_cost = cur_cost + step(region, nb, base_cost);
            if next_cost < best_cost[nb] {
                best_cost[nb] = next_cost;
                owner[nb] = region;
                region_of_cell[nb] = region;
                heap.push(nb as u32, next_cost);
            }
        }
    }
}
