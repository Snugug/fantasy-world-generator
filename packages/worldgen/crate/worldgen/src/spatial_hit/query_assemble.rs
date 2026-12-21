//! Result assembly helpers for `query_features_at` (out-of-bounds ocean, water/admin/terrain
//! classification, and rail service summaries).

use super::rail_colors::collect_hit_rail_services;
use super::types::{classify_seismic_hazard, HitRailServiceSummary, HitTestResult};
use super::SpatialHitIndex;
use crate::core::{
    Biome, Culture, Municipality, Polity, Province, RailServiceKind, Route, RouteMedium,
    RuralLandUseKind, SeismicHazardLevel, Settlement, WaterbodyKind, WorldState, BIOMES,
};

pub(crate) fn build_out_of_bounds_ocean_result<'a>(
    index: &SpatialHitIndex,
    state: &'a WorldState,
    cell_id: usize,
    q_nx: f64,
    q_ny: f64,
    lon: f64,
    lat: f64,
) -> HitTestResult<'a> {
    let cells = &state.cells;
    let ocean_cell = index.find_closest_matching_cell(state, q_nx, q_ny, |c| cells.elevation_meters[c] < 0.0);
    let ref_id = ocean_cell.unwrap_or(cell_id);
    let elev = match ocean_cell {
        Some(oc) => cells.elevation_meters[oc] as f64,
        None => (-200.0_f64).min(cells.elevation_meters[cell_id] as f64),
    };
    HitTestResult {
        lon,
        lat,
        cell_id: ref_id as u32,
        elevation_meters: elev,
        temp_mean_c: cells.temp_mean_c[ref_id] as f64,
        precip_mm: cells.precip_mm[ref_id] as f64,
        biome: Biome::Ocean,
        waterbody_kind: Some(WaterbodyKind::Ocean),
        waterbody_id: None,
        polity: None,
        province: None,
        municipality: None,
        culture: None,
        cultures: Vec::new(),
        substrate_culture: None,
        religion: None,
        secondary_religion: None,
        religions: Vec::new(),
        languages: Vec::new(),
        settlement: None,
        ward: None,
        landmark: None,
        building: None,
        river: None,
        river_meta: None,
        waterfall: None,
        route: None,
        volcano: None,
        rural_land_use: RuralLandUseKind::None,
        rural_site: None,
        peri_urban_kind: None,
        peri_urban_label: None,
        peri_urban_form: None,
        peri_urban_good: None,
        peri_urban_produces: None,
        seismic_hazard: 0,
        seismic_hazard_level: SeismicHazardLevel::Minimal,
        tectonic_plate_name: None,
        route_service_kinds: None,
        route_has_express: None,
        rail_services: None,
    }
}

pub(crate) struct WaterClassification {
    pub biome: Biome,
    pub waterbody_kind: Option<WaterbodyKind>,
    pub waterbody_id: Option<u32>,
    pub is_water: bool,
}

pub(crate) fn classify_water(
    index: &SpatialHitIndex,
    state: &WorldState,
    cell_id: usize,
    surface_override: Option<Biome>,
) -> WaterClassification {
    let biome = surface_override
        .unwrap_or_else(|| BIOMES.get(state.cells.biome_id[cell_id] as usize).copied().unwrap_or(Biome::Ocean));
    let raw_wb = state.cells.waterbody_id.get(cell_id).copied().unwrap_or(-1);
    let waterbody_id = (biome == Biome::Lake && raw_wb >= 0).then_some(raw_wb as u32);
    let waterbody_kind = match biome {
        Biome::Ocean => Some(WaterbodyKind::Ocean),
        Biome::Lake => Some(if raw_wb >= 0 {
            index.waterbody_kind_by_id.get(&(raw_wb as u32)).copied().unwrap_or(WaterbodyKind::FreshwaterLake)
        } else {
            WaterbodyKind::FreshwaterLake
        }),
        _ => None,
    };
    let is_water = matches!(biome, Biome::Ocean | Biome::Lake);
    WaterClassification { biome, waterbody_kind, waterbody_id, is_water }
}

pub(crate) fn resolve_rail_extras(
    index: &SpatialHitIndex,
    state: &WorldState,
    best_route: Option<&Route>,
) -> (Option<Vec<RailServiceKind>>, Option<bool>, Option<Vec<HitRailServiceSummary>>) {
    match best_route {
        Some(rt) if rt.medium == RouteMedium::Rail => {
            let hit = collect_hit_rail_services(
                state,
                &index.route_by_id,
                &index.settlement_by_id,
                &index.rail_service_color_by_id,
                rt.id,
            );
            (Some(hit.route_service_kinds), hit.route_has_express.then_some(true), hit.rail_services)
        }
        _ => (None, None, None),
    }
}

pub(crate) fn resolve_admin_ids(
    state: &WorldState,
    cell_id: usize,
    best_settlement: Option<&Settlement>,
    water: &WaterClassification,
) -> (u32, u32, u32, u32) {
    let cells = &state.cells;
    let pid = if water.biome == Biome::Ocean { 0 } else { cells.polity_id[cell_id] as u32 };
    let prov_id = best_settlement
        .and_then(|s| s.province_id)
        .unwrap_or_else(|| if water.is_water && best_settlement.is_none() { 0 } else { cells.province_id[cell_id] as u32 });
    let muni_id = best_settlement
        .and_then(|s| s.municipality_id)
        .unwrap_or_else(|| if water.is_water && best_settlement.is_none() { 0 } else { cells.municipality_id[cell_id] as u32 });
    let cid = best_settlement
        .map(|s| s.culture_id)
        .unwrap_or_else(|| if !water.is_water { cells.culture_id[cell_id] as u32 } else { 0 });
    (pid, prov_id, muni_id, cid)
}

pub(crate) struct TerrainExtras<'a> {
    pub rural_land_use: RuralLandUseKind,
    pub seismic_hazard: u8,
    pub seismic_hazard_level: SeismicHazardLevel,
    pub tectonic_plate_name: Option<&'a str>,
    pub polity: Option<&'a Polity>,
    pub province: Option<&'a Province>,
    pub municipality: Option<&'a Municipality>,
    pub culture: Option<&'a Culture>,
}

pub(crate) fn resolve_terrain_extras<'a>(
    index: &'a SpatialHitIndex,
    state: &'a WorldState,
    cell_id: usize,
    is_dry: bool,
    admin: (u32, u32, u32, u32),
) -> TerrainExtras<'a> {
    let cells = &state.cells;
    let (pid, prov_id, muni_id, cid) = admin;
    let raw_lu = if is_dry {
        cells.rural_land_use.as_ref().and_then(|a| a.get(cell_id).copied()).unwrap_or(0)
    } else {
        0
    };
    let raw_seismic = cells.seismic_hazard.get(cell_id).copied().unwrap_or(0);
    let raw_plate = cells.plate_id.get(cell_id).copied().unwrap_or(0) as u32;
    TerrainExtras {
        rural_land_use: RuralLandUseKind::ALL.get(raw_lu as usize).copied().unwrap_or(RuralLandUseKind::None),
        seismic_hazard: raw_seismic,
        seismic_hazard_level: classify_seismic_hazard(raw_seismic),
        tectonic_plate_name: (raw_plate > 0)
            .then(|| index.plate_by_id.get(&raw_plate).map(|&i| state.tectonic_plates[i].name.as_str()))
            .flatten(),
        polity: (pid > 0).then(|| index.polity_by_id.get(&pid).map(|&i| &state.polities[i])).flatten(),
        province: (prov_id > 0).then(|| index.province_by_id.get(&prov_id).map(|&i| &state.provinces[i])).flatten(),
        municipality: (muni_id > 0)
            .then(|| index.municipality_by_id.get(&muni_id).map(|&i| &state.municipalities[i]))
            .flatten(),
        culture: (cid > 0).then(|| index.culture_by_id.get(&cid).map(|&i| &state.cultures[i])).flatten(),
    }
}
