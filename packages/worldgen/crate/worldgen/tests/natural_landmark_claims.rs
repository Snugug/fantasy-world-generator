//! Claims about the natural landmarks, territory summaries and label anchors the generator reads
//! off a finished world: each landmark stands on the ground it names, and each label sits inside
//! the region it labels.

use fmg_worldgen::core::{haversine_meters, Biome, LandmassTemplate, WaterbodyKind, WorldState, BIOMES};
use fmg_worldgen::gen::natural_landmarks::{extract_natural_landmarks, NaturalLandmarkKind, NaturalLandmarks};
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use fmg_worldgen::summaries::label_anchors::polity_label_anchors;
use fmg_worldgen::summaries::polity_geo::polity_geo_summaries;
use fmg_worldgen::summaries::territory::territory_geography_summaries;
use fmg_worldgen::summaries::{municipality_label_anchors, province_label_anchors};
use std::collections::HashSet;
use std::sync::OnceLock;

fn build_world(seed: u32, template: LandmassTemplate) -> WorldState {
    let params = GenerateWorldParams {
        world_seed: seed,
        target_cell_count: Some(8_000),
        template: Some(template),
        aspect_preset: None,
        format_id: None,
        orientation: None,
        rotation_quarter_turns: None,
        map_width_km: None,
        climate_band: None,
        temperature_offset_c: None,
        bounds: None,
        polity_count: None,
        settlement_count: None,
        world_tone: None,
        transport_tech: None,
        sea_level_offset_meters: None,
        rainfall_multiplier: None,
        key_order: Vec::new(),
    };
    generate_world(&params, true, &mut |_, _| {})
}

/// Two worlds of different kinds and their landmarks, built once for every claim.
fn worlds() -> &'static [(WorldState, NaturalLandmarks)] {
    static WORLDS: OnceLock<Vec<(WorldState, NaturalLandmarks)>> = OnceLock::new();
    WORLDS.get_or_init(|| {
        [(2026, LandmassTemplate::Continents), (9, LandmassTemplate::InlandSea)]
            .into_iter()
            .map(|(seed, template)| {
                let state = build_world(seed, template);
                let landmarks = extract_natural_landmarks(&state);
                (state, landmarks)
            })
            .collect()
    })
}

fn is_dry(state: &WorldState, c: usize) -> bool {
    state.cells.elevation_meters[c] >= 0.0 && state.cells.waterbody_id[c] == -1
}

fn is_forest(state: &WorldState, c: usize) -> bool {
    let forests = [
        Biome::BorealForest,
        Biome::TemperateRainforest,
        Biome::TemperateDeciduousForest,
        Biome::TropicalSeasonalForest,
        Biome::TropicalRainforest,
    ];
    BIOMES.get(state.cells.biome_id[c] as usize).is_some_and(|b| forests.contains(b))
}

#[test]
fn every_landmark_has_a_unique_id_and_a_name() {
    for (_, found) in worlds() {
        let mut ids = HashSet::new();
        for lm in &found.natural_landmarks {
            assert!(ids.insert(lm.id.as_str()), "landmark id {} is used twice", lm.id);
            assert!(!lm.name.trim().is_empty(), "landmark {} has no name", lm.id);
        }
    }
}

#[test]
fn every_lake_is_a_landmark_on_its_own_water_or_shore() {
    let mut lakes_seen = 0;
    for (state, found) in worlds() {
        for w in state.waterbodies.iter().filter(|w| w.kind != WaterbodyKind::Ocean) {
            let lake_cells = (0..state.mesh.cell_count as usize).filter(|&c| state.cells.waterbody_id[c] == w.id as i32).count();
            let lm = found.natural_landmarks.iter().find(|lm| lm.kind == NaturalLandmarkKind::Lake && lm.waterbody_id == Some(w.id));
            if lake_cells == 0 && w.polygon_rings.iter().all(|r| r.len() < 3) {
                continue;
            }
            let lm = lm.unwrap_or_else(|| panic!("lake {} is a landmark", w.id));
            lakes_seen += 1;
            if lake_cells > 0 {
                let c = lm.cell_id as usize;
                let on_lake = |c: usize| state.cells.waterbody_id[c] == w.id as i32;
                let shore = is_dry(state, c) && neighbours(state, c).iter().any(|&nb| on_lake(nb as usize));
                assert!(on_lake(c) || shore, "{} stands on its lake or its shore", lm.id);
            }
            assert!(!lm.outlines.is_empty() && lm.area_km2.is_some_and(|a| a > 0.0), "{} has an outline and an area", lm.id);
        }
        for lm in found.natural_landmarks.iter().filter(|lm| lm.kind == NaturalLandmarkKind::Lake) {
            let w = state.waterbodies.iter().find(|w| Some(w.id) == lm.waterbody_id).expect("a lake landmark names a waterbody");
            assert!(matches!(w.kind, WaterbodyKind::FreshwaterLake | WaterbodyKind::SaltwaterLake), "{} names a lake", lm.id);
        }
    }
    assert!(lakes_seen > 0, "the test worlds hold lakes");
}

#[test]
fn every_peak_is_a_high_summit_well_clear_of_the_other_peaks() {
    let mut peaks_seen = 0;
    for (state, found) in worlds() {
        let peaks: Vec<_> = found.natural_landmarks.iter().filter(|lm| lm.kind == NaturalLandmarkKind::Peak).collect();
        peaks_seen += peaks.len();
        let r = state.meta.planet_radius_meters;
        for (i, p) in peaks.iter().enumerate() {
            let c = p.cell_id as usize;
            let e = state.cells.elevation_meters[c];
            assert!(e >= 1_200.0 && is_dry(state, c), "{} is dry land of at least 1200 m", p.id);
            assert!(neighbours(state, c).iter().all(|&nb| state.cells.elevation_meters[nb as usize] <= e), "{} is a local summit", p.id);
            for q in &peaks[i + 1..] {
                assert!(haversine_meters(p.lon, p.lat, q.lon, q.lat, r) >= 45_000.0, "{} and {} are 45 km apart", p.id, q.id);
            }
        }
    }
    assert!(peaks_seen > 0, "the test worlds hold peaks");
}

#[test]
fn forest_tracts_are_separate_stands_of_forest() {
    for (state, found) in worlds() {
        let forests: Vec<_> = found.natural_landmarks.iter().filter(|lm| lm.kind == NaturalLandmarkKind::Forest).collect();
        assert!(!forests.is_empty(), "a world with forest yields forest tracts");
        let mut centres = HashSet::new();
        for f in forests {
            let c = f.cell_id as usize;
            assert!(is_dry(state, c) && is_forest(state, c), "{} is centred on forest", f.id);
            assert!(centres.insert(c), "{} shares its centre cell with another tract", f.id);
            assert!(!f.outlines.is_empty() && f.area_km2.is_some_and(|a| a > 0.0), "{} has an outline and an area", f.id);
        }
    }
}

#[test]
fn every_polity_label_sits_on_its_own_land() {
    for (state, _) in worlds() {
        let anchors = polity_label_anchors(state);
        for p in &state.polities {
            let owns_land = (0..state.mesh.cell_count as usize)
                .any(|c| state.cells.polity_id[c] as u32 == p.id && state.cells.elevation_meters[c] >= 0.0);
            let anchor = anchors.iter().find(|(id, _)| *id == p.id);
            assert_eq!(anchor.is_some(), owns_land, "polity {} has a label exactly when it holds land", p.id);
            if let Some((_, [lon, lat])) = anchor {
                let c = cell_at(state, *lon, *lat);
                assert_eq!(state.cells.polity_id[c] as u32, p.id, "polity {}'s label is on its land", p.id);
            }
        }
    }
}

#[test]
fn every_province_and_municipality_label_sits_on_its_own_dry_land() {
    for (state, _) in worlds() {
        for (anchors, ids) in [
            (province_label_anchors(state), &state.cells.province_id),
            (municipality_label_anchors(state), &state.cells.municipality_id),
        ] {
            let mut with_land: HashSet<u32> =
                (0..state.mesh.cell_count as usize).filter(|&c| is_dry(state, c) && ids[c] != 0).map(|c| ids[c] as u32).collect();
            for (id, [lon, lat]) in anchors {
                let c = cell_at(state, lon, lat);
                assert!(is_dry(state, c) && ids[c] as u32 == id, "region {id}'s label is on its dry land");
                assert!(with_land.remove(&id), "region {id} is labelled once");
            }
            assert!(with_land.is_empty(), "every region with dry land is labelled: {with_land:?}");
        }
    }
}

#[test]
fn territory_summaries_cover_every_polity_and_name_only_real_landmarks() {
    for (state, found) in worlds() {
        let geo = polity_geo_summaries(state);
        let summaries = territory_geography_summaries(state, &geo, &found.natural_landmarks);
        let ids: HashSet<&str> = found.natural_landmarks.iter().map(|lm| lm.id.as_str()).collect();
        for p in &state.polities {
            assert!(summaries.0.iter().any(|(k, _)| *k == format!("polity:{}", p.id)), "polity {} has a summary", p.id);
        }
        for (key, t) in &summaries.0 {
            for id in t.natural_landmark_ids.iter().flatten() {
                assert!(ids.contains(id.as_str()), "{key} names landmark {id}, which exists");
            }
            assert!(t.min_elev_m <= t.max_elev_m, "{key}'s elevation range is ordered");
        }
    }
}

fn neighbours(state: &WorldState, c: usize) -> &[u32] {
    let mesh = &state.mesh;
    &mesh.cell_neighbor_ids[mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize]
}

/// The cell whose centre is at `(lon, lat)`.
fn cell_at(state: &WorldState, lon: f64, lat: f64) -> usize {
    (0..state.mesh.cell_count as usize)
        .find(|&c| state.mesh.cell_lon[c] as f64 == lon && state.mesh.cell_lat[c] as f64 == lat)
        .expect("a label anchor is a cell centre")
}
