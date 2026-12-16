//! Static per-world hydrology indices built once and shared across river evolution,
//! finalization, valley incision, and waterfall detection without rebuilding spatial grids.

use super::water_boundary_index::WaterBoundaryIndex;
use super::water_boundary_queries::build_near_ocean_mask;
use crate::core::{derive_seed, WorldState};
use crate::gen::noise::{create_noise_2d, Noise2D};
use crate::gen::voronoi_geom::find_nearest_cell_in;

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
}

impl HydroStaticData {
    pub fn new(state: &WorldState, downhill: &[i32], hydro_seed: u32) -> Self {
        let meta = &state.meta;
        let n = state.mesh.cell_count as usize;
        let m_per_deg_lat = meta.planet_radius_meters * std::f64::consts::PI / 180.0;
        let bounds = &meta.bounds;
        let mid_lat = (bounds.min_lat + bounds.max_lat) * 0.5;
        let cos_mid = (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.2);
        let width_m = (bounds.max_lon - bounds.min_lon) * m_per_deg_lat * cos_mid;
        let height_m = (bounds.max_lat - bounds.min_lat) * m_per_deg_lat;
        let area_m2 = (width_m * height_m).max(1.0);
        let near_ocean_cell = build_near_ocean_mask(state);
        let noise = |name: &str| create_noise_2d(derive_seed(hydro_seed as f64, name));
        Self {
            avg_cell_spacing_m: (area_m2 / (n.max(1) as f64)).sqrt().max(500.0),
            m_per_deg_lat,
            map_width_km: meta.params.map_width_km.unwrap_or(3200.0),
            erodibility_noise: noise("river:erodibility"),
            belt_noise: noise("river:belt"),
            bank_noise: noise("river:bank"),
            topo_rank: downstream_hops(state, downhill),
            water_boundary: WaterBoundaryIndex::new(state, m_per_deg_lat),
            deep_inland_cell: deep_inland_cells(state, &near_ocean_cell),
            near_ocean_cell,
        }
    }

    #[inline]
    pub fn nearest_cell_seeded(&self, state: &WorldState, lon: f64, lat: f64, last_c: usize) -> usize {
        let hint = if last_c != usize::MAX { last_c } else { 0 };
        find_nearest_cell_in(state.mesh.sites(), &state.mesh, lon, lat, hint as f64)
    }
}

/// Per cell, the downhill steps to water or a sink (cells on a downhill cycle count from where it
/// closes).
fn downstream_hops(state: &WorldState, downhill: &[i32]) -> Vec<u32> {
    let n = state.mesh.cell_count as usize;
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
    topo_rank
}

/// `1` for each cell that, like all its neighbours, is dry land off the map edge, not near the ocean
/// and with only dry land around it.
fn deep_inland_cells(state: &WorldState, near_ocean_cell: &[u8]) -> Vec<u8> {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let n = mesh.cell_count as usize;
    let dry = |c: usize| cells.waterbody_id[c] == -1 && cells.elevation_meters[c] >= 0.0;
    let dry_1ring: Vec<bool> = (0..n)
        .map(|c| {
            dry(c)
                && mesh.cell_boundary_flags[c] == 0
                && near_ocean_cell[c] == 0
                && mesh.neighbors(c as u32).iter().all(|&nb| dry(nb as usize))
        })
        .collect();
    (0..n).map(|c| u8::from(dry_1ring[c] && mesh.neighbors(c as u32).iter().all(|&nb| dry_1ring[nb as usize]))).collect()
}
