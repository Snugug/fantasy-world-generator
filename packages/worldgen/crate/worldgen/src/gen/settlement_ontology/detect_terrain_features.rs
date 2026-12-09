//! Port of packages/generator/src/settlement-ontology/detect-terrain-features.ts.

use crate::core::{DeityRank, InstitutionKind, Religion, ReligionForm, SettlementTerrainFeature, WorldState};
use crate::gen::det_geo::offset_lon_lat_meters;
use crate::gen::det_math::{det_cos, det_sin};
use crate::gen::spline::{sample_centripetal_catmull_rom, Point2D};
use fmg_js as js;

fn pick_pantheon_figure_tag(
    r: &Religion,
    features: &[SettlementTerrainFeature],
    elev: f64,
    land_trade: f64,
    sea_trade: f64,
) -> String {
    let lessers: Vec<_> = r.deities.iter().filter(|d| d.rank == DeityRank::Lesser).collect();
    let match_sphere = |needle: &str| lessers.iter().copied().find(|d| d.sphere.to_lowercase().contains(needle));
    let mut chosen = r.deities.first();
    if features.contains(&SettlementTerrainFeature::Harbor) {
        chosen = match_sphere("sea").or_else(|| match_sphere("trade")).or(chosen);
    } else if elev > 650.0 {
        chosen = match_sphere("forge").or_else(|| match_sphere("hunt")).or(chosen);
    } else if land_trade + sea_trade >= 0.9 {
        chosen = match_sphere("trade").or_else(|| match_sphere("sun")).or(chosen);
    } else {
        chosen = match_sphere("harvest").or(chosen);
    }
    match chosen {
        Some(c) => format!("{} ({})", c.name, r.name),
        None => r.name.clone(),
    }
}

pub fn primary_institution_kind_for(r: &Religion, population: f64, is_holy_site: bool) -> InstitutionKind {
    match r.form {
        ReligionForm::Discipline => {
            if is_holy_site {
                InstitutionKind::Temple
            } else {
                InstitutionKind::Monastery
            }
        }
        ReligionForm::Veneration => {
            if population >= 4_000.0 || is_holy_site {
                InstitutionKind::Necropolis
            } else {
                InstitutionKind::Shrine
            }
        }
        ReligionForm::Animism => {
            if population >= 8_000.0 || is_holy_site {
                InstitutionKind::Temple
            } else {
                InstitutionKind::Shrine
            }
        }
        ReligionForm::Mystery => {
            if is_holy_site {
                InstitutionKind::Temple
            } else {
                InstitutionKind::Shrine
            }
        }
        _ => {
            if population >= 1_200.0 || is_holy_site {
                InstitutionKind::Temple
            } else {
                InstitutionKind::Shrine
            }
        }
    }
}

pub fn religion_tag_for(
    r: &Religion,
    features: &[SettlementTerrainFeature],
    elev: f64,
    land_trade: f64,
    sea_trade: f64,
) -> String {
    if r.form == ReligionForm::Pantheon {
        return pick_pantheon_figure_tag(r, features, elev, land_trade, sea_trade);
    }
    if r.form == ReligionForm::Patron {
        if let Some(d) = r.deities.first() {
            return format!("{} ({})", d.name, r.name);
        }
    }
    r.name.clone()
}

pub fn detect_terrain_features(state: &WorldState, cell_id: usize) -> Vec<SettlementTerrainFeature> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let mut features: Vec<SettlementTerrainFeature> = Vec::new();
    let s = mesh.cell_neighbor_offsets[cell_id] as usize;
    let e = mesh.cell_neighbor_offsets[cell_id + 1] as usize;

    let mut ocean_neighbors = 0;
    let mut land_neighbors = 0;
    let mut max_relief = 0.0;
    let elev = cells.elevation_meters[cell_id] as f64;

    for i in s..e {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if cells.waterbody_id[nb] == 0 {
            ocean_neighbors += 1;
        } else {
            land_neighbors += 1;
        }
        max_relief = js::max(max_relief, (elev - js::max(0.0, cells.elevation_meters[nb] as f64)).abs());
    }

    let flux = cells.runoff_flux[cell_id] as f64;
    if ocean_neighbors > 0 {
        features.push(SettlementTerrainFeature::Harbor);
    }
    if ocean_neighbors > 0 && land_neighbors <= 1 {
        features.push(SettlementTerrainFeature::Island);
    }
    if flux > 12.0 {
        features.push(SettlementTerrainFeature::RiverCrossing);
    }
    if max_relief > 260.0 {
        features.push(SettlementTerrainFeature::Bluffs);
    }
    if elev < 65.0 && flux > 22.0 && ocean_neighbors > 0 {
        features.push(SettlementTerrainFeature::Canals);
    }

    features
}

pub fn build_settlement_boundary(
    lon: f64,
    lat: f64,
    population: f64,
    planet_radius_meters: f64,
    mut rng_next: impl FnMut() -> f64,
) -> Vec<Point2D> {
    // Realistic pre-industrial urban density ~8,000-14,000 people/km^2 + peri-urban margin
    let area_sq_meters = js::max(40_000.0, (population / 9500.0) * 1_000_000.0);
    let base_radius_m = (area_sq_meters / std::f64::consts::PI).sqrt();
    let vertices = 12.0;
    let mut control_pts: Vec<Point2D> = Vec::with_capacity(12);
    let mut i = 0.0;
    while i < vertices {
        let angle = (i / vertices) * std::f64::consts::PI * 2.0;
        let r = base_radius_m * (0.86 + rng_next() * 0.28);
        control_pts.push(offset_lon_lat_meters(lon, lat, det_cos(angle) * r, det_sin(angle) * r, planet_radius_meters));
        i += 1.0;
    }
    sample_centripetal_catmull_rom(&control_pts, 3.0, true)
}
