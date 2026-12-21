//! Live regional and per-settlement GPU cache invalidation helpers for `BakeoffWebGl2GpuEngine`:
//! evicts overlapping `terrain_cache` R32F tiles, disposes/recreates dirty `CityGpuManager`
//! scenes, and rebuilds `WorldGpuCache` + GPU world/overlay buffers cleanly.

use std::sync::Arc;

use fmg_worldgen::bakeoff_world_gpu::WorldGpuCache;

use crate::bakeoff_runtime::{lon_lat_to_mercator, TileKey};

use super::cities::CityGpuManager;
use super::terrain_rtt::TerrainRttGpu;
use super::world_gpu::GpuWorldBuffers;
use super::BakeoffWebGl2GpuEngine;

/// Returns `true` if slippy tile `key`'s Mercator footprint overlaps `[min_nx, min_ny, max_nx, max_ny]`.
#[inline]
pub fn tile_overlaps_merc_bounds(key: TileKey, bounds: [f64; 4]) -> bool {
    let inv = 1.0 / (1u64 << key.z.min(30)) as f64;
    let tx0 = f64::from(key.x) * inv;
    let ty0 = f64::from(key.y) * inv;
    let tx1 = f64::from(key.x + 1) * inv;
    let ty1 = f64::from(key.y + 1) * inv;
    tx1 >= bounds[0] && tx0 <= bounds[2] && ty1 >= bounds[1] && ty0 <= bounds[3]
}

impl BakeoffWebGl2GpuEngine {
    pub(super) fn evict_terrain_tiles_in_merc(&mut self, bounds: [f64; 4]) -> usize {
        let keys: Vec<TileKey> = self
            .terrain_cache
            .keys()
            .into_iter()
            .filter(|&k| tile_overlaps_merc_bounds(k, bounds))
            .collect();
        let evicted = keys.len();
        for k in keys {
            if let Some(tile) = self.terrain_cache.remove(k) {
                self.terrain_tile_bytes = self.terrain_tile_bytes.saturating_sub(tile.gpu_bytes);
                tile.dispose(&self.gl);
            }
        }
        evicted
    }

    /// Evicts overlapping terrain RTT tiles and rebuilds dirty world/overlay/city GPU caches
    /// covering `[min_lon, min_lat, max_lon, max_lat]`.
    pub(super) fn invalidate_region_inner(
        &mut self,
        min_lon: f64,
        min_lat: f64,
        max_lon: f64,
        max_lat: f64,
    ) {
        if self.disposed
            || ![min_lon, min_lat, max_lon, max_lat].iter().all(|v| v.is_finite())
        {
            return;
        }
        let (lo_lon, hi_lon) = (min_lon.min(max_lon), min_lon.max(max_lon));
        let (lo_lat, hi_lat) = (min_lat.min(max_lat), min_lat.max(max_lat));
        let [min_nx, min_ny] = lon_lat_to_mercator(lo_lon, hi_lat);
        let [max_nx, max_ny] = lon_lat_to_mercator(hi_lon, lo_lat);
        self.evict_terrain_tiles_in_merc([min_nx, min_ny, max_nx, max_ny]);
        self.rebuild_attached_gpu_scene(true);
    }

    /// Evicts cached city geometry and overlapping terrain tiles for `settlement_idx`.
    pub(super) fn invalidate_settlement_inner(&mut self, settlement_idx: u32) {
        if self.disposed {
            return;
        }
        let bounds = self.attached.as_ref().and_then(|att| {
            att.slice_cache
                .settlements
                .get(settlement_idx as usize)
                .map(|s| [s.min_nx, s.min_ny, s.max_nx, s.max_ny])
        });
        if let Some(b) = bounds {
            self.evict_terrain_tiles_in_merc(b);
        }
        self.rebuild_attached_gpu_scene(false);
    }

    fn rebuild_attached_gpu_scene(&mut self, rebuild_world_buffers: bool) {
        let Some(att) = self.attached.as_mut() else { return };
        let next_gpu = Arc::new(WorldGpuCache::build_from_cached(
            &att.world,
            &att.slice_cache,
            &att.atlas,
        ));
        if rebuild_world_buffers {
            if let Ok(next_rtt) = TerrainRttGpu::upload(&self.gl, &next_gpu.terrain) {
                let old_rtt = std::mem::replace(&mut att.terrain_rtt, next_rtt);
                old_rtt.dispose(&self.gl);
            }
            if let Ok(next_bufs) = GpuWorldBuffers::upload(&self.gl, &next_gpu.scene, &next_gpu.labels) {
                let old_bufs = std::mem::replace(&mut att.world_bufs, next_bufs);
                old_bufs.dispose(&self.gl);
            }
        }
        if let Ok(next_cities) = CityGpuManager::new(&self.gl) {
            let mut old_cities = std::mem::replace(&mut att.cities, next_cities);
            old_cities.dispose(&self.gl);
        }
        att.world_gpu = next_gpu;
    }
}
