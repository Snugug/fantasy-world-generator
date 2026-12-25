//! A `LoadedWorld`'s tile compilation caches: what they are, building them (early, alongside
//! the last generation stage, or on first need) and reading them.

use super::LoadedWorld;
use crate::core::WorldState;
use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::OnceLock;

/// The four tile compilation caches of a world. They read its mesh, terrain, climate, biomes,
/// water, rivers, volcanoes and each cell's polity: nothing the `routes-economies` stage writes.
pub(super) struct TileCaches {
    terrain: crate::terrain_tile::TerrainTileCache,
    static_vector: crate::vector_tile::StaticVectorTileCache,
    river_polygons: Vec<crate::terrain_tile::PreTriPoly>,
    river_lines: Vec<crate::terrain_tile::PreprojectedRiverLine>,
}

impl TileCaches {
    fn build(state: &WorldState) -> Self {
        let ((terrain, static_vector), (river_polygons, river_lines)) = rayon::join(
            || {
                rayon::join(
                    || crate::terrain_tile::TerrainTileCache::build(state),
                    || crate::vector_tile::StaticVectorTileCache::build(state),
                )
            },
            || {
                rayon::join(
                    || crate::terrain_tile::pre_triangulate_rivers(state),
                    || crate::terrain_tile::preproject_river_lines(state),
                )
            },
        );
        Self { terrain, static_vector, river_polygons, river_lines }
    }
}

/// A world's `TileCaches` being built on the pool from a copy of the world taken before its last
/// stage, while that stage runs on the calling thread.
pub(super) struct EarlyTileCaches {
    built: Receiver<TileCaches>,
}

impl EarlyTileCaches {
    /// Starts the build, or returns `None` where there is no pool to run it (the caches are then
    /// built when first needed).
    pub(super) fn start(state: &WorldState) -> Option<Self> {
        if rayon::current_num_threads() < 2 {
            return None;
        }
        let before_last_stage = state.clone();
        let (send, built) = sync_channel(1);
        rayon::spawn(move || {
            let _ = send.send(TileCaches::build(&before_last_stage));
        });
        Some(Self { built })
    }

    pub(super) fn finish(self) -> Option<TileCaches> {
        self.built.recv().ok()
    }
}

impl LoadedWorld {
    /// Keeps `caches` as this world's tile caches (a cache already built stays).
    pub(super) fn install_tile_caches(&self, caches: TileCaches) {
        let _ = self.terrain_tile.set(caches.terrain);
        let _ = self.static_vector_tiles.set(caches.static_vector);
        let _ = self.pre_tri_rivers.set(caches.river_polygons);
        let _ = self.pre_river_lines.set(caches.river_lines);
    }

    pub(super) fn invalidate_tile_caches(&mut self) {
        self.caches.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.terrain_tile = OnceLock::new();
        self.pre_tri_rivers = OnceLock::new();
        self.pre_river_lines = OnceLock::new();
        self.static_vector_tiles = OnceLock::new();
        self.natural_landmarks = OnceLock::new();
        self.spatial_hit = OnceLock::new();
    }

    /// Builds the 4 resident tile compilation caches concurrently, once: a caller that arrives
    /// while another thread builds them waits for that build.
    pub fn ensure_tile_caches(&self) {
        let _building = self.tile_cache_build.lock().unwrap_or_else(|e| e.into_inner());
        if self.terrain_tile.get().is_some() {
            return;
        }
        self.install_tile_caches(TileCaches::build(&self.state));
    }

    /// Compiles terrain field + 8 static vector layers + river water/bars + river lines in ONE
    /// WASM call, running terrain rasterization and vector clipping concurrently via Rayon.
    /// Binary format (4-byte-aligned LE):
    ///   Header (16B): `[terrain_f32_len: u32, static_bytes: u32, rw_bytes: u32, rl_bytes: u32]`
    ///   Payload: `[terrain f32s][static_bytes][rw_bytes][rl_bytes]`
    pub fn compile_tile_bundle(&self, z: u32, x: u32, y: u32) -> Vec<u8> {
        self.ensure_tile_caches();
        let state = &self.state;
        let terrain_cache = self.terrain_tile.get().expect("terrain tile cache built");
        let static_cache = self.static_vector_tiles.get().expect("static vector cache built");
        let pre_tri_rivers = self.pre_tri_rivers.get().expect("river polygons built");
        let pre_river_lines = self.pre_river_lines.get().expect("river lines built");

        let (terrain, (static_bytes, (rw_bytes, rl_bytes))) = rayon::join(
            || crate::terrain_tile::build_terrain_field_tile(state, terrain_cache, z, x, y),
            || {
                rayon::join(
                    || static_cache.compile_tile_binary(z, x, y),
                    || {
                        rayon::join(
                            || crate::terrain_tile::compile_river_water_tile_binary(pre_tri_rivers, z, x, y),
                            || crate::terrain_tile::compile_river_lines_tile_binary(pre_river_lines, z, x, y),
                        )
                    },
                )
            },
        );

        let total_bytes = 16 + terrain.len() * 4 + static_bytes.len() + rw_bytes.len() + rl_bytes.len();
        let mut out = Vec::with_capacity(total_bytes);
        out.extend_from_slice(&(terrain.len() as u32).to_le_bytes());
        out.extend_from_slice(&(static_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&(rw_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&(rl_bytes.len() as u32).to_le_bytes());
        for &f in &terrain {
            out.extend_from_slice(&f.to_le_bytes());
        }
        out.extend_from_slice(&static_bytes);
        out.extend_from_slice(&rw_bytes);
        out.extend_from_slice(&rl_bytes);
        out
    }

    /// Read-only accessor for the built `TerrainTileCache` (`ensure_tile_caches` initializes it).
    pub fn terrain_tile_cache(&self) -> Option<&crate::terrain_tile::TerrainTileCache> {
        self.terrain_tile.get()
    }

    /// Read-only accessor for the built `StaticVectorTileCache` (`ensure_tile_caches` initializes it).
    pub fn static_vector_tile_cache(&self) -> Option<&crate::vector_tile::StaticVectorTileCache> {
        self.static_vector_tiles.get()
    }

    /// Read-only accessor for pre-triangulated river polygons (`ensure_tile_caches` initializes it).
    pub fn pre_tri_rivers(&self) -> Option<&[crate::terrain_tile::PreTriPoly]> {
        self.pre_tri_rivers.get().map(Vec::as_slice)
    }

    /// Read-only accessor for preprojected river centrelines (`ensure_tile_caches` initializes it).
    pub fn pre_river_lines(&self) -> Option<&[crate::terrain_tile::PreprojectedRiverLine]> {
        self.pre_river_lines.get().map(Vec::as_slice)
    }
}
