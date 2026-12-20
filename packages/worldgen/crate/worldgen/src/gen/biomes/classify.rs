//! Per-cell biome classification helpers for `biomes.rs`.

use crate::core::{Biome, BIOMES};

/// `BIOME_INDEX[b]`.
fn biome_index(b: Biome) -> u8 {
    BIOMES.iter().position(|&x| x == b).expect("biome in BIOMES") as u8
}

pub(super) struct Idx {
    pub(super) ocean: u8,
    pub(super) lake: u8,
    pub(super) ice: u8,
    pub(super) tundra: u8,
    pub(super) alpine: u8,
    pub(super) wetland: u8,
    pub(super) temperate_rainforest: u8,
    pub(super) boreal_forest: u8,
    pub(super) temperate_grassland: u8,
    pub(super) desert: u8,
    pub(super) mediterranean_scrub: u8,
    pub(super) temperate_deciduous_forest: u8,
    pub(super) savanna: u8,
    pub(super) tropical_seasonal_forest: u8,
    pub(super) tropical_rainforest: u8,
}

pub(super) fn idx() -> Idx {
    Idx {
        ocean: biome_index(Biome::Ocean),
        lake: biome_index(Biome::Lake),
        ice: biome_index(Biome::Ice),
        tundra: biome_index(Biome::Tundra),
        alpine: biome_index(Biome::Alpine),
        wetland: biome_index(Biome::Wetland),
        temperate_rainforest: biome_index(Biome::TemperateRainforest),
        boreal_forest: biome_index(Biome::BorealForest),
        temperate_grassland: biome_index(Biome::TemperateGrassland),
        desert: biome_index(Biome::Desert),
        mediterranean_scrub: biome_index(Biome::MediterraneanScrub),
        temperate_deciduous_forest: biome_index(Biome::TemperateDeciduousForest),
        savanna: biome_index(Biome::Savanna),
        tropical_seasonal_forest: biome_index(Biome::TropicalSeasonalForest),
        tropical_rainforest: biome_index(Biome::TropicalRainforest),
    }
}

fn classify_warm_lowland(x: &Idx, temp_mean_c: f64, precip_mm: f64, runoff_flux: f64) -> u8 {
    let riparian_bonus = if runoff_flux > 6.0 { f64::min(165.0, (runoff_flux.sqrt() - 6f64.sqrt()) * 28.0) } else { 0.0 };
    let eff_precip = precip_mm + riparian_bonus;
    let desert_threshold_mm = f64::min(210.0, 82.0 + 5.2 * f64::max(0.0, temp_mean_c));

    if temp_mean_c < 19.5 {
        if eff_precip < desert_threshold_mm {
            return x.desert;
        }
        if eff_precip < 500.0 {
            return x.temperate_grassland;
        }
        if eff_precip < 820.0 && temp_mean_c > 12.0 {
            return x.mediterranean_scrub;
        }
        if eff_precip > 1800.0 {
            return x.temperate_rainforest;
        }
        return x.temperate_deciduous_forest;
    }

    if eff_precip < desert_threshold_mm {
        return x.desert;
    }
    if eff_precip < 860.0 {
        return x.savanna;
    }
    if eff_precip < 1780.0 {
        return x.tropical_seasonal_forest;
    }
    x.tropical_rainforest
}

pub(super) fn classify(
    x: &Idx,
    temp_mean_c: f64,
    precip_mm: f64,
    elevation_meters: f64,
    runoff_flux: f64,
    is_lake: bool,
) -> u8 {
    if elevation_meters < 0.0 {
        return x.ocean;
    }
    if is_lake {
        return x.lake;
    }
    if temp_mean_c < -4.5 || (elevation_meters > 3100.0 && temp_mean_c < -1.0) {
        return x.ice;
    }
    if elevation_meters > 2450.0 && temp_mean_c < 5.5 {
        return x.alpine;
    }
    if temp_mean_c < 3.5 {
        return if elevation_meters > 2350.0 { x.alpine } else { x.tundra };
    }
    if elevation_meters >= 1750.0 && temp_mean_c < 7.5 {
        return if elevation_meters > 2450.0 { x.alpine } else { x.tundra };
    }
    if elevation_meters >= 1650.0 && temp_mean_c < 7.0 {
        return x.tundra;
    }
    if elevation_meters > 2700.0 {
        return if precip_mm < 350.0 { x.tundra } else { x.alpine };
    }
    if elevation_meters >= 2000.0 {
        if temp_mean_c >= 9.5 && precip_mm > 1400.0 {
            return x.temperate_rainforest;
        }
        return if precip_mm > 1100.0 { x.boreal_forest } else { x.tundra };
    }
    if elevation_meters < 180.0 && runoff_flux > 28.0 && precip_mm > 500.0 && temp_mean_c >= 3.5 {
        return x.wetland;
    }
    if temp_mean_c < 8.0 {
        return if precip_mm < 280.0 {
            if elevation_meters >= 1100.0 { x.tundra } else { x.temperate_grassland }
        } else {
            x.boreal_forest
        };
    }
    if elevation_meters >= 1250.0 && temp_mean_c < 11.5 {
        return if precip_mm < 260.0 { x.tundra } else { x.boreal_forest };
    }
    classify_warm_lowland(x, temp_mean_c, precip_mm, runoff_flux)
}
