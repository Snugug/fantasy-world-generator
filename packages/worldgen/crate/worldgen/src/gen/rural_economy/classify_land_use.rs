//! Macro rural land-use classification per cell from settlement reach, biome, terrain, and
//! cultural agrarian regime.

use super::cell_precompute::CellPrecompute;
use super::default_radius_meters_for::coarse_cluster_hash;
use super::resolve_mine_deposit::{resolve_agrarian_regime, FOREST_BIOMES, SALT_BIOMES};
use crate::core::{
    AgrarianRegime, ArchitecturalStyle, Biome, RuralLandUseKind, Settlement, WorldState, BIOMES, PIN_RURAL_LAND_USE,
};
use rustc_hash::FxHashMap;
use RuralLandUseKind as L;

const fn code(k: RuralLandUseKind) -> u8 {
    k as u8
}

/// The world and the per-cell precomputation the classification reads.
struct LandUseClassifier<'a> {
    state: &'a WorldState,
    seed: u32,
    cluster_freq: f64,
    has_seismic: bool,
    culture_by_id: &'a FxHashMap<u32, usize>,
    settlement_by_id: FxHashMap<u32, usize>,
    pre: &'a CellPrecompute,
}

/// 4. Classify cell-level macro rural land use (pinned cells keep theirs)
pub(super) fn classify_rural_land_use(
    state: &WorldState,
    land_use: &mut [u8],
    seed: u32,
    has_seismic: bool,
    culture_by_id: &FxHashMap<u32, usize>,
    pre: &CellPrecompute,
) {
    let b = &state.meta.bounds;
    let classifier = LandUseClassifier {
        state,
        seed,
        cluster_freq: f64::max(0.75, f64::min(6.5, 36.0 / f64::max(1.0, b.max_lon - b.min_lon))),
        has_seismic,
        culture_by_id,
        settlement_by_id: state.settlements.iter().enumerate().map(|(i, s)| (s.id, i)).collect(),
        pre,
    };
    for c in 0..land_use.len() {
        if (state.cells.pinned_mask[c] & PIN_RURAL_LAND_USE) != 0 {
            continue;
        }
        land_use[c] = classifier.classify(c);
    }
}

/// What one dry, habitable cell offers farming, grazing and extraction.
struct CellLand {
    hops: u8,
    biome: Biome,
    elev: f64,
    temp: f64,
    precip: f64,
    flux: f64,
    on_river: bool,
    slope: f64,
    seismic: f64,
    coast: bool,
    salt_lake: bool,
    style: ArchitecturalStyle,
    pop_reach_bonus: u8,
    eff_hops: i32,
    polity: u16,
}

impl LandUseClassifier<'_> {
    /// The `RuralLandUseKind` code of cell `c`.
    fn classify(&self, c: usize) -> u8 {
        let (mesh, cells) = (&self.state.mesh, &self.state.cells);
        let elev = cells.elevation_meters[c] as f64;
        if elev < 0.0 || cells.waterbody_id[c] != -1 {
            return code(L::None);
        }

        let biome = BIOMES[cells.biome_id[c] as usize];
        if biome == Biome::Ice || biome == Biome::Ocean || biome == Biome::Lake {
            return code(L::None);
        }
        let land = self.cell_land(c, elev, biome);
        let (hops, style) = (land.hops, land.style);

        // Beyond settled reach: only high-value nomadic steppe grazing or rich mineral mountains
        if hops > 8 + land.pop_reach_bonus {
            return if (style == ArchitecturalStyle::Nomadic || biome == Biome::TemperateGrassland || biome == Biome::Savanna)
                && hops <= 11
                && land.polity > 0
            {
                code(L::Pasture)
            } else {
                code(L::None)
            };
        }

        let cluster =
            coarse_cluster_hash(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64, self.seed as f64, self.cluster_freq);
        let regime = resolve_agrarian_regime(style, biome, land.temp, land.precip, land.on_river, land.slope);

        if is_extractive(&land, cluster) {
            return code(L::MiningQuarry);
        }
        // B. Desert: only habitable along river corridors / oases
        if biome == Biome::Desert {
            return desert_land_use(&land, cluster);
        }
        // C. Tundra & Alpine: seasonal pastoralism only
        if biome == Biome::Tundra || biome == Biome::Alpine {
            return if hops <= 5 { code(L::Pasture) } else { code(L::None) };
        }
        if orchard_favored(&land, cluster) {
            return code(L::Orchard);
        }
        if let Some(arable) = arable_land_use(&land, cluster, regime) {
            return arable;
        }
        outer_ring_land_use(&land)
    }

    /// Reads the cell's climate, terrain, culture and nearest settlement.
    fn cell_land(&self, c: usize, elev: f64, biome: Biome) -> CellLand {
        let (state, cells) = (self.state, &self.state.cells);
        let hops = self.pre.hop_dist[c];
        let on_road = self.pre.on_land_route[c] == 1;
        let culture = self.culture_by_id.get(&(cells.culture_id[c] as u32)).map(|&i| &state.cultures[i]);
        let style: ArchitecturalStyle =
            culture.map(|c| c.architectural_style).unwrap_or(ArchitecturalStyle::MedievalEuropean);
        let sett: Option<&Settlement> = if self.pre.nearest_sett_id[c] >= 0 {
            self.settlement_by_id.get(&(self.pre.nearest_sett_id[c] as u32)).map(|&i| &state.settlements[i])
        } else {
            None
        };
        let pop_reach_bonus: u8 = match sett {
            Some(s) if s.population >= 18_000.0 => 2,
            Some(s) if s.population >= 5_000.0 => 1,
            _ => 0,
        };
        CellLand {
            hops,
            biome,
            elev,
            temp: cells.temp_mean_c[c] as f64,
            precip: cells.precip_mm[c] as f64,
            flux: cells.runoff_flux[c] as f64,
            on_river: self.pre.on_drawn_river[c] == 1,
            slope: self.pre.slope_grade[c] as f64,
            seismic: if self.has_seismic { cells.seismic_hazard[c] as f64 } else { 0.0 },
            coast: self.pre.touches_coast[c] == 1,
            salt_lake: self.pre.touches_salt_lake[c] == 1,
            style,
            pop_reach_bonus,
            eff_hops: hops as i32 - if on_road { 1 } else { 0 },
            polity: cells.polity_id[c],
        }
    }
}

/// A. Extractive (saltworks strictly require ocean coast or SaltwaterLake!)
fn is_extractive(land: &CellLand, cluster: f64) -> bool {
    let CellLand { hops, biome, elev, slope, seismic, coast, salt_lake, .. } = *land;
    let is_salt_coast = (coast || salt_lake) && SALT_BIOMES.contains(&biome) && hops <= 6 && cluster > 0.56;
    let is_mineral_upland = hops <= 9
        && ((elev >= 720.0 && slope >= 0.042)
            || (elev >= 480.0 && seismic >= 115.0 && slope >= 0.025)
            || (elev >= 1200.0 && biome == Biome::Alpine && hops <= 6));
    let is_quarry_hillside = hops <= 5 && elev >= 200.0 && elev < 640.0 && slope >= 0.010 && cluster > 0.56;
    is_salt_coast || (is_mineral_upland && cluster > 0.34) || is_quarry_hillside
}

/// Desert cells: orchards and irrigated fields along drawn rivers, thin pasture by weak streams.
fn desert_land_use(land: &CellLand, cluster: f64) -> u8 {
    let (flux, hops, on_river) = (land.flux, land.hops, land.on_river);
    if on_river && hops <= 6 {
        if cluster < 0.28 && hops <= 3 { code(L::Orchard) } else { code(L::ArableIrrigated) }
    } else if (on_river || flux >= 2.0) && hops <= 4 {
        code(L::Pasture)
    } else {
        code(L::None)
    }
}

/// D. Orchards, vineyards, olive groves, tea terraces, spice plantations
fn orchard_favored(land: &CellLand, cluster: f64) -> bool {
    let CellLand { hops, biome, elev, temp, precip, style, .. } = *land;
    (biome == Biome::MediterraneanScrub && hops <= 5 && cluster < 0.34)
        || ((biome == Biome::TemperateDeciduousForest || biome == Biome::TemperateRainforest)
            && hops >= 1
            && hops <= 3
            && temp >= 10.5
            && cluster < 0.17)
        || ((biome == Biome::TropicalSeasonalForest || biome == Biome::TropicalRainforest)
            && hops <= 4
            && cluster < 0.26)
        || ((style == ArchitecturalStyle::EastAsian
            || style == ArchitecturalStyle::SouthAsian
            || style == ArchitecturalStyle::XianxiaCelestial)
            && elev >= 240.0
            && elev <= 1150.0
            && precip >= 850.0
            && hops <= 5
            && cluster < 0.30)
}

/// E. Arable cultivation: the land use within arable reach of a settlement, if the cell suits it.
fn arable_land_use(land: &CellLand, cluster: f64, regime: AgrarianRegime) -> Option<u8> {
    let CellLand { hops, biome, elev, temp, precip, flux, slope, style, pop_reach_bonus, eff_hops, .. } = *land;
    let arable_reach = (if flux >= 6.0 { 6 } else { 4 }) + pop_reach_bonus as i32;
    let arable_suitable = temp >= 5.5
        && elev < 1450.0
        && (precip >= 340.0 || flux >= 5.0)
        && (style != ArchitecturalStyle::Nomadic || hops <= 2 || flux >= 8.0);

    if !(arable_suitable && eff_hops <= arable_reach) {
        return None;
    }
    Some(if FOREST_BIOMES.contains(&biome) && hops >= 3 && (slope >= 0.04 || cluster > 0.62) {
        code(L::Forestry)
    } else if (biome == Biome::TemperateGrassland || biome == Biome::Savanna)
        && hops >= 3
        && flux < 5.0
        && cluster > 0.56
    {
        code(L::Pasture)
    } else if regime == AgrarianRegime::RicePaddy || regime == AgrarianRegime::ChinampaBeds {
        code(L::ArablePaddy)
    } else if regime == AgrarianRegime::HillsideTerrace {
        code(L::ArableTerrace)
    } else if regime == AgrarianRegime::IrrigatedBasin {
        code(L::ArableIrrigated)
    } else {
        code(L::ArableStrips)
    })
}

/// Beyond the arable ring: managed woods, then grazing, then nothing.
fn outer_ring_land_use(land: &CellLand) -> u8 {
    let CellLand { hops, biome, pop_reach_bonus, .. } = *land;
    // F. Managed forestry & charcoal woods
    if FOREST_BIOMES.contains(&biome) && hops <= 6 + pop_reach_bonus {
        return code(L::Forestry);
    }

    // G. Outer ring grazing pastures & rangeland
    if (biome == Biome::TemperateGrassland
        || biome == Biome::Savanna
        || biome == Biome::MediterraneanScrub
        || biome == Biome::Wetland)
        && hops <= 7 + pop_reach_bonus
    {
        return code(L::Pasture);
    }

    code(L::None)
}
