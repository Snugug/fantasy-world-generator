//! Resident `LoadedWorld` handle kept in WASM memory across tile bundle compilation, Markov
//! naming, and city/rural-site synthesis.

use crate::core::WorldState;
use crate::core::{EditReport, WorldEdit};
use crate::gen::edits::{apply_paint, finish_edits_settled, set_finish_edits};
use crate::gen::world::remap_world_geometry::initial_world_state;
use crate::pipeline::{generate_world, generate_world_with_edits, GenerateWorldParams, BIOME_STEP, STEPS};
use crate::jsb;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use tile_caches::EarlyTileCaches;

mod tile_caches;

fn decode<T: for<'de> Deserialize<'de>>(bytes: &[u8], what: &str) -> Result<T, String> {
    jsb::from_bytes(bytes).map_err(|e| format!("{what}: decode: {e}"))
}

fn encode<T: Serialize>(value: &T, what: &str) -> Result<Vec<u8>, String> {
    jsb::to_bytes(value).map_err(|e| format!("{what}: encode: {e}"))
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

    /// `generate_jsb` with `edits` (`pipeline::generate_world_with_edits`), and what they found.
    pub fn generate_jsb_with_edits(
        params: &[u8],
        edits: &[WorldEdit],
        progress: &mut dyn FnMut(usize, bool),
    ) -> Result<(Self, EditReport), String> {
        let params: GenerateWorldParams = decode(params, "generateWorld options")?;
        let (state, report) = generate_world_with_edits(&params, edits, progress);
        Ok((Self::from_state(state), report))
    }

    /// Runs stage 0 (`mesh`, single-threaded) so JS can overlap Rayon worker pool boot with mesh generation.
    pub fn generate_mesh_jsb(params: &[u8]) -> Result<Self, String> {
        let params: GenerateWorldParams = decode(params, "generateWorld options")?;
        Ok(Self::from_state(initial_world_state(params.world_seed as f64, &params.overrides())))
    }

    /// Runs stages 1..=5 (`topology` through `routes-economies`) on a world created by
    /// `generate_mesh_jsb`. The tile caches are built on the pool while the last stage runs.
    pub fn finish_generate(&mut self, progress: &mut dyn FnMut(usize, bool)) {
        self.finish_generate_painted(&[], progress);
    }

    /// `finish_generate` with the paint record among `edits` applied before the biome step.
    fn finish_generate_painted(&mut self, edits: &[WorldEdit], progress: &mut dyn FnMut(usize, bool)) -> EditReport {
        let (last, earlier) = STEPS.split_last().expect("generation has steps");
        let mut report = EditReport::default();
        for (i, run) in earlier.iter().enumerate() {
            progress(i + 1, false);
            if i == BIOME_STEP {
                report = apply_paint(&mut self.state, edits);
            }
            run(&mut self.state);
            progress(i + 1, true);
        }
        progress(STEPS.len(), false);
        let early = EarlyTileCaches::start(&self.state);
        last(&mut self.state);
        crate::pipeline::clear_generation_caches();
        progress(STEPS.len(), true);
        self.invalidate_tile_caches();
        if let Some(caches) = early.and_then(EarlyTileCaches::finish) {
            self.install_tile_caches(caches);
        }
        report
    }

    /// `finish_generate` with `edits`: the paint record applied before the biome step, the
    /// finish edits (the renames) to the finished world. The tile caches hold no names, so
    /// they are kept.
    pub fn finish_generate_with_edits(&mut self, edits: &[WorldEdit], progress: &mut dyn FnMut(usize, bool)) -> EditReport {
        let mut report = self.finish_generate_painted(edits, progress);
        report.orphaned.extend(self.set_finish_edits(edits).orphaned);
        report
    }

    /// `gen::edits::land_fingerprint` of this world.
    pub fn land_fingerprint(&self) -> String {
        crate::gen::edits::land_fingerprint(&self.state)
    }

    /// The report of `set_finish_edits(wanted)` when it would change nothing, else `None`.
    pub fn finish_edits_settled(&self, wanted: &[WorldEdit]) -> Option<EditReport> {
        finish_edits_settled(&self.state, wanted)
    }

    /// Moves this world to the finish edits `wanted` (see `gen::edits::set_finish_edits`).
    pub fn set_finish_edits(&mut self, wanted: &[WorldEdit]) -> EditReport {
        match self.finish_edits_settled(wanted) {
            Some(report) => report,
            None => set_finish_edits(&mut self.state, wanted),
        }
    }

    /// JSB `{ orphaned, meta, polities }`: the parts of the world its finish edits decide, for
    /// the JS copy to take after they change.
    pub fn names_patch_jsb(&self, orphaned: &[u32]) -> Result<Vec<u8>, String> {
        #[derive(Serialize)]
        struct NamesPatch<'a> {
            orphaned: &'a [u32],
            meta: &'a crate::core::WorldMeta,
            polities: &'a [crate::core::Polity],
        }
        encode(&NamesPatch { orphaned, meta: &self.state.meta, polities: &self.state.polities }, "names patch")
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

    /// Renders a single template preview reusing this resident world's mesh/elevations when matching.
    pub fn render_template_preview_rgba_jsb(&self, options: &[u8]) -> Result<Vec<u8>, String> {
        let opts: crate::gen::topology::TemplatePreviewOptions = decode(options, "templatePreviewOptions")?;
        Ok(crate::gen::topology::render_template_preview_with_options(&opts, Some(&self.state)))
    }

    /// Renders a parallel batch of template previews reusing this resident world's mesh/elevations.
    pub fn render_template_preview_batch_rgba_jsb(&self, options: &[u8]) -> Result<Vec<u8>, String> {
        let opts: crate::gen::topology::TemplatePreviewBatchOptions = decode(options, "templatePreviewBatchOptions")?;
        Ok(crate::gen::topology::render_template_preview_batch(&opts, Some(&self.state)))
    }
}
