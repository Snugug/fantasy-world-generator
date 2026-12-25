//! Resident `LoadedWorld` handle kept in WASM memory across tile bundle compilation, Markov
//! naming, and city/rural-site synthesis.

use crate::core::WorldState;
use crate::gen::biomes::generate_biomes;
use crate::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use crate::gen::polities::generate_settlements_and_polities::generate_settlements_and_polities;
use crate::gen::settlement_ontology::generate_routes_and_economies;
use crate::gen::topology::generate_topology::generate_topology;
use crate::gen::world::remap_world_geometry::initial_world_state;
use crate::pipeline::{generate_world, GenerateWorldParams};
use crate::jsb;
use serde::{Deserialize, Serialize};
use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::OnceLock;

fn decode<T: for<'de> Deserialize<'de>>(bytes: &[u8], what: &str) -> Result<T, String> {
    jsb::from_bytes(bytes).map_err(|e| format!("{what}: decode: {e}"))
}

fn encode<T: Serialize>(value: &T, what: &str) -> Result<Vec<u8>, String> {
    jsb::to_bytes(value).map_err(|e| format!("{what}: encode: {e}"))
}

/// The four tile compilation caches of a world. They read its mesh, terrain, climate, biomes,
/// water, rivers, volcanoes and each cell's polity: nothing the `routes-economies` stage writes.
struct TileCaches {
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
struct EarlyTileCaches {
    built: Receiver<TileCaches>,
}

impl EarlyTileCaches {
    /// Starts the build, or returns `None` where there is no pool to run it (the caches are then
    /// built when first needed).
    fn start(state: &WorldState) -> Option<Self> {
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

    fn finish(self) -> Option<TileCaches> {
        self.built.recv().ok()
    }
}

/// A decoded or freshly generated world kept in WASM memory for repeated tile bundle compilation
/// and per-settlement city synthesis without re-encoding.
pub struct LoadedWorld {
    pub state: WorldState,
    /// Pool of reusable `CityCaches` instances checked out per synthesis call so concurrent city
    /// synthesis across Rayon workers never serializes on a single coarse lock.
    caches: std::sync::Mutex<Vec<crate::gen::city::CityCaches>>,
    terrain_tile: OnceLock<crate::terrain_tile::TerrainTileCache>,
    pre_tri_rivers: OnceLock<Vec<crate::terrain_tile::PreTriPoly>>,
    pre_river_lines: OnceLock<Vec<crate::terrain_tile::PreprojectedRiverLine>>,
    static_vector_tiles: OnceLock<crate::vector_tile::StaticVectorTileCache>,
    /// Held while the tile caches are built, so a second caller waits rather than builds them again.
    tile_cache_build: std::sync::Mutex<()>,
    /// Natural landmarks, extracted on first request (`summaries`).
    pub(crate) natural_landmarks: OnceLock<crate::gen::natural_landmarks::NaturalLandmarks>,
    /// Lazily built spatial hit-test index (`spatial_hit`).
    pub(crate) spatial_hit: OnceLock<crate::spatial_hit::SpatialHitIndex>,
}

impl LoadedWorld {
    pub fn from_state(state: WorldState) -> Self {
        Self {
            state,
            caches: std::sync::Mutex::new(Vec::new()),
            terrain_tile: OnceLock::new(),
            pre_tri_rivers: OnceLock::new(),
            pre_river_lines: OnceLock::new(),
            static_vector_tiles: OnceLock::new(),
            tile_cache_build: std::sync::Mutex::new(()),
            natural_landmarks: OnceLock::new(),
            spatial_hit: OnceLock::new(),
        }
    }

    pub fn from_jsb(bytes: &[u8]) -> Result<Self, String> {
        Ok(Self::from_state(decode(bytes, "world")?))
    }

    pub fn generate_jsb(params: &[u8], progress: &mut dyn FnMut(usize, bool)) -> Result<Self, String> {
        let params: GenerateWorldParams = decode(params, "generateWorld options")?;
        Ok(Self::from_state(generate_world(&params, progress)))
    }

    /// Runs stage 0 (`mesh`, single-threaded) so JS can overlap Rayon worker pool boot with mesh generation.
    pub fn generate_mesh_jsb(params: &[u8]) -> Result<Self, String> {
        let params: GenerateWorldParams = decode(params, "generateWorld options")?;
        Ok(Self::from_state(initial_world_state(params.world_seed as f64, &params.overrides())))
    }

    /// Runs stages 1..=5 (`topology` through `routes-economies`) on a world created by
    /// `generate_mesh_jsb`. The tile caches are built on the pool while the last stage runs.
    pub fn finish_generate(&mut self, progress: &mut dyn FnMut(usize, bool)) {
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
        let early = EarlyTileCaches::start(&self.state);
        generate_routes_and_economies(&mut self.state);
        crate::pipeline::clear_generation_caches();
        progress(5, true);
        self.invalidate_tile_caches();
        if let Some(caches) = early.and_then(EarlyTileCaches::finish) {
            let _ = self.terrain_tile.set(caches.terrain);
            let _ = self.static_vector_tiles.set(caches.static_vector);
            let _ = self.pre_tri_rivers.set(caches.river_polygons);
            let _ = self.pre_river_lines.set(caches.river_lines);
        }
    }

    fn invalidate_tile_caches(&mut self) {
        self.caches.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.terrain_tile = OnceLock::new();
        self.pre_tri_rivers = OnceLock::new();
        self.pre_river_lines = OnceLock::new();
        self.static_vector_tiles = OnceLock::new();
        self.natural_landmarks = OnceLock::new();
        self.spatial_hit = OnceLock::new();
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
            channels = channels.saturating_add(r.channels.as_ref().map_or(0, Vec::len) as u32);
            polys = polys.saturating_add(r.water_polygons.as_ref().map_or(0, Vec::len) as u32);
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

    /// Builds the 4 resident tile compilation caches concurrently, once: a caller that arrives
    /// while another thread builds them waits for that build.
    pub fn ensure_tile_caches(&self) {
        let _building = self.tile_cache_build.lock().unwrap_or_else(|e| e.into_inner());
        if self.terrain_tile.get().is_some() {
            return;
        }
        let caches = TileCaches::build(&self.state);
        let _ = self.terrain_tile.set(caches.terrain);
        let _ = self.static_vector_tiles.set(caches.static_vector);
        let _ = self.pre_tri_rivers.set(caches.river_polygons);
        let _ = self.pre_river_lines.set(caches.river_lines);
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
    pub fn synthesize_settlement_geometry_jsb(&self, index: usize) -> Result<Vec<u8>, String> {
        let geometry = self
            .synthesize_settlement_geometry(index)
            .ok_or_else(|| format!("no settlement at index {index}"))?;
        encode(&geometry, "settlement geometry")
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

    /// Thread-safe settlement geometry synthesis checking out a reusable `CityCaches` from the
    /// pool so concurrent cities synthesize in parallel without holding a global mutex.
    pub fn synthesize_settlement_geometry(&self, index: usize) -> Option<crate::core::RealizedSettlementGeometry> {
        let settlement = self.state.settlements.get(index)?;
        let caches = self
            .caches
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pop()
            .unwrap_or_default();
        let geom = crate::gen::city::synthesize_city::synthesize_settlement_geometry(
            &self.state,
            settlement,
            &caches,
        );
        self.caches.lock().unwrap_or_else(|e| e.into_inner()).push(caches);
        Some(geom)
    }

    /// Collects all unique non-ASCII characters (plus their uppercase forms) from world polity,
    /// settlement, ward, river, waterbody, volcano, and rural-site names so every rendering engine
    /// builds the exact same glyph atlas charset.
    pub fn world_extra_chars(&self) -> String {
        let mut chars = Vec::new();
        let mut push_str = |s: &str| {
            for ch in s.chars() {
                if !ch.is_ascii() {
                    chars.push(ch);
                    for uc in ch.to_uppercase() {
                        if !uc.is_ascii() {
                            chars.push(uc);
                        }
                    }
                }
            }
        };
        for p in &self.state.polities {
            push_str(&p.name);
        }
        for s in &self.state.settlements {
            push_str(&s.name);
            for w in &s.wards {
                push_str(&w.name);
            }
            if let Some(ref g) = s.realized_geometry {
                for l in &g.labels {
                    push_str(&l.text);
                }
            }
        }
        for r in &self.state.rivers {
            push_str(&r.name);
        }
        for w in &self.state.waterbodies {
            if let Some(ref name) = w.name {
                push_str(name);
            }
        }
        for v in &self.state.volcanoes {
            push_str(&v.name);
        }
        for rs in self.state.rural_sites.as_deref().unwrap_or(&[]) {
            push_str(&rs.name);
        }
        chars.sort_unstable();
        chars.dedup();
        chars.into_iter().collect()
    }

    /// `synthesizeRuralSiteGeometry(state, state.ruralSites[index])`.
    pub fn synthesize_rural_site_geometry_jsb(&self, index: usize) -> Result<Vec<u8>, String> {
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

    /// Executes spatial hit-testing on the resident world and returns the JSB-encoded `HitTestResult`.
    pub fn hit_test_jsb(&self, lon: f64, lat: f64, zoom: f64) -> Result<Vec<u8>, String> {
        let idx = self.ensure_spatial_hit_index();
        let result = idx.query(self, lon, lat, zoom);
        encode(&result, "hit test")
    }
}
