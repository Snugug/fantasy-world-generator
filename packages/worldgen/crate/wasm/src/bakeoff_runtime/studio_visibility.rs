//! Default 49-layer `u64` visibility bitmasks, global theme colors, and post-process selection
//! across all 4 built-in Studio themes matching `packages/app/src/lib/map-style/*.ts`.

use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;

use super::studio_palettes::studio_palette;
use super::uniforms::{PostProcessKind, ThemeGlobals, ThemeId};

/// Returns global theme colors and post-process constants for any of the 4 themes.
pub const fn theme_globals(theme: ThemeId) -> ThemeGlobals {
    studio_palette(theme).globals
}

/// Returns the post-process shader kind for `theme`.
pub const fn post_process_for_theme(theme: ThemeId) -> PostProcessKind {
    match theme {
        ThemeId::FantasyParchment => PostProcessKind::ParchmentGrain,
        ThemeId::CleanAtlas | ThemeId::HypsometricRelief | ThemeId::BiomesClimate => {
            PostProcessKind::CoastalShelf
        }
    }
}

/// Base layers visible by default across all 4 studio themes.
const ALWAYS_VISIBLE_BASE: u64 = StudioLayerId::MapOcean.bit()
    | StudioLayerId::Landmass.bit()
    | StudioLayerId::Terrain.bit()
    | StudioLayerId::CityGround.bit()
    | StudioLayerId::Lakes.bit()
    | StudioLayerId::Rivers.bit()
    | StudioLayerId::RiverWater.bit()
    | StudioLayerId::RiverBars.bit()
    | StudioLayerId::CityWater.bit()
    | StudioLayerId::Waterfalls.bit()
    | StudioLayerId::CityStreets.bit()
    | StudioLayerId::Coastlines.bit()
    | StudioLayerId::MapFrame.bit()
    | StudioLayerId::CityWalls.bit()
    | StudioLayerId::CityBuildings.bit()
    | StudioLayerId::CityDetails.bit()
    | StudioLayerId::NaturalLandmarks.bit()
    | StudioLayerId::Volcanoes.bit()
    | StudioLayerId::WaterfallLabels.bit()
    | StudioLayerId::CountryLabels.bit()
    | StudioLayerId::CityLabels.bit()
    | StudioLayerId::CityMicroLabels.bit()
    | StudioLayerId::MinesQuarries.bit()
    | StudioLayerId::RuralSites.bit();

const RAIL_VISIBLE_BITS: u64 = StudioLayerId::CityRailGround.bit()
    | StudioLayerId::CityRailTracks.bit()
    | StudioLayerId::Rails.bit()
    | StudioLayerId::CityRailDetails.bit();

/// Returns the exact default 49-layer `u64` visibility bitmask for `theme` matching
/// `packages/app/src/lib/map-style/*.ts`.
pub const fn default_visibility_mask(theme: ThemeId) -> u64 {
    match theme {
        ThemeId::CleanAtlas => {
            ALWAYS_VISIBLE_BASE
                | StudioLayerId::Polities.bit()
                | StudioLayerId::Borders.bit()
                | StudioLayerId::Routes.bit()
                | RAIL_VISIBLE_BITS
        }
        ThemeId::FantasyParchment => {
            ALWAYS_VISIBLE_BASE
                | StudioLayerId::Polities.bit()
                | StudioLayerId::Borders.bit()
                | StudioLayerId::Routes.bit()
        }
        ThemeId::HypsometricRelief => ALWAYS_VISIBLE_BASE | StudioLayerId::HypsometricTint.bit(),
        ThemeId::BiomesClimate => {
            ALWAYS_VISIBLE_BASE | StudioLayerId::Biomes.bit() | StudioLayerId::Routes.bit()
        }
    }
}
