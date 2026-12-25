//! Recorded GPU draw commands (`DrawCmd`) and the small value types they are made of.

use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;

use crate::bakeoff_runtime::{StencilMode, TileKey};

use super::programs::ProgramId;

/// Program, stencil mode and staged `TileDrawBlock` offset of one mesh draw.
#[derive(Clone, Copy, Debug)]
pub struct PassState {
    pub prog: ProgramId,
    pub stencil: StencilMode,
    pub ubo_off: i32,
}

/// A run of indices in an element buffer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct IndexRange {
    pub first: i32,
    pub count: i32,
}

/// A settlement, or a standalone rural site when `is_rural`, by its index.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SiteRef {
    pub idx: usize,
    pub is_rural: bool,
}

/// A run of `[x0, y0, x1, y1]` city override boxes in `FrameScratch::chunk_override_boxes_fb`,
/// starting at float `start`.
#[derive(Clone, Copy, Debug, Default)]
pub struct OverrideSpan {
    pub start: u32,
    pub count: u8,
}

/// Recorded GPU draw command referencing pre-staged `UboRing` offsets.
#[derive(Clone, Copy, Debug)]
pub enum DrawCmd {
    Terrain { prog: ProgramId, ubo_off: i32, tile_key: TileKey, scissor: [i32; 4] },
    WorldPoly { pass: PassState, layer: StudioLayerId, range: IndexRange },
    WorldLine { pass: PassState, layer: StudioLayerId, chunk_slot: usize, overrides: OverrideSpan },
    CityPoly { pass: PassState, site: SiteRef, layer: StudioLayerId, range: IndexRange },
    CityLine { pass: PassState, site: SiteRef, kind: CityLineKind },
    HighlightRing { fill_ubo: i32, casing_ubo: i32, line_ubo: i32 },
    WorldSymbols { ubo_off: i32, is_ocean: bool, range: IndexRange },
    CitySymbols { ubo_off: i32, is_ocean: bool, site: SiteRef, range: IndexRange },
}

#[derive(Clone, Copy, Debug)]
pub enum CityLineKind {
    Streets,
    RailTracks,
    Walls,
    Details,
    RailDetails,
    Routes,
    Rails,
    RailsThrough,
    RailServices,
    Airships,
    Teleportation,
}
