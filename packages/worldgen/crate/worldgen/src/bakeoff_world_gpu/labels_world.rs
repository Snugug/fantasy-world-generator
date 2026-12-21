//! Per-layer world SDF symbol builders for all 9 world-level symbol layers:
//! `country-labels`, `city-labels`, `province-labels`, `municipality-labels`,
//! `natural-landmarks`, `volcanoes`, `waterfall-labels`, `mines-quarries`, `rural-sites`.

use super::label_mesh::{measure_text, GlyphMeshBuilder};
use super::labels::{GpuLabelRecord, SYMBOL_KIND_ICON, SYMBOL_KIND_TEXT};
use super::studio_layers::{
    StudioLayerId, NATURAL_MARKER_CHARS, RURAL_SITE_MARKER_CHARS, VOLCANO_ACTIVE_CHAR, VOLCANO_DORMANT_CHAR,
};
use crate::bakeoff_tiles::{GlyphMetricsTable, RANK_MARKER_CHARS};
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::rural_economy::{RuralSiteCategory, RuralSiteKind};
use crate::core::tectonics::VolcanoActivity;
use crate::core::AdministrativeTier;
use crate::gen::natural_landmarks::{extract_natural_landmarks, NaturalLandmarkKind};
use crate::loaded_world::LoadedWorld;
use crate::summaries::label_anchors::polity_label_anchors;
use rustc_hash::FxHashMap;

struct PointSymbolSpec<'a> {
    name: &'a str,
    nx: f32,
    ny: f32,
    layer: StudioLayerId,
    entity_id: u32,
    marker: char,
    icon_size: f64,
    icon_cat: u32,
    icon_prio: f32,
    icon_min_z: f32,
    icon_max_z: f32,
    font_size: f64,
    text_cat: u32,
    text_prio: f32,
    text_min_z: f32,
    text_max_z: f32,
    halo: f32,
}

fn push_point_icon_and_text(
    spec: &PointSymbolSpec<'_>,
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    let half_icon = spec.icon_size * 0.5;
    let layer_id = spec.layer as u32;
    if let Some(g) = atlas.get(spec.marker) {
        let first_index = builder.indices.len() as u32;
        let h = half_icon as f32;
        builder.push_quad(
            spec.nx, spec.ny, -h, -h, h, h, [g.u0, g.v0, g.u1, g.v1],
            [spec.icon_size as f32, spec.halo, spec.icon_prio, spec.icon_cat as f32],
        );
        let pad = (half_icon * 0.88 + 0.5) as f32;
        records.push(GpuLabelRecord {
            anchor_nx: spec.nx, anchor_ny: spec.ny, half_w_px: pad, half_h_px: pad,
            priority: spec.icon_prio, min_zoom: spec.icon_min_z, max_zoom: spec.icon_max_z,
            category: spec.icon_cat, first_index, index_count: 6, is_ocean_pass: 0,
            layer_id, entity_id: spec.entity_id, symbol_kind: SYMBOL_KIND_ICON, _pad0: 0, _pad1: 0,
        });
    }
    if spec.name.is_empty() {
        return;
    }
    let adv = measure_text(spec.name, atlas, spec.font_size, 0.0);
    let baseline_y = -(half_icon + 3.6);
    let params = [spec.font_size as f32, spec.halo, spec.text_prio, spec.text_cat as f32];
    let (first_index, index_count) =
        builder.push_text_run(atlas, [spec.nx, spec.ny], spec.name, -adv * 0.5, baseline_y, spec.font_size, 0.0, params);
    if index_count > 0 {
        records.push(GpuLabelRecord {
            anchor_nx: spec.nx, anchor_ny: spec.ny,
            half_w_px: (adv * 0.5 + 3.5) as f32, half_h_px: (spec.font_size * 0.55 + 2.0) as f32,
            priority: spec.text_prio, min_zoom: spec.text_min_z, max_zoom: spec.text_max_z,
            category: spec.text_cat, first_index, index_count, is_ocean_pass: 0,
            layer_id, entity_id: spec.entity_id, symbol_kind: SYMBOL_KIND_TEXT, _pad0: 0, _pad1: 0,
        });
    }
}

#[allow(clippy::too_many_arguments)]
fn push_centered_region_label(
    text: &str,
    nx: f32,
    ny: f32,
    layer: StudioLayerId,
    entity_id: u32,
    font_size: f64,
    halo: f32,
    tracking: f64,
    pad_scale: f64,
    priority: f32,
    min_zoom: f32,
    max_zoom: f32,
    category: u32,
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    if text.is_empty() {
        return;
    }
    let adv = measure_text(text, atlas, font_size, tracking);
    let params = [font_size as f32, halo, priority, category as f32];
    let (first_index, index_count) =
        builder.push_text_run(atlas, [nx, ny], text, -adv * 0.5, font_size * 0.34, font_size, tracking, params);
    if index_count > 0 {
        records.push(GpuLabelRecord {
            anchor_nx: nx, anchor_ny: ny,
            half_w_px: (adv * 0.5 + 8.0 * pad_scale) as f32,
            half_h_px: (font_size * 0.65 + 5.0 * pad_scale) as f32,
            priority, min_zoom, max_zoom, category, first_index, index_count, is_ocean_pass: 0,
            layer_id: layer as u32, entity_id, symbol_kind: SYMBOL_KIND_TEXT, _pad0: 0, _pad1: 0,
        });
    }
}

pub(super) fn append_country_labels(
    world: &LoadedWorld,
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    let anchors: FxHashMap<u32, [f64; 2]> = polity_label_anchors(&world.state).into_iter().collect();
    for p in &world.state.polities {
        let Some(&[lon, lat]) = anchors.get(&p.id) else { continue };
        let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
        push_centered_region_label(
            &p.name, nx as f32, ny as f32, StudioLayerId::CountryLabels, p.id,
            21.0, 3.2, 2.4 * (21.0 / 24.0), 1.0, 160.0, 0.0, 22.0, 5, atlas, builder, records,
        );
    }
}

pub(super) fn append_province_and_muni_labels(
    world: &LoadedWorld,
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    let prov_names: FxHashMap<u32, &str> = world.state.provinces.iter().map(|p| (p.id, p.name.as_str())).collect();
    for chunk in world.province_label_anchors().chunks_exact(3) {
        let id = chunk[0].round() as u32;
        let Some(&name) = prov_names.get(&id) else { continue };
        let [nx, ny] = lon_lat_to_mercator_normalized(chunk[1], chunk[2]);
        let upper = name.to_uppercase();
        push_centered_region_label(
            &upper, nx as f32, ny as f32, StudioLayerId::ProvinceLabels, id,
            15.5, 2.7, 1.6, 0.95, 32.0, 4.8, 12.5, 6, atlas, builder, records,
        );
    }
    let muni_names: FxHashMap<u32, &str> = world.state.municipalities.iter().map(|m| (m.id, m.name.as_str())).collect();
    for chunk in world.municipality_label_anchors().chunks_exact(3) {
        let id = chunk[0].round() as u32;
        let Some(&name) = muni_names.get(&id) else { continue };
        let [nx, ny] = lon_lat_to_mercator_normalized(chunk[1], chunk[2]);
        push_centered_region_label(
            name, nx as f32, ny as f32, StudioLayerId::MunicipalityLabels, id,
            12.8, 2.4, 0.35, 0.92, 24.0, 5.8, 13.5, 7, atlas, builder, records,
        );
    }
}

pub(super) fn append_city_labels(
    world: &LoadedWorld,
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    for s in &world.state.settlements {
        let is_cap = s.administrative_tier == AdministrativeTier::Capital;
        let rank: usize = match s.administrative_tier {
            AdministrativeTier::Capital => 4,
            AdministrativeTier::Provincial => 3,
            AdministrativeTier::Municipal => 2,
            AdministrativeTier::None => 1,
        };
        let (icon_size, halo, font_size) = match rank {
            4 => (14.0, 3.2, 19.0),
            3 => (13.2, 3.0, 16.8),
            2 => (12.5, 2.7, 15.2),
            _ => (12.0, 2.6, 14.0),
        };
        let jitter = (s.id.wrapping_mul(2_654_435_761) as f64 / 4_294_967_296.0) * 0.99;
        let (text_prio, icon_prio) = match rank {
            4 => (210.0 + jitter as f32, 220.0 + jitter as f32),
            3 => (125.0 + jitter as f32, 135.0 + jitter as f32),
            2 => (95.0 + jitter as f32, 105.0 + jitter as f32),
            _ => (38.0 + jitter as f32, 42.0 + jitter as f32),
        };
        let min_z = if is_cap { 0.0 } else { 4.0 };
        let [nx, ny] = lon_lat_to_mercator_normalized(s.lon, s.lat);
        push_point_icon_and_text(
            &PointSymbolSpec {
                name: &s.name, nx: nx as f32, ny: ny as f32, layer: StudioLayerId::CityLabels, entity_id: s.id,
                marker: RANK_MARKER_CHARS[rank - 1], icon_size, icon_cat: 10 + rank as u32,
                icon_prio, icon_min_z: min_z, icon_max_z: 11.0,
                font_size, text_cat: rank as u32, text_prio, text_min_z: min_z, text_max_z: 14.5, halo,
            },
            atlas, builder, records,
        );
    }
}

pub(super) fn append_volcano_and_waterfall_labels(
    world: &LoadedWorld,
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    for v in &world.state.volcanoes {
        let active = v.activity == VolcanoActivity::Active;
        let prio = (if active { 80.0 } else { 50.0 } + v.elevation_meters * 0.001) as f32;
        let [nx, ny] = lon_lat_to_mercator_normalized(v.lon, v.lat);
        push_point_icon_and_text(
            &PointSymbolSpec {
                name: &v.name, nx: nx as f32, ny: ny as f32, layer: StudioLayerId::Volcanoes, entity_id: v.id,
                marker: if active { VOLCANO_ACTIVE_CHAR } else { VOLCANO_DORMANT_CHAR },
                icon_size: 12.8, icon_cat: if active { 33 } else { 32 }, icon_prio: prio + 5.0,
                icon_min_z: 0.0, icon_max_z: 22.0, font_size: if active { 13.0 } else { 12.4 },
                text_cat: if active { 31 } else { 30 }, text_prio: prio, text_min_z: 5.0, text_max_z: 22.0, halo: 1.85,
            },
            atlas, builder, records,
        );
    }
    for wf in world.state.waterfalls.as_deref().unwrap_or(&[]) {
        let min_z = if wf.blocks_navigation { 5.6 } else { 7.2 };
        let [nx, ny] = lon_lat_to_mercator_normalized(wf.lon, wf.lat);
        push_point_icon_and_text(
            &PointSymbolSpec {
                name: &wf.name, nx: nx as f32, ny: ny as f32, layer: StudioLayerId::WaterfallLabels, entity_id: wf.id,
                marker: NATURAL_MARKER_CHARS[3], icon_size: 12.8, icon_cat: 73, icon_prio: 48.0,
                icon_min_z: min_z, icon_max_z: 22.0, font_size: 12.5, text_cat: 63, text_prio: 45.0,
                text_min_z: min_z.max(4.0), text_max_z: 22.0, halo: 1.9,
            },
            atlas, builder, records,
        );
    }
}

pub(super) fn append_natural_landmark_labels(
    world: &LoadedWorld,
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    let nl = world
        .natural_landmarks
        .get_or_init(|| extract_natural_landmarks(&world.state));
    for (idx, lm) in nl.natural_landmarks.iter().enumerate() {
        let (cat, prio, min_z, marker) = match lm.kind {
            NaturalLandmarkKind::Peak => {
                let elev = lm.elevation_meters.unwrap_or(0.0);
                let (p, z) = if elev >= 3200.0 { (78.0, 3.0) } else if elev >= 2200.0 { (64.0, 4.0) } else { (50.0, 5.0) };
                (60u32, p, z, NATURAL_MARKER_CHARS[0])
            }
            NaturalLandmarkKind::Forest => {
                let area = lm.area_km2.unwrap_or(0.0);
                let (p, z) = if area >= 6000.0 { (72.0, 3.0) } else if area >= 3000.0 { (60.0, 5.0) } else { (48.0, 6.0) };
                (61u32, p, z, NATURAL_MARKER_CHARS[1])
            }
            NaturalLandmarkKind::Lake => {
                let area = lm.area_km2.unwrap_or(0.0);
                let (p, z) = if area >= 1800.0 { (74.0, 3.0) } else if area >= 450.0 { (62.0, 4.0) } else { (50.0, 5.0) };
                (62u32, p, z, NATURAL_MARKER_CHARS[2])
            }
        };
        let [nx, ny] = lon_lat_to_mercator_normalized(lm.lon, lm.lat);
        push_point_icon_and_text(
            &PointSymbolSpec {
                name: &lm.name, nx: nx as f32, ny: ny as f32, layer: StudioLayerId::NaturalLandmarks,
                entity_id: idx as u32, marker, icon_size: 12.8, icon_cat: cat + 10, icon_prio: prio + 5.0,
                icon_min_z: min_z, icon_max_z: 22.0, font_size: 12.5, text_cat: cat, text_prio: prio,
                text_min_z: min_z.max(4.0), text_max_z: 22.0, halo: 1.9,
            },
            atlas, builder, records,
        );
    }
}

pub(super) fn append_rural_and_mine_labels(
    world: &LoadedWorld,
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    for s in world.state.rural_sites.as_deref().unwrap_or(&[]) {
        let [nx, ny] = lon_lat_to_mercator_normalized(s.lon, s.lat);
        let (layer, text_cat, prio, icon_min_z) = if s.category == RuralSiteCategory::Mining {
            let p = if s.kind == RuralSiteKind::Mine { 20.0 } else { 17.0 };
            (StudioLayerId::MinesQuarries, 43u32, p, 4.0)
        } else {
            let cat = match s.category {
                RuralSiteCategory::Agriculture => 40,
                RuralSiteCategory::Orchard => 41,
                RuralSiteCategory::Livestock => 42,
                _ => 44,
            };
            let ind = s.category == RuralSiteCategory::Industry;
            (StudioLayerId::RuralSites, cat, if ind { 14.0 } else { 10.0 }, if ind { 4.0 } else { 5.0 })
        };
        push_point_icon_and_text(
            &PointSymbolSpec {
                name: &s.name, nx: nx as f32, ny: ny as f32, layer, entity_id: s.id,
                marker: RURAL_SITE_MARKER_CHARS[(text_cat - 40) as usize], icon_size: 13.0,
                icon_cat: text_cat + 10, icon_prio: prio + 2.0, icon_min_z, icon_max_z: 14.0,
                font_size: 12.2, text_cat, text_prio: prio, text_min_z: 6.5, text_max_z: 14.0, halo: 1.85,
            },
            atlas, builder, records,
        );
    }
}
