//! Static per-world hydrology indices built once and shared across river evolution,
//! finalization, valley incision, and waterfall detection without rebuilding spatial grids.

use super::water_boundary_index::WaterBoundaryIndex;
use super::water_boundary_queries::build_near_ocean_mask;
use crate::core::{derive_seed, WorldState};
use crate::gen::noise::{create_noise_2d, Noise2D};
use crate::gen::voronoi_geom::{find_nearest_cell_in, get_cell_spatial_grid, CellSpatialGrid};
use std::sync::Arc;

/// Immutable spatial & noise indices shared across all `HydroSurface` views of a world.
pub struct HydroStaticData {
    pub avg_cell_spacing_m: f64,
    pub m_per_deg_lat: f64,
    pub map_width_km: f64,
    pub erodibility_noise: Noise2D,
    pub belt_noise: Noise2D,
    pub bank_noise: Noise2D,
    /// Downstream hops to ocean/lake/sink (strictly decreasing downhill on flat filled plains).
    pub topo_rank: Vec<u32>,
    /// Fast spatial index over rendered `landmass_polygons` and lake `polygon_rings`.
    pub water_boundary: WaterBoundaryIndex,
    /// `1` iff Voronoi cell is within 2 graph hops of ocean (`waterbody_id == 0`).
    pub near_ocean_cell: Vec<u8>,
    /// `1` iff Voronoi cell is interior dry land whose entire 2-ring neighborhood is dry land.
    pub deep_inland_cell: Vec<u8>,
    /// Shared Voronoi spatial grid for zero-TLS `find_nearest_cell_in` lookups.
    pub spatial_grid: Arc<CellSpatialGrid>,
    /// Uniform `64x48` spatial seed grid so `nearest_cell` starts O(1) locally instead of walking from cell 0.
    pub cell_grid: Vec<u32>,
    pub grid_cols: usize,
    pub grid_rows: usize,
    pub grid_min_lon: f64,
    pub grid_min_lat: f64,
    pub grid_inv_dx: f64,
    pub grid_inv_dy: f64,
}

impl HydroStaticData {
    pub fn new(state: &WorldState, downhill: &[i32], hydro_seed: u32) -> Self {
        let meta = &state.meta;
        let mesh = &state.mesh;
        let n = mesh.cell_count as usize;
        let m_per_deg_lat = meta.planet_radius_meters * std::f64::consts::PI / 180.0;
        let map_width_km = meta.params.map_width_km.unwrap_or(3200.0);
        let bounds = &meta.bounds;
        let mid_lat = (bounds.min_lat + bounds.max_lat) * 0.5;
        let cos_mid = (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.2);
        let width_m = (bounds.max_lon - bounds.min_lon) * m_per_deg_lat * cos_mid;
        let height_m = (bounds.max_lat - bounds.min_lat) * m_per_deg_lat;
        let area_m2 = (width_m * height_m).max(1.0);
        let avg_cell_spacing_m = (area_m2 / (n.max(1) as f64)).sqrt().max(500.0);

        let mut topo_rank = vec![u32::MAX; n];
        let mut stack: Vec<usize> = Vec::with_capacity(64);
        for c in 0..n {
            if topo_rank[c] != u32::MAX {
                continue;
            }
            stack.clear();
            let mut cur = c;
            let base_rank = loop {
                if topo_rank[cur] != u32::MAX {
                    break topo_rank[cur];
                }
                if state.cells.waterbody_id[cur] != -1 || downhill[cur] < 0 {
                    break 0;
                }
                topo_rank[cur] = u32::MAX - 1;
                stack.push(cur);
                let nxt = downhill[cur] as usize;
                if topo_rank[nxt] == u32::MAX - 1 {
                    break 0;
                }
                cur = nxt;
            };
            let mut r = base_rank;
            while let Some(u) = stack.pop() {
                r = r.saturating_add(1);
                topo_rank[u] = r;
            }
        }

        let erodibility_noise = create_noise_2d(derive_seed(hydro_seed as f64, "river:erodibility"));
        let belt_noise = create_noise_2d(derive_seed(hydro_seed as f64, "river:belt"));
        let bank_noise = create_noise_2d(derive_seed(hydro_seed as f64, "river:bank"));

        let grid_cols = 64usize;
        let grid_rows = 48usize;
        let grid_min_lon = bounds.min_lon;
        let grid_min_lat = bounds.min_lat;
        let grid_inv_dx = grid_cols as f64 / (bounds.max_lon - bounds.min_lon).max(1e-6);
        let grid_inv_dy = grid_rows as f64 / (bounds.max_lat - bounds.min_lat).max(1e-6);
        let mut cell_grid = vec![u32::MAX; grid_cols * grid_rows];
        for c in 0..n {
            let gx = (((mesh.cell_lon[c] as f64 - grid_min_lon) * grid_inv_dx).floor() as isize)
                .clamp(0, (grid_cols - 1) as isize) as usize;
            let gy = (((mesh.cell_lat[c] as f64 - grid_min_lat) * grid_inv_dy).floor() as isize)
                .clamp(0, (grid_rows - 1) as isize) as usize;
            cell_grid[gy * grid_cols + gx] = c as u32;
        }
        let mut last_valid = 0u32;
        for slot in &mut cell_grid {
            if *slot == u32::MAX {
                *slot = last_valid;
            } else {
                last_valid = *slot;
            }
        }

        let water_boundary = WaterBoundaryIndex::new(state, m_per_deg_lat);
        let near_ocean_cell = build_near_ocean_mask(state);
        let cells = &state.cells;
        let mut dry_1ring = vec![0u8; n];
        for c in 0..n {
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            let mut all_dry = cells.waterbody_id[c] == -1
                && cells.elevation_meters[c] >= 0.0
                && mesh.cell_boundary_flags[c] == 0
                && near_ocean_cell[c] == 0;
            if all_dry {
                for i in s..e {
                    let nb = mesh.cell_neighbor_ids[i] as usize;
                    if cells.waterbody_id[nb] != -1 || cells.elevation_meters[nb] < 0.0 {
                        all_dry = false;
                        break;
                    }
                }
            }
            if all_dry {
                dry_1ring[c] = 1;
            }
        }
        let spatial_grid = get_cell_spatial_grid(mesh);
        let mut deep_inland_cell = vec![0u8; n];
        for c in 0..n {
            if dry_1ring[c] == 0 {
                continue;
            }
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            let mut ok = true;
            for i in s..e {
                if dry_1ring[mesh.cell_neighbor_ids[i] as usize] == 0 {
                    ok = false;
                    break;
                }
            }
            if ok {
                deep_inland_cell[c] = 1;
            }
        }

        Self {
            avg_cell_spacing_m,
            m_per_deg_lat,
            map_width_km,
            erodibility_noise,
            belt_noise,
            bank_noise,
            topo_rank,
            water_boundary,
            near_ocean_cell,
            deep_inland_cell,
            spatial_grid,
            cell_grid,
            grid_cols,
            grid_rows,
            grid_min_lon,
            grid_min_lat,
            grid_inv_dx,
            grid_inv_dy,
        }
    }

    #[inline]
    pub fn nearest_cell_seeded(&self, state: &WorldState, lon: f64, lat: f64, last_c: usize) -> usize {
        let hint = if last_c != usize::MAX {
            last_c
        } else {
            let gx = (((lon - self.grid_min_lon) * self.grid_inv_dx).floor() as isize)
                .clamp(0, (self.grid_cols - 1) as isize) as usize;
            let gy = (((lat - self.grid_min_lat) * self.grid_inv_dy).floor() as isize)
                .clamp(0, (self.grid_rows - 1) as isize) as usize;
            self.cell_grid[gy * self.grid_cols + gx] as usize
        };
        find_nearest_cell_in(&self.spatial_grid, &state.mesh, lon, lat, hint as f64)
    }
}
