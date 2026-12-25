//! Centered region label builders (`country-labels`, `province-labels`, `municipality-labels`)
//! matching `c71a779d` priorities, collision scales, min/max zooms, and 5-shift `REALM_TITLE_SHIFTS`.

use super::label_mesh::{measure_text, GlyphMeshBuilder};
use super::labels::{GpuLabelRecord, SYMBOL_KIND_TEXT};
use super::labels_monotonic::REALM_TITLE_SHIFTS;
use super::studio_layers::StudioLayerId;
use crate::bakeoff_tiles::GlyphMetricsTable;
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::loaded_world::LoadedWorld;
use crate::summaries::label_anchors::polity_label_anchors;
use rustc_hash::FxHashMap;

#[allow(clippy::too_many_arguments)]
fn push_centered_region_label(
    text: &str,
    nx: f32,
    ny: f32,
    layer: StudioLayerId,
    entity_id: u32,
    feature_order: u32,
    font_size: f64,
    halo: f32,
    tracking: f64,
    collision_scale: f64,
    priority: f32,
    min_zoom: f32,
    max_zoom: f32,
    category: u32,
    shifts: &[f64],
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    if text.is_empty() {
        return;
    }
    let adv = measure_text(text, atlas, font_size, tracking);
    let half_w = (adv * 0.5 + 8.0) * collision_scale;
    let half_h = (font_size * 0.65 + 5.0) * collision_scale;
    let params = [font_size as f32, halo, priority, category as f32];
    let first_index = builder.indices.len() as u32;
    let mut per_slot_count = 0u32;
    for &mult in shifts {
        let dy = mult * half_h;
        let (_, cnt) =
            builder.push_text_run(atlas, [nx, ny], text, -adv * 0.5, font_size * 0.34 + dy, font_size, tracking, params);
        per_slot_count = cnt;
    }
    if per_slot_count > 0 {
        records.push(GpuLabelRecord {
            anchor_nx: nx,
            anchor_ny: ny,
            half_w_px: half_w as f32,
            half_h_px: half_h as f32,
            priority,
            min_zoom,
            max_zoom,
            category,
            first_index,
            index_count: per_slot_count,
            is_ocean_pass: 0,
            layer_id: layer as u32,
            entity_id,
            symbol_kind: SYMBOL_KIND_TEXT,
            _pad0: GpuLabelRecord::pack_meta(shifts.len() as u32, false, feature_order),
            _pad1: (adv as f32).to_bits(),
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
    for (fi, p) in world.state.polities.iter().enumerate() {
        let Some(&[lon, lat]) = anchors.get(&p.id) else { continue };
        let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
        push_centered_region_label(
            &p.name, nx as f32, ny as f32, StudioLayerId::CountryLabels, p.id, fi as u32,
            21.0, 3.2, 2.4 * (21.0 / 24.0), 1.0, 100.0, 0.0, 22.0, 5, &REALM_TITLE_SHIFTS, atlas, builder, records,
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
    for (fi, chunk) in world.province_label_anchors().as_chunks::<3>().0.iter().enumerate() {
        let id = chunk[0].round() as u32;
        let Some(&name) = prov_names.get(&id) else { continue };
        let [nx, ny] = lon_lat_to_mercator_normalized(chunk[1], chunk[2]);
        let upper = name.to_uppercase();
        push_centered_region_label(
            &upper, nx as f32, ny as f32, StudioLayerId::ProvinceLabels, id, fi as u32,
            15.5, 2.7, 1.6, 0.95, 60.0, 4.0, 12.5, 6, &[0.0], atlas, builder, records,
        );
    }
    let muni_names: FxHashMap<u32, &str> = world.state.municipalities.iter().map(|m| (m.id, m.name.as_str())).collect();
    for (fi, chunk) in world.municipality_label_anchors().as_chunks::<3>().0.iter().enumerate() {
        let id = chunk[0].round() as u32;
        let Some(&name) = muni_names.get(&id) else { continue };
        let [nx, ny] = lon_lat_to_mercator_normalized(chunk[1], chunk[2]);
        push_centered_region_label(
            name, nx as f32, ny as f32, StudioLayerId::MunicipalityLabels, id, fi as u32,
            12.8, 2.4, 0.35, 0.92, 15.0, 5.8, 13.5, 7, &[0.0], atlas, builder, records,
        );
    }
}
