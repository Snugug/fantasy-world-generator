//! Hand edits (`WorldEdit`) on a resident world: the names a world carries are changed here, and
//! the JS copy is told what changed.

use std::sync::Arc;

use fmg_worldgen::core::{validate_edits, WorldEdit};
use fmg_worldgen::jsb;
use wasm_bindgen::prelude::*;

use crate::bakeoff_webgl2_gpu::engine_relabel::Renamed;
use crate::bakeoff_webgl2_gpu::BakeoffWebGl2GpuEngine;
use crate::{err, WorldHandle};

/// A canonical edit list from its JSB (`None`: no edits).
pub(crate) fn decode_edits(bytes: Option<&[u8]>) -> Result<Vec<WorldEdit>, JsError> {
    let Some(bytes) = bytes else {
        return Ok(Vec::new());
    };
    let edits: Vec<WorldEdit> = jsb::from_bytes(bytes).map_err(err)?;
    validate_edits(&edits).map_err(err)?;
    Ok(edits)
}

#[wasm_bindgen]
impl WorldHandle {
    /// Moves this world to the finish edits `edits` (JSB of a canonical list) and returns
    /// `patch_jsb()`, or no bytes when the world already carries them and nothing changed.
    /// Otherwise the world must not be shared with the renderer or a warm-up.
    pub fn set_finish_edits(&mut self, edits: &[u8]) -> Result<Vec<u8>, JsError> {
        let edits = decode_edits(Some(edits))?;
        if let Some(report) = self.world.finish_edits_settled(&edits) {
            self.orphaned = report.orphaned;
            return Ok(Vec::new());
        }
        self.warmup = None;
        let world = Arc::get_mut(&mut self.world).ok_or_else(|| JsError::new("WorldHandle already shared with renderer"))?;
        self.orphaned = world.set_finish_edits(&edits).orphaned;
        self.slice_cache = None;
        self.glyph_atlas = None;
        self.patch_jsb()
    }

    /// `set_finish_edits` for a world that may be attached to `engine`: where only labels change
    /// they alone are rebuilt and the map stays as drawn; otherwise (names with new characters)
    /// the world is attached afresh. Returns `patch_jsb()`, or no bytes when nothing changed.
    pub fn rename_on_renderer(&mut self, engine: &mut BakeoffWebGl2GpuEngine, edits: &[u8]) -> Result<Vec<u8>, JsError> {
        let edits = decode_edits(Some(edits))?;
        self.reattached = false;
        if let Some(report) = self.world.finish_edits_settled(&edits) {
            self.orphaned = report.orphaned;
            return Ok(Vec::new());
        }
        self.warmup = None;
        match engine.rename_attached(&mut self.world, &mut self.slice_cache, &edits)? {
            Renamed::InPlace(report) => self.orphaned = report.orphaned,
            Renamed::Detached(report) => {
                self.orphaned = report.orphaned;
                self.slice_cache = None;
                self.glyph_atlas = None;
                self.attach_to_renderer(engine)?;
                self.reattached = true;
            }
        }
        self.patch_jsb()
    }

    /// The fingerprint of this world's land (`gen::edits::land_fingerprint`): what a paint record
    /// made for it carries as `land`.
    pub fn land_fingerprint(&self) -> String {
        self.world.land_fingerprint()
    }

    /// Whether the last `rename_on_renderer` attached the world afresh (the map is drawn again).
    pub fn reattached_by_rename(&self) -> bool {
        self.reattached
    }

    /// JSB `{ orphaned, meta, polities }`: the parts of the world its finish edits decide.
    pub fn patch_jsb(&self) -> Result<Vec<u8>, JsError> {
        self.world.names_patch_jsb(&self.orphaned).map_err(err)
    }

    /// Indexes, in the edit list last given to this world, of the edits that did not apply.
    pub fn orphaned_edits(&self) -> Vec<u32> {
        self.orphaned.clone()
    }

    /// Throws unless `edits` (JSB) is a valid canonical edit list.
    pub fn validate_edits(edits: &[u8]) -> Result<(), JsError> {
        decode_edits(Some(edits)).map(|_| ())
    }
}
