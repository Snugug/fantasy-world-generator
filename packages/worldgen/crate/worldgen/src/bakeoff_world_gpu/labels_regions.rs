//! Centered region label builders (`country-labels`, `province-labels`, `municipality-labels`)
//! matching `c71a779d` priorities, collision scales, min/max zooms, and 5-shift `REALM_TITLE_SHIFTS`.

use crate::bakeoff_tiles::GlyphRun;
use super::label_mesh::{measure_text, GlyphMeshBuilder};
use super::labels::{GpuLabelRecord, SYMBOL_KIND_TEXT};
use super::labels_monotonic::REALM_TITLE_SHIFTS;
use super::studio_layers::StudioLayerId;
use crate::bakeoff_tiles::GlyphMetricsTable;
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::loaded_world::LoadedWorld;
use crate::summaries::label_anchors::polity_label_anchors;
use rustc_hash::FxHashMap;

/// One region's label: its text, its anchor, and the region's id and place in the feature order.
#[derive(Clone, Copy)]
struct RegionLabel<'p> {
    text: &'p str,
    nx: f32,
    ny: f32,
    entity_id: u32,
    feature_order: u32,
}

/// How one class of region label is set: its layer, type size, halo and tracking, how far its
/// collision box is scaled, its priority and zoom range, its category, and the vertical shifts it is
/// tried at (in label heights).
#[derive(Clone, Copy)]
struct RegionLabelStyle<'p> {
    layer: StudioLayerId,
    font_size: f64,
    halo: f32,
    tracking: f64,
    collision_scale: f64,
    priority: f32,
    min_zoom: f32,
    max_zoom: f32,
    category: u32,
    shifts: &'p [f64],
}

fn push_centered_region_label(
    label: RegionLabel<'_>,
    style: RegionLabelStyle<'_>,
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    let RegionLabelStyle {
        layer, font_size, halo, tracking, collision_scale, priority, min_zoom, max_zoom, category, shifts,
    } = style;
    let RegionLabel { text, nx, ny, entity_id, feature_order } = label;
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
            builder.push_text_run(
                atlas, [nx, ny],
                GlyphRun { text, start_x: -adv * 0.5, baseline_y: font_size * 0.34 + dy, font_size, tracking },
                params,
            );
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
            RegionLabel { text: &p.name, nx: nx as f32, ny: ny as f32, entity_id: p.id, feature_order: fi as u32 },
            RegionLabelStyle {
                layer: StudioLayerId::CountryLabels, font_size: 21.0, halo: 3.2, tracking: 2.4 * (21.0 / 24.0),
                collision_scale: 1.0, priority: 100.0, min_zoom: 0.0, max_zoom: 22.0, category: 5,
                shifts: &REALM_TITLE_SHIFTS,
            },
            atlas, builder, records,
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
            RegionLabel { text: &upper, nx: nx as f32, ny: ny as f32, entity_id: id, feature_order: fi as u32 },
            RegionLabelStyle {
                layer: StudioLayerId::ProvinceLabels, font_size: 15.5, halo: 2.7, tracking: 1.6,
                collision_scale: 0.95, priority: 60.0, min_zoom: 4.0, max_zoom: 12.5, category: 6, shifts: &[0.0],
            },
            atlas, builder, records,
        );
    }
    let muni_names: FxHashMap<u32, &str> = world.state.municipalities.iter().map(|m| (m.id, m.name.as_str())).collect();
    for (fi, chunk) in world.municipality_label_anchors().as_chunks::<3>().0.iter().enumerate() {
        let id = chunk[0].round() as u32;
        let Some(&name) = muni_names.get(&id) else { continue };
        let [nx, ny] = lon_lat_to_mercator_normalized(chunk[1], chunk[2]);
        push_centered_region_label(
            RegionLabel { text: name, nx: nx as f32, ny: ny as f32, entity_id: id, feature_order: fi as u32 },
            RegionLabelStyle {
                layer: StudioLayerId::MunicipalityLabels, font_size: 12.8, halo: 2.4, tracking: 0.35,
                collision_scale: 0.92, priority: 15.0, min_zoom: 5.8, max_zoom: 13.5, category: 7, shifts: &[0.0],
            },
            atlas, builder, records,
        );
    }
}
