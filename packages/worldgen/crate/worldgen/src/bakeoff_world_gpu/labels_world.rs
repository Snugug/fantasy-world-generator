//! Per-layer world SDF symbol builders for all 9 world-level symbol layers matching `c71a779d`
//! priorities, prominence thresholds, min/max zooms, 4-way point label placements, and 5-shift
//! realm title placements (`REALM_TITLE_SHIFTS`).

use crate::bakeoff_tiles::GlyphRun;
use super::label_mesh::{measure_text, GlyphMeshBuilder};
use super::labels::{GpuLabelRecord, SYMBOL_KIND_ICON, SYMBOL_KIND_TEXT};
use super::labels_monotonic::{point_label_text_origins, MonotonicCandidate};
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
use rustc_hash::FxHashMap;

pub(super) struct PointDraft {
    name: String,
    nx: f32,
    ny: f32,
    layer: StudioLayerId,
    entity_id: u32,
    feature_order: u32,
    marker: char,
    icon_size: f64,
    icon_cat: u32,
    priority: f32,
    icon_max_z: f32,
    font_size: f64,
    text_cat: u32,
    text_min_z_floor: u32,
    text_max_z: f32,
    halo: f32,
}

fn push_point_draft(
    drafts: &mut Vec<PointDraft>,
    cands: &mut Vec<MonotonicCandidate>,
    draft: PointDraft,
    [nx64, ny64]: [f64; 2],
    layer_rank: u8,
    base_min_zoom: u32,
    priority64: f64,
) {
    let base_rad_px = draft.icon_size * 0.5 * 0.88 + 0.5;
    cands.push(MonotonicCandidate {
        nx: nx64,
        ny: ny64,
        base_min_zoom,
        layer_rank,
        priority: priority64,
        feature_index: draft.feature_order,
        base_rad_px,
        appear_zoom: 15,
    });
    drafts.push(draft);
}

fn collect_city_drafts(world: &LoadedWorld, drafts: &mut Vec<PointDraft>, cands: &mut Vec<MonotonicCandidate>) {
    for (fi, s) in world.state.settlements.iter().enumerate() {
        if s.name.is_empty() {
            continue;
        }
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
        let prio64 = if is_cap { 40.0 } else { 20.0 + jitter };
        let [nx, ny] = lon_lat_to_mercator_normalized(s.lon, s.lat);
        push_point_draft(
            drafts, cands,
            PointDraft {
                name: s.name.clone(), nx: nx as f32, ny: ny as f32, layer: StudioLayerId::CityLabels,
                entity_id: s.id, feature_order: fi as u32, marker: RANK_MARKER_CHARS[rank - 1], icon_size,
                icon_cat: 10 + rank as u32, priority: prio64 as f32, icon_max_z: 11.0, font_size,
                text_cat: rank as u32, text_min_z_floor: 0, text_max_z: 14.5, halo,
            },
            [nx, ny], 0, if is_cap { 0 } else { 4 }, prio64,
        );
    }
}

fn collect_volcano_and_waterfall_drafts(
    world: &LoadedWorld,
    drafts: &mut Vec<PointDraft>,
    cands: &mut Vec<MonotonicCandidate>,
) {
    for (fi, v) in world.state.volcanoes.iter().enumerate() {
        if v.name.is_empty() {
            continue;
        }
        let active = v.activity == VolcanoActivity::Active;
        let prio64 = if active { 100.0 } else { 50.0 } + v.elevation_meters * 0.01;
        let [nx, ny] = lon_lat_to_mercator_normalized(v.lon, v.lat);
        push_point_draft(
            drafts, cands,
            PointDraft {
                name: v.name.clone(), nx: nx as f32, ny: ny as f32, layer: StudioLayerId::Volcanoes,
                entity_id: v.id, feature_order: fi as u32,
                marker: if active { VOLCANO_ACTIVE_CHAR } else { VOLCANO_DORMANT_CHAR },
                icon_size: 12.8, icon_cat: if active { 33 } else { 32 }, priority: prio64 as f32,
                icon_max_z: 22.0, font_size: if active { 13.0 } else { 12.4 },
                text_cat: if active { 31 } else { 30 }, text_min_z_floor: 5, text_max_z: 22.0, halo: 1.85,
            },
            [nx, ny], 1, 0, prio64,
        );
    }
    for (fi, wf) in world.state.waterfalls.as_deref().unwrap_or(&[]).iter().enumerate() {
        if wf.name.is_empty() {
            continue;
        }
        let base_min_z = if wf.blocks_navigation { 5 } else { 7 };
        let [nx, ny] = lon_lat_to_mercator_normalized(wf.lon, wf.lat);
        push_point_draft(
            drafts, cands,
            PointDraft {
                name: wf.name.clone(), nx: nx as f32, ny: ny as f32, layer: StudioLayerId::WaterfallLabels,
                entity_id: wf.id, feature_order: fi as u32, marker: NATURAL_MARKER_CHARS[3],
                icon_size: 12.8, icon_cat: 73, priority: 63.0, icon_max_z: 22.0, font_size: 12.5,
                text_cat: 63, text_min_z_floor: 4, text_max_z: 22.0, halo: 1.9,
            },
            [nx, ny], 2, base_min_z, 63.0,
        );
    }
}

fn collect_natural_landmark_drafts(
    world: &LoadedWorld,
    drafts: &mut Vec<PointDraft>,
    cands: &mut Vec<MonotonicCandidate>,
) {
    let mut lake_cells: FxHashMap<i32, usize> = FxHashMap::default();
    for &wid in world.state.cells.waterbody_id.iter() {
        if wid > 0 {
            *lake_cells.entry(wid).or_insert(0) += 1;
        }
    }
    let nl = world.natural_landmarks.get_or_init(|| extract_natural_landmarks(&world.state));
    for (idx, lm) in nl.natural_landmarks.iter().enumerate() {
        if lm.name.is_empty() {
            continue;
        }
        let (cat, prio64, base_min_z, marker) = match lm.kind {
            NaturalLandmarkKind::Peak => {
                let elev = lm.elevation_meters.unwrap_or(0.0);
                let (p, z) = if elev >= 3200.0 { (78.0, 3) } else if elev >= 2200.0 { (64.0, 4) } else { (50.0, 5) };
                (60u32, p, z, NATURAL_MARKER_CHARS[0])
            }
            NaturalLandmarkKind::Forest => {
                let area = lm.area_km2.unwrap_or(0.0);
                let (p, z) = if area >= 6000.0 { (72.0, 3) } else if area >= 3000.0 { (60.0, 5) } else { (48.0, 6) };
                (61u32, p, z, NATURAL_MARKER_CHARS[1])
            }
            NaturalLandmarkKind::Lake => {
                let area = lm.area_km2.unwrap_or(0.0);
                let cc = lm.waterbody_id.and_then(|wid| lake_cells.get(&(wid as i32)).copied()).unwrap_or(0);
                let (p, z) = if area >= 1800.0 || cc >= 8 { (74.0, 3) } else if area >= 450.0 || cc >= 3 { (62.0, 4) } else { (50.0, 5) };
                (62u32, p, z, NATURAL_MARKER_CHARS[2])
            }
        };
        let [nx, ny] = lon_lat_to_mercator_normalized(lm.lon, lm.lat);
        push_point_draft(
            drafts, cands,
            PointDraft {
                name: lm.name.clone(), nx: nx as f32, ny: ny as f32, layer: StudioLayerId::NaturalLandmarks,
                entity_id: idx as u32, feature_order: idx as u32, marker, icon_size: 12.8, icon_cat: cat + 10,
                priority: prio64 as f32, icon_max_z: 22.0, font_size: 12.5, text_cat: cat,
                text_min_z_floor: 4, text_max_z: 22.0, halo: 1.9,
            },
            [nx, ny], 3, base_min_z, prio64,
        );
    }
}

fn collect_rural_and_mine_drafts(
    world: &LoadedWorld,
    drafts: &mut Vec<PointDraft>,
    cands: &mut Vec<MonotonicCandidate>,
) {
    let sites = world.state.rural_sites.as_deref().unwrap_or(&[]);
    let mines = sites.iter().filter(|s| s.category == RuralSiteCategory::Mining && !s.name.is_empty());
    for (mine_idx, s) in (0u32..).zip(mines) {
        let prio64 = if s.kind == RuralSiteKind::Mine { 76.0 } else { 68.0 };
        let [nx, ny] = lon_lat_to_mercator_normalized(s.lon, s.lat);
        push_point_draft(
            drafts, cands,
            PointDraft {
                name: s.name.clone(), nx: nx as f32, ny: ny as f32, layer: StudioLayerId::MinesQuarries,
                entity_id: s.id, feature_order: mine_idx, marker: RURAL_SITE_MARKER_CHARS[3], icon_size: 13.0,
                icon_cat: 53, priority: prio64 as f32, icon_max_z: 14.0, font_size: 12.2, text_cat: 43,
                text_min_z_floor: 6, text_max_z: 14.0, halo: 1.85,
            },
            [nx, ny], 4, 4, prio64,
        );
    }
    let others = sites.iter().filter(|s| s.category != RuralSiteCategory::Mining && !s.name.is_empty());
    for (rural_idx, s) in (0u32..).zip(others) {
        let cat = match s.category {
            RuralSiteCategory::Agriculture => 40,
            RuralSiteCategory::Orchard => 41,
            RuralSiteCategory::Livestock => 42,
            _ => 44,
        };
        let ind = s.category == RuralSiteCategory::Industry;
        let (prio64, base_min_z) = if ind { (65.0, 4) } else { (45.0, 5) };
        let [nx, ny] = lon_lat_to_mercator_normalized(s.lon, s.lat);
        push_point_draft(
            drafts, cands,
            PointDraft {
                name: s.name.clone(), nx: nx as f32, ny: ny as f32, layer: StudioLayerId::RuralSites,
                entity_id: s.id, feature_order: rural_idx, marker: RURAL_SITE_MARKER_CHARS[(cat - 40) as usize],
                icon_size: 13.0, icon_cat: cat + 10, priority: prio64 as f32, icon_max_z: 14.0, font_size: 12.2,
                text_cat: cat, text_min_z_floor: 6, text_max_z: 14.0, halo: 1.85,
            },
            [nx, ny], 5, base_min_z, prio64,
        );
    }
}

pub(super) fn collect_world_point_drafts(world: &LoadedWorld) -> (Vec<PointDraft>, Vec<MonotonicCandidate>) {
    let mut drafts = Vec::new();
    let mut cands = Vec::new();
    collect_city_drafts(world, &mut drafts, &mut cands);
    collect_volcano_and_waterfall_drafts(world, &mut drafts, &mut cands);
    collect_natural_landmark_drafts(world, &mut drafts, &mut cands);
    collect_rural_and_mine_drafts(world, &mut drafts, &mut cands);
    (drafts, cands)
}

pub(super) fn emit_point_drafts(
    drafts: &[PointDraft],
    cands: &[MonotonicCandidate],
    atlas: &GlyphMetricsTable,
    builder: &mut GlyphMeshBuilder,
    records: &mut Vec<GpuLabelRecord>,
) {
    for (d, c) in drafts.iter().zip(cands.iter()) {
        let half_icon = d.icon_size * 0.5;
        let layer_id = d.layer as u32;
        if let Some(g) = atlas.get(d.marker) {
            let first_index = builder.indices.len() as u32;
            let h = half_icon as f32;
            builder.push_quad(
                [d.nx, d.ny],
                [-h, -h, h, h],
                [g.u0, g.v0, g.u1, g.v1],
                [d.icon_size as f32, d.halo, d.priority, d.icon_cat as f32],
            );
            let pad = (half_icon * 0.88 + 0.5) as f32;
            records.push(GpuLabelRecord {
                anchor_nx: d.nx, anchor_ny: d.ny, half_w_px: pad, half_h_px: pad,
                priority: d.priority, min_zoom: c.appear_zoom as f32, max_zoom: d.icon_max_z,
                category: d.icon_cat, first_index, index_count: 6, is_ocean_pass: 0,
                layer_id, entity_id: d.entity_id, symbol_kind: SYMBOL_KIND_ICON,
                _pad0: GpuLabelRecord::pack_meta(1, true, d.feature_order), _pad1: 0,
            });
        }
        let adv = measure_text(&d.name, atlas, d.font_size, 0.0);
        let params = [d.font_size as f32, d.halo, d.priority, d.text_cat as f32];
        let origins = point_label_text_origins(half_icon, d.font_size, adv);
        let first_index = builder.indices.len() as u32;
        let mut per_slot_count = 0u32;
        for (sx, by) in origins {
            let (_, cnt) = builder.push_text_run(
                atlas, [d.nx, d.ny],
                GlyphRun { text: &d.name, start_x: sx, baseline_y: by, font_size: d.font_size, tracking: 0.0 },
                params,
            );
            per_slot_count = cnt;
        }
        if per_slot_count > 0 {
            let text_min_z = c.appear_zoom.max(d.text_min_z_floor) as f32;
            records.push(GpuLabelRecord {
                anchor_nx: d.nx, anchor_ny: d.ny,
                half_w_px: (adv * 0.5 + 3.5) as f32, half_h_px: (d.font_size * 0.55 + 2.0) as f32,
                priority: d.priority, min_zoom: text_min_z, max_zoom: d.text_max_z,
                category: d.text_cat, first_index, index_count: per_slot_count, is_ocean_pass: 0,
                layer_id, entity_id: d.entity_id, symbol_kind: SYMBOL_KIND_TEXT,
                _pad0: GpuLabelRecord::pack_meta(4, false, d.feature_order),
                _pad1: (adv as f32).to_bits(),
            });
        }
    }
}
