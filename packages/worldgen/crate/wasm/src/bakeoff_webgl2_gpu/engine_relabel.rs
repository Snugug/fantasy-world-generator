//! Renaming the world attached to `BakeoffWebGl2GpuEngine` without rebuilding its map: only the
//! names change, so only the label buffers are built and uploaded again.

use std::sync::Arc;

use fmg_worldgen::bakeoff_tiles::SliceTileCache;
use fmg_worldgen::core::{EditReport, WorldEdit};
use fmg_worldgen::loaded_world::LoadedWorld;
use wasm_bindgen::JsError;

use super::engine_attach::AttachedWorld;
use super::world_gpu::GpuWorldLabelsBuf;
use super::BakeoffWebGl2GpuEngine;

/// What `rename_attached` left the engine holding.
pub(crate) enum Renamed {
    /// The world stays attached; its labels were rebuilt.
    InPlace(EditReport),
    /// The world is renamed and no longer attached (it was never attached here, its names use
    /// new characters, or its caches were shared): the caller attaches it again.
    Detached(EditReport),
}

impl BakeoffWebGl2GpuEngine {
    /// Moves `world` to the finish edits `edits` (see `LoadedWorld::set_finish_edits`). The
    /// engine gives up its references to the world for the change, so the caller's `world` and
    /// `slice` must be the only others. An error (the world is in use elsewhere) leaves the world,
    /// and whatever the engine has attached, as they were.
    pub(crate) fn rename_attached(
        &mut self,
        world: &mut Arc<LoadedWorld>,
        slice: &mut Option<Arc<SliceTileCache>>,
        edits: &[WorldEdit],
    ) -> Result<Renamed, JsError> {
        let attached_here = self.attached.as_ref().is_some_and(|att| Arc::ptr_eq(&att.world, world));
        let Some(att) = self.attached.take_if(|_| attached_here) else {
            // Not this engine's world (it may hold another, which stays attached).
            let exclusive = Arc::get_mut(world).ok_or_else(|| JsError::new("world is shared; it cannot be renamed"))?;
            return Ok(Renamed::Detached(exclusive.set_finish_edits(edits)));
        };
        let AttachedWorld { world: engine_world, slice_cache, atlas, mut world_gpu, terrain_rtt, mut world_bufs, cities } = att;
        drop((engine_world, slice_cache));
        let charset = world.glyph_atlas_charset();
        let report = Arc::get_mut(world).map(|exclusive| exclusive.set_finish_edits(edits));
        let relabelled = report.is_some()
            && world.glyph_atlas_charset() == charset
            && match (slice.as_mut().and_then(Arc::get_mut), Arc::get_mut(&mut world_gpu)) {
                (Some(slice), Some(gpu)) => {
                    slice.relabel_countries(world);
                    gpu.relabel(world, slice, &atlas);
                    true
                }
                _ => false,
            };
        let in_place = relabelled
            && match GpuWorldLabelsBuf::upload(&self.gl, &world_gpu.labels) {
                Ok(labels) => {
                    std::mem::replace(&mut world_bufs.world_labels, labels).dispose(&self.gl);
                    true
                }
                Err(_) => false,
            };
        let slice_cache = Arc::clone(slice.get_or_insert_with(|| Arc::new(SliceTileCache::build(world))));
        self.attached = Some(AttachedWorld { world: Arc::clone(world), slice_cache, atlas, world_gpu, terrain_rtt, world_bufs, cities });
        match report {
            None => Err(JsError::new("world is shared; it cannot be renamed")),
            Some(report) if in_place => Ok(Renamed::InPlace(report)),
            Some(report) => {
                self.clear_attached();
                Ok(Renamed::Detached(report))
            }
        }
    }
}
