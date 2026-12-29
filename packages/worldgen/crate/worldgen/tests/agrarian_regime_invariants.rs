//! Systemic invariants for `AgrarianRegime` resolution (`RicePaddy`, `ChinampaBeds`,
//! `IrrigatedBasin`), macro `RuralLandUseKind::ArablePaddy` classification, and peri-urban
//! paddy vs. dryland parcel zoning.

use fmg_worldgen::core::{
    dequantize_city_meters, AgrarianRegime, ArchitecturalStyle as S, Biome as B, CityGroundKind,
    RuralLandUseKind, WorldState, BIOMES,
};
use fmg_worldgen::gen::city::site_context::CityCaches;
use fmg_worldgen::gen::city::synthesize_city::synthesize_settlement_geometry;
use fmg_worldgen::gen::road_graph::river_crossing_index::get_river_crossing_index;
use fmg_worldgen::gen::rural_economy::{
    resolve_agrarian_regime, RICE_PADDY_MONSOON_MIN_PRECIP_MM, RICE_PADDY_MONSOON_MIN_TEMP_C,
    RICE_PADDY_RIVER_MIN_TEMP_C,
};
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use std::sync::OnceLock;

fn seed_2026_world() -> &'static WorldState {
    static WORLD: OnceLock<WorldState> = OnceLock::new();
    WORLD.get_or_init(|| {
        let params = GenerateWorldParams { world_seed: 2026, ..Default::default() };
        generate_world(&params, &mut |_, _| {})
    })
}

fn drawn_river_cell_mask(state: &WorldState) -> Vec<bool> {
    let n = state.mesh.cell_count as usize;
    let mut mask = vec![false; n];
    let mut hint = 0usize;
    let mut mark = |coords: &[f32]| {
        let mut i = 0;
        while i + 1 < coords.len() {
            let lon = coords[i] as f64;
            let lat = coords[i + 1] as f64;
            let c = state.mesh.nearest_cell(lon, lat, hint);
            if c < n {
                mask[c] = true;
                hint = c;
            }
            if i + 3 < coords.len() {
                let mc = state.mesh.nearest_cell(
                    (lon + coords[i + 2] as f64) * 0.5,
                    (lat + coords[i + 3] as f64) * 0.5,
                    hint,
                );
                if mc < n {
                    mask[mc] = true;
                    hint = mc;
                }
            }
            i += 2;
        }
    };
    for rv in &state.rivers {
        mark(&rv.coordinates);
        if let Some(ref chs) = rv.channels {
            for ch in chs {
                mark(&ch.coordinates);
            }
        }
    }
    mask
}

fn ring_centroid_m(ring: &[i16]) -> [f64; 2] {
    let n = ring.len() / 2;
    if n == 0 {
        return [0.0, 0.0];
    }
    let (mut sx, mut sy) = (0.0, 0.0);
    for i in 0..n {
        sx += dequantize_city_meters(ring[i * 2] as f64);
        sy += dequantize_city_meters(ring[i * 2 + 1] as f64);
    }
    [sx / n as f64, sy / n as f64]
}

#[test]
fn unit_resolve_agrarian_regime_climate_and_river_gates() {
    // Dry riverless temperate forest East/South/Southeast Asian site (like Lindoromen at 837 mm/yr) -> dryland
    assert_eq!(
        resolve_agrarian_regime(S::EastAsian, B::TemperateDeciduousForest, 15.0, 837.0, false, 0.012),
        AgrarianRegime::CenturiatedGrid
    );
    assert_eq!(
        resolve_agrarian_regime(S::SouthAsian, B::TemperateDeciduousForest, 15.0, 837.0, false, 0.012),
        AgrarianRegime::OpenFieldStrips
    );
    assert_eq!(
        resolve_agrarian_regime(S::SoutheastAsian, B::TemperateDeciduousForest, 17.0, 1100.0, false, 0.012),
        AgrarianRegime::OpenFieldStrips
    );

    // Cool sites NEVER get flooded RicePaddy even with a river or high rain
    assert_ne!(
        resolve_agrarian_regime(S::EastAsian, B::TemperateDeciduousForest, 11.5, 900.0, true, 0.01),
        AgrarianRegime::RicePaddy
    );
    assert_ne!(
        resolve_agrarian_regime(S::EastAsian, B::TemperateRainforest, 13.0, 1900.0, true, 0.01),
        AgrarianRegime::RicePaddy
    );
    assert_ne!(
        resolve_agrarian_regime(S::SouthAsian, B::TemperateDeciduousForest, 15.5, 1450.0, false, 0.01),
        AgrarianRegime::RicePaddy
    );

    // Warm river-irrigated and warm monsoon East/South/Southeast Asian / NagaAmphibious sites DO get RicePaddy
    for style in [S::EastAsian, S::SoutheastAsian, S::SouthAsian, S::NagaAmphibious] {
        assert_eq!(
            resolve_agrarian_regime(style, B::TemperateDeciduousForest, 14.5, 837.0, true, 0.012),
            AgrarianRegime::RicePaddy,
            "warm river-irrigated {style:?} should resolve RicePaddy"
        );
        assert_eq!(
            resolve_agrarian_regime(style, B::TropicalSeasonalForest, 21.0, 1400.0, false, 0.012),
            AgrarianRegime::RicePaddy,
            "warm monsoon {style:?} should resolve RicePaddy"
        );
        assert_eq!(
            resolve_agrarian_regime(style, B::TropicalRainforest, 24.0, 1950.0, false, 0.05),
            AgrarianRegime::HillsideTerrace,
            "steep monsoon {style:?} should resolve HillsideTerrace"
        );
    }

    // ChinampaBeds and Desert IrrigatedBasin require real water, never firing on dry riverless cells
    assert_ne!(
        resolve_agrarian_regime(S::CentralMexican, B::TemperateGrassland, 18.0, 650.0, false, 0.01),
        AgrarianRegime::ChinampaBeds
    );
    assert_eq!(
        resolve_agrarian_regime(S::CentralMexican, B::TemperateGrassland, 18.0, 650.0, true, 0.01),
        AgrarianRegime::ChinampaBeds
    );
    assert_ne!(
        resolve_agrarian_regime(S::MedievalEuropean, B::Desert, 22.0, 120.0, false, 0.01),
        AgrarianRegime::IrrigatedBasin
    );
    assert_eq!(
        resolve_agrarian_regime(S::MedievalEuropean, B::Desert, 22.0, 120.0, true, 0.01),
        AgrarianRegime::IrrigatedBasin
    );
}

fn assert_dry_asian_settlement_has_no_paddy(
    state: &WorldState,
    land_use: &[u8],
    caches: &CityCaches,
    sett: &fmg_worldgen::core::Settlement,
) -> bool {
    let cell = sett.cell_id as usize;
    assert_ne!(
        land_use[cell],
        RuralLandUseKind::ArablePaddy as u8,
        "Dry riverless temperate-forest settlement {}#{} must not be classified as ArablePaddy",
        sett.name,
        sett.id
    );
    let geom = synthesize_settlement_geometry(state, sett, caches);
    let Some(belt) = geom.peri_urban.as_ref() else { return false };
    assert_ne!(
        belt.regime,
        AgrarianRegime::RicePaddy,
        "Dry riverless TemperateDeciduousForest settlement {}#{} must not get RicePaddy regime",
        sett.name,
        sett.id
    );
    for area in &belt.ground_areas {
        assert_ne!(
            area.kind,
            CityGroundKind::Paddy,
            "Dry riverless settlement {}#{} must have zero Paddy peri-urban parcels (found {:?})",
            sett.name,
            sett.id,
            area.detail_label
        );
        if let Some(Some(ref label)) = area.detail_label {
            let lower = label.to_ascii_lowercase();
            assert!(
                !lower.contains("wet rice") && !lower.contains("glutinous rice") && !lower.contains("paddy"),
                "Dry riverless settlement {}#{} must not emit wet-rice/paddy label, found {label:?}",
                sett.name,
                sett.id
            );
        }
    }
    true
}

#[test]
fn seed_2026_dry_temperate_asian_settlements_have_no_rice_paddies() {
    let state = seed_2026_world();
    let river_idx = get_river_crossing_index(state);
    let land_use = state.cells.rural_land_use.as_ref().expect("rural_land_use");
    let caches = CityCaches::new();

    let dry_temperate_asian: Vec<_> = state
        .settlements
        .iter()
        .filter(|s| {
            let cell = s.cell_id as usize;
            let biome = BIOMES[state.cells.biome_id[cell] as usize];
            let precip = state.cells.precip_mm[cell] as f64;
            let cid = state.cells.culture_id[cell] as u32;
            let style = state.cultures.iter().find(|cu| cu.id == cid).map(|cu| cu.architectural_style);
            let is_asian = matches!(style, Some(S::EastAsian | S::SouthAsian | S::SoutheastAsian));
            let has_river = river_idx.query_river_water(s.lon, s.lat, 1200.0, 0.0).is_some();
            is_asian && biome == B::TemperateDeciduousForest && precip < RICE_PADDY_MONSOON_MIN_PRECIP_MM && !has_river
        })
        .collect();

    assert!(
        dry_temperate_asian.len() >= 5,
        "seed 2026 must contain dry riverless temperate-forest East/South/Southeast Asian settlements to audit, found {}",
        dry_temperate_asian.len()
    );

    let checked_belts = dry_temperate_asian
        .into_iter()
        .filter(|sett| assert_dry_asian_settlement_has_no_paddy(state, land_use, &caches, sett))
        .count();
    assert!(checked_belts >= 5, "expected at least 5 dry temperate-forest Asian settlements with peri-urban belts, got {checked_belts}");
}

#[test]
fn seed_2026_worldwide_settlement_rice_paddy_invariants() {
    let state = seed_2026_world();
    let river_idx = get_river_crossing_index(state);
    let caches = CityCaches::new();
    let mut rice_paddy_settlements = 0usize;
    let mut river_irrigated_with_dry_fields = 0usize;

    for sett in &state.settlements {
        let geom = synthesize_settlement_geometry(state, sett, &caches);
        let Some(belt) = geom.peri_urban.as_ref() else { continue };
        if belt.regime != AgrarianRegime::RicePaddy {
            continue;
        }
        rice_paddy_settlements += 1;
        let cell = sett.cell_id as usize;
        let temp = state.cells.temp_mean_c[cell] as f64;
        let precip = state.cells.precip_mm[cell] as f64;
        assert!(temp >= RICE_PADDY_RIVER_MIN_TEMP_C, "Settlement {} has RicePaddy at {temp:.2}C", sett.name);
        let monsoon_ok = precip >= RICE_PADDY_MONSOON_MIN_PRECIP_MM && temp >= RICE_PADDY_MONSOON_MIN_TEMP_C;
        let max_r = belt.bounds_meters.iter().map(|v| v.abs()).fold(0.0f64, f64::max) + 260.0;
        let has_river = river_idx.query_river_water(sett.lon, sett.lat, max_r, 0.0).is_some();
        assert!(
            monsoon_ok || has_river,
            "Settlement {} has RicePaddy on dry ({precip:.1}mm) riverless site (temp={temp:.2}C)",
            sett.name
        );
        if !monsoon_ok && has_river {
            let dry_fields = belt
                .ground_areas
                .iter()
                .filter(|g| matches!(g.kind, CityGroundKind::Field | CityGroundKind::Terrace))
                .count();
            if dry_fields > 0 {
                river_irrigated_with_dry_fields += 1;
            }
            let r_m = state.meta.planet_radius_meters;
            let rad_to_deg = 180.0 / std::f64::consts::PI;
            let cos_lat = (sett.lat * std::f64::consts::PI / 180.0).cos().max(0.05);
            for g in belt.ground_areas.iter().filter(|g| g.kind == CityGroundKind::Paddy) {
                let c = ring_centroid_m(&g.ring);
                let p_lon = sett.lon + (c[0] / (r_m * cos_lat)) * rad_to_deg;
                let p_lat = sett.lat + (c[1] / r_m) * rad_to_deg;
                assert!(
                    river_idx.query_river_water(p_lon, p_lat, 420.0, 0.0).is_some(),
                    "Non-monsoon RicePaddy basin in {} sits far from any drawn river ({:.0}m, {:.0}m)",
                    sett.name,
                    c[0],
                    c[1]
                );
            }
        }
    }
    eprintln!(
        "Seed 2026 RicePaddy settlements={rice_paddy_settlements}, river_irrigated_with_dry_fields={river_irrigated_with_dry_fields}"
    );
    assert!(rice_paddy_settlements > 0, "Warm river-irrigated or monsoon RicePaddy settlements must still exist");
}

#[test]
fn seed_2026_worldwide_rural_site_rice_paddy_invariants() {
    let state = seed_2026_world();
    let mut rice_paddy_sites = 0usize;
    for site in state.rural_sites.as_deref().unwrap_or(&[]) {
        if site.regime != AgrarianRegime::RicePaddy {
            continue;
        }
        rice_paddy_sites += 1;
        let cell = site.cell_id as usize;
        let temp = state.cells.temp_mean_c[cell] as f64;
        let precip = state.cells.precip_mm[cell] as f64;
        assert!(temp >= RICE_PADDY_RIVER_MIN_TEMP_C, "RuralSite {} has RicePaddy at {temp:.2}C", site.name);
        let monsoon_ok = precip >= RICE_PADDY_MONSOON_MIN_PRECIP_MM && temp >= RICE_PADDY_MONSOON_MIN_TEMP_C;
        assert!(
            monsoon_ok || site.site_context.on_river,
            "RuralSite {} has RicePaddy on dry ({precip:.1}mm) riverless cell (temp={temp:.2}C)",
            site.name
        );
    }
    eprintln!("Seed 2026 RicePaddy rural_sites={rice_paddy_sites}");
}

#[test]
fn seed_2026_macro_arable_paddy_cells_match_climate_and_river_rules() {
    let state = seed_2026_world();
    let land_use = state.cells.rural_land_use.as_ref().expect("rural_land_use");
    let on_river = drawn_river_cell_mask(state);
    let mut paddy_cells = 0usize;

    for c in 0..land_use.len() {
        if land_use[c] != RuralLandUseKind::ArablePaddy as u8 {
            continue;
        }
        paddy_cells += 1;
        let biome = BIOMES[state.cells.biome_id[c] as usize];
        let temp = state.cells.temp_mean_c[c] as f64;
        let precip = state.cells.precip_mm[c] as f64;
        let has_water = on_river[c]
            || biome == B::Wetland
            || (precip >= RICE_PADDY_MONSOON_MIN_PRECIP_MM && temp >= RICE_PADDY_MONSOON_MIN_TEMP_C);
        assert!(
            temp >= 10.0 && has_water,
            "Cell {c} classified as ArablePaddy violates climate/water invariant: biome={biome:?} temp={temp:.2}C precip={precip:.1}mm on_river={}",
            on_river[c]
        );
    }
    eprintln!("Seed 2026 macro ArablePaddy cells: {paddy_cells}");
    assert!(paddy_cells > 0, "Seed 2026 should still have valid warm river/monsoon ArablePaddy cells");
}
