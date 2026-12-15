//! Resident `LoadedWorld` handle kept in WASM memory across terrain tiling, vector tile
//! compilation, Markov naming, city/rural-site synthesis, and in-place transport completion.

use crate::core::WorldState;
use crate::gen::biomes::generate_biomes;
use crate::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use crate::gen::polities::generate_settlements_and_polities::generate_settlements_and_polities;
use crate::gen::routes::GenerateRoutesOpts;
use crate::gen::settlement_ontology::rebuild_transport_networks::{
    complete_transport_networks, generate_routes_and_economies,
};
use crate::gen::topology::generate_topology::generate_topology;
use crate::gen::world::remap_world_geometry::initial_world_state;
use crate::pipeline::{generate_world, GenerateWorldParams};
use fmg_js::jsb;
use serde::{Deserialize, Serialize};

fn decode<T: for<'de> Deserialize<'de>>(bytes: &[u8], what: &str) -> Result<T, String> {
    jsb::from_bytes(bytes).map_err(|e| format!("{what}: decode: {e}"))
}

fn encode<T: Serialize>(value: &T, what: &str) -> Result<Vec<u8>, String> {
    jsb::to_bytes(value).map_err(|e| format!("{what}: encode: {e}"))
}

/// A decoded or freshly generated world kept in WASM memory for repeated terrain & vector tile
/// compilation, per-settlement city synthesis, and in-place transport completion without re-encoding.
pub struct LoadedWorld {
    pub state: WorldState,
    caches: crate::gen::city::CityCaches,
    terrain_tile: Option<crate::terrain_tile::TerrainTileCache>,
    pre_tri_rivers: Option<Vec<crate::terrain_tile::PreTriPoly>>,
    pre_river_lines: Option<Vec<crate::terrain_tile::PreprojectedRiverLine>>,
    static_vector_tiles: Option<crate::vector_tile::StaticVectorTileCache>,
}

impl LoadedWorld {
    fn from_state(state: WorldState) -> Self {
        Self {
            state,
            caches: crate::gen::city::CityCaches::new(),
            terrain_tile: None,
            pre_tri_rivers: None,
            pre_river_lines: None,
            static_vector_tiles: None,
        }
    }

    pub fn from_jsb(bytes: &[u8]) -> Result<Self, String> {
        Ok(Self::from_state(decode(bytes, "world")?))
    }

    pub fn generate_jsb(
        params: &[u8],
        stop_before_transport: bool,
        progress: &mut dyn FnMut(usize, bool),
    ) -> Result<Self, String> {
        let params: GenerateWorldParams = decode(params, "generateWorld options")?;
        Ok(Self::from_state(generate_world(&params, stop_before_transport, progress)))
    }

    /// Runs stage 0 (`mesh`, single-threaded) so JS can overlap Rayon worker pool boot with mesh generation.
    pub fn generate_mesh_jsb(params: &[u8]) -> Result<Self, String> {
        let params: GenerateWorldParams = decode(params, "generateWorld options")?;
        Ok(Self::from_state(initial_world_state(params.world_seed as f64, &params.overrides())))
    }

    /// Runs stages 1..=5 (`topology` through `routes-economies`) on a world created by `generate_mesh_jsb`.
    pub fn finish_generate(&mut self, stop_before_transport: bool, progress: &mut dyn FnMut(usize, bool)) {
        let stages: [fn(&mut WorldState); 4] = [
            generate_topology,
            generate_climate_and_hydrology,
            generate_biomes,
            generate_settlements_and_polities,
        ];
        for (i, run) in stages.iter().enumerate() {
            progress(i + 1, false);
            run(&mut self.state);
            progress(i + 1, true);
        }
        progress(5, false);
        generate_routes_and_economies(&mut self.state, GenerateRoutesOpts { transport: Some(!stop_before_transport) });
        progress(5, true);
        self.invalidate_tile_caches();
    }

    fn invalidate_tile_caches(&mut self) {
        self.terrain_tile = None;
        self.pre_tri_rivers = None;
        self.pre_river_lines = None;
        self.static_vector_tiles = None;
    }

    pub fn to_jsb(&self) -> Result<Vec<u8>, String> {
        encode(&self.state, "world")
    }

    /// Encodes `WorldState` WITHOUT the heavy vector arrays (`landmassPolygons`,
    /// `rivers[i].waterPolygons`, `rivers[i].channels`) that are compiled directly inside Rust
    /// during initial tiling, deferring their JS decode until after first paint.
    /// Reuses `WorldState::serialize` via temporary `mem::take` + restore (zero extra WASM bloat).
    pub fn encode_world_light_jsb(&mut self) -> Result<Vec<u8>, String> {
        let landmass = std::mem::take(&mut self.state.landmass_polygons);
        let mut river_heavy = Vec::with_capacity(self.state.rivers.len());
        for r in &mut self.state.rivers {
            river_heavy.push((std::mem::take(&mut r.water_polygons), std::mem::take(&mut r.channels)));
        }
        let encoded = encode(&self.state, "world light");
        self.state.landmass_polygons = landmass;
        for (r, (wp, ch)) in self.state.rivers.iter_mut().zip(river_heavy) {
            r.water_polygons = wp;
            r.channels = ch;
        }
        encoded
    }

    /// Returns `[total_river_channels, total_river_water_polygons]` so JS content fingerprints
    /// stay bit-identical before and after deferred heavy-geometry hydration.
    pub fn deferred_river_counts(&self) -> Vec<u32> {
        let mut channels = 0u32;
        let mut polys = 0u32;
        for r in &self.state.rivers {
            if let Some(ch) = &r.channels {
                channels = channels.saturating_add(ch.len() as u32);
            }
            if let Some(wp) = &r.water_polygons {
                polys = polys.saturating_add(wp.len() as u32);
            }
        }
        vec![channels, polys]
    }

    /// Encodes only the heavy vector geometry omitted by `encode_world_light_jsb` as a compact
    /// `[landmassPolygons, [[waterPolygons, channels], ...]]` JSB payload for post-first-paint hydration.
    pub fn encode_heavy_geometry_jsb(&self) -> Result<Vec<u8>, String> {
        let rivers: Vec<_> = self
            .state
            .rivers
            .iter()
            .map(|r| (r.water_polygons.as_deref(), r.channels.as_deref()))
            .collect();
        encode(&(&self.state.landmass_polygons, rivers), "world heavy geometry")
    }

    /// Builds all 4 resident tile compilation caches concurrently on first tile request.
    pub fn ensure_tile_caches(&mut self) {
        let need_terrain = self.terrain_tile.is_none();
        let need_static = self.static_vector_tiles.is_none();
        let need_rw = self.pre_tri_rivers.is_none();
        let need_rl = self.pre_river_lines.is_none();
        if !need_terrain && !need_static && !need_rw && !need_rl {
            return;
        }
        let state = &self.state;
        #[cfg(feature = "parallel")]
        let (t_new, (sv_new, (rw_new, rl_new))) = rayon::join(
            || need_terrain.then(|| crate::terrain_tile::TerrainTileCache::build(state)),
            || {
                rayon::join(
                    || need_static.then(|| crate::vector_tile::StaticVectorTileCache::build(state)),
                    || {
                        rayon::join(
                            || need_rw.then(|| crate::terrain_tile::pre_triangulate_rivers(state)),
                            || need_rl.then(|| crate::terrain_tile::preproject_river_lines(state)),
                        )
                    },
                )
            },
        );
        #[cfg(not(feature = "parallel"))]
        let (t_new, (sv_new, (rw_new, rl_new))) = (
            need_terrain.then(|| crate::terrain_tile::TerrainTileCache::build(state)),
            (
                need_static.then(|| crate::vector_tile::StaticVectorTileCache::build(state)),
                (
                    need_rw.then(|| crate::terrain_tile::pre_triangulate_rivers(state)),
                    need_rl.then(|| crate::terrain_tile::preproject_river_lines(state)),
                ),
            ),
        );
        if let Some(v) = t_new {
            self.terrain_tile = Some(v);
        }
        if let Some(v) = sv_new {
            self.static_vector_tiles = Some(v);
        }
        if let Some(v) = rw_new {
            self.pre_tri_rivers = Some(v);
        }
        if let Some(v) = rl_new {
            self.pre_river_lines = Some(v);
        }
    }

    /// Compiles terrain field + 8 static vector layers + river water/bars + river lines in ONE
    /// WASM call, running terrain rasterization and vector clipping concurrently via Rayon.
    /// Binary format (4-byte-aligned LE):
    ///   Header (16B): `[terrain_f32_len: u32, static_bytes: u32, rw_bytes: u32, rl_bytes: u32]`
    ///   Payload: `[terrain f32s][static_bytes][rw_bytes][rl_bytes]`
    pub fn compile_tile_bundle(&mut self, z: u32, x: u32, y: u32) -> Vec<u8> {
        self.ensure_tile_caches();
        let state = &self.state;
        let terrain_cache = self.terrain_tile.as_mut().unwrap();
        let static_cache = self.static_vector_tiles.as_ref().unwrap();
        let pre_tri_rivers = self.pre_tri_rivers.as_ref().unwrap();
        let pre_river_lines = self.pre_river_lines.as_ref().unwrap();

        #[cfg(feature = "parallel")]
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
        #[cfg(not(feature = "parallel"))]
        let (terrain, (static_bytes, (rw_bytes, rl_bytes))) = (
            crate::terrain_tile::build_terrain_field_tile(state, terrain_cache, z, x, y),
            (
                static_cache.compile_tile_binary(z, x, y),
                (
                    crate::terrain_tile::compile_river_water_tile_binary(pre_tri_rivers, z, x, y),
                    crate::terrain_tile::compile_river_lines_tile_binary(pre_river_lines, z, x, y),
                ),
            ),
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

    /// Rasterizes a `260×260` RGBA32F terrain field tile (`[elev, precip, temp, isLand]`) in Rust.
    pub fn build_terrain_field_tile(&mut self, z: u32, x: u32, y: u32) -> Vec<f32> {
        let cache = self.terrain_tile.get_or_insert_with(|| crate::terrain_tile::TerrainTileCache::build(&self.state));
        crate::terrain_tile::build_terrain_field_tile(&self.state, cache, z, x, y)
    }

    /// Pre-triangulates all river water polygons in parallel and returns an 8-byte-aligned LE buffer.
    pub fn pre_triangulate_rivers(&self) -> Vec<u8> {
        crate::terrain_tile::pre_triangulate_rivers_binary(&self.state)
    }

    /// Clips pre-triangulated river water & gravel-bar polygons for tile `(z, x, y)` in Rust/Rayon.
    pub fn compile_river_water_tile(&mut self, z: u32, x: u32, y: u32) -> Vec<u8> {
        let polys = self
            .pre_tri_rivers
            .get_or_insert_with(|| crate::terrain_tile::pre_triangulate_rivers(&self.state));
        crate::terrain_tile::compile_river_water_tile_binary(polys, z, x, y)
    }

    /// Clips & extrudes tapered river centerlines for tile `(z, x, y)` directly in Rust/Rayon.
    pub fn compile_river_lines_tile(&mut self, z: u32, x: u32, y: u32) -> Vec<u8> {
        let lines = self
            .pre_river_lines
            .get_or_insert_with(|| crate::terrain_tile::preproject_river_lines(&self.state));
        crate::terrain_tile::compile_river_lines_tile_binary(lines, z, x, y)
    }

    /// Compiles all 8 static map vector layers (`map-ocean`, `landmass`, `lakes`, `biomes`,
    /// `polities`, `coastlines`, `borders`, `map-frame`) for tile `(z, x, y)` directly in Rust/Rayon.
    pub fn compile_static_vector_tile(&mut self, z: u32, x: u32, y: u32) -> Vec<u8> {
        let cache = self
            .static_vector_tiles
            .get_or_insert_with(|| crate::vector_tile::StaticVectorTileCache::build(&self.state));
        cache.compile_tile_binary(z, x, y)
    }

    /// Completes transport networks in place on the resident world and returns its JSB bytes.
    pub fn complete_transport_networks_jsb(&mut self) -> Result<Vec<u8>, String> {
        complete_transport_networks(&mut self.state);
        encode(&self.state, "world")
    }

    /// Generates a Markov word using the resident world's `namebase_id` (avoids serializing the Namebase).
    pub fn generate_markov_word_by_id_jsb(&self, namebase_id: &str, seed: u32, used_names: &[u8]) -> Result<String, String> {
        let base = self
            .state
            .namebases
            .iter()
            .find(|nb| nb.id == namebase_id)
            .ok_or_else(|| format!("no namebase with id {namebase_id}"))?;
        let used_vec: Vec<String> = decode(used_names, "usedNames")?;
        let mut rng = crate::core::create_prng(seed);
        let mut used: crate::gen::naming::NameSet = used_vec.into_iter().collect();
        Ok(crate::gen::naming::generate_markov_word(base, &mut rng, Some(&mut used)))
    }

    /// `synthesizeSettlementGeometry(state, state.settlements[index])`.
    pub fn synthesize_settlement_geometry_jsb(&mut self, index: usize) -> Result<Vec<u8>, String> {
        let settlement = self.state.settlements.get(index).ok_or_else(|| format!("no settlement at index {index}"))?;
        let geometry = crate::gen::city::synthesize_city::synthesize_settlement_geometry(&self.state, settlement, &self.caches);
        encode(&geometry, "settlement geometry")
    }

    /// `synthesizeRuralSiteGeometry(state, state.ruralSites[index])`.
    pub fn synthesize_rural_site_geometry_jsb(&mut self, index: usize) -> Result<Vec<u8>, String> {
        let site = self
            .state
            .rural_sites
            .as_deref()
            .unwrap_or(&[])
            .get(index)
            .ok_or_else(|| format!("no rural site at index {index}"))?;
        let geometry = crate::gen::rural_site_geometry::synthesize_rural_site_geometry(&self.state, site);
        encode(&geometry, "rural site geometry")
    }
}
