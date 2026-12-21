//! SDF glyph quad builder, text measurement, and city micro-label builder shared by `labels.rs`
//! and `city_scene.rs`.

use super::labels::{GpuLabelRecord, SYMBOL_KIND_TEXT};
use super::studio_layers::StudioLayerId;
use crate::bakeoff_tiles::{GlyphMetricsTable, RawMesh};
use crate::core::city_geometry::{CityMicroLabel, CityMicroLabelKind};

#[derive(Default)]
pub(super) struct GlyphMeshBuilder {
    pub(super) verts: Vec<f32>,
    pub(super) indices: Vec<u32>,
    v_count: u32,
}

impl GlyphMeshBuilder {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn push_quad(
        &mut self,
        ax: f32,
        ay: f32,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        uv: [f32; 4],
        params: [f32; 4],
    ) {
        let [u0, v0, u1, v1] = uv;
        let [fs, halo, prio, cat] = params;
        let b = self.v_count;
        self.verts.extend_from_slice(&[
            ax, ay, x0, y0, u0, v0, fs, halo, prio, cat,
            ax, ay, x1, y0, u1, v0, fs, halo, prio, cat,
            ax, ay, x1, y1, u1, v1, fs, halo, prio, cat,
            ax, ay, x0, y1, u0, v1, fs, halo, prio, cat,
        ]);
        self.indices.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
        self.v_count += 4;
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn push_text_run(
        &mut self,
        atlas: &GlyphMetricsTable,
        anchor: [f32; 2],
        text: &str,
        start_x: f64,
        baseline_y: f64,
        font_size: f64,
        tracking: f64,
        params: [f32; 4],
    ) -> (u32, u32) {
        let first_index = self.indices.len() as u32;
        let base = f64::from(atlas.base_font_size);
        let pad = f64::from(atlas.atlas_pad);
        let scale = font_size / base;
        let mut cursor_x = start_x;
        for ch in text.chars() {
            let Some(g) = atlas.get(ch) else {
                cursor_x += (base / 3.0) * scale + tracking;
                continue;
            };
            let x0 = cursor_x + (f64::from(g.xoff) - pad) * scale;
            let y0 = baseline_y - (f64::from(g.yoff) + pad) * scale;
            let x1 = x0 + f64::from(g.width) * scale;
            let y1 = y0 + f64::from(g.height) * scale;
            self.push_quad(
                anchor[0],
                anchor[1],
                x0 as f32,
                y0 as f32,
                x1 as f32,
                y1 as f32,
                [g.u0, g.v0, g.u1, g.v1],
                params,
            );
            cursor_x += f64::from(g.xadvance) * scale + tracking;
        }
        (first_index, self.indices.len() as u32 - first_index)
    }

    pub(super) fn into_raw(self) -> RawMesh {
        RawMesh { vertices: self.verts, indices: self.indices }
    }
}

pub(super) fn measure_text(text: &str, atlas: &GlyphMetricsTable, font_size: f64, tracking: f64) -> f64 {
    let base = f64::from(atlas.base_font_size);
    let scale = font_size / base;
    let fallback = base * 0.5;
    let mut total = 0.0;
    let mut count = 0usize;
    for ch in text.chars() {
        let adv = atlas.get(ch).map(|g| f64::from(g.xadvance)).unwrap_or(fallback);
        total += adv * scale;
        count += 1;
    }
    if count > 1 {
        total += tracking * (count - 1) as f64;
    }
    total
}

pub(super) fn sort_label_records(records: &mut [GpuLabelRecord]) {
    records.sort_by(|a, b| {
        b.priority
            .total_cmp(&a.priority)
            .then_with(|| a.feature_order().cmp(&b.feature_order()))
            .then_with(|| b.symbol_kind.cmp(&a.symbol_kind))
            .then_with(|| a.first_index.cmp(&b.first_index))
    });
}

/// Builds city-local micro-label glyph mesh (`anchor_x/y` in city-local meters, Y-down) and
/// descending-priority `GpuLabelRecord`s (`anchor_nx/ny` in normalized Mercator for collision).
pub(super) fn build_city_micro_labels(
    labels: &[CityMicroLabel],
    origin_nx: f64,
    origin_ny: f64,
    merc_per_meter: f64,
    atlas: &GlyphMetricsTable,
) -> (Vec<GpuLabelRecord>, RawMesh) {
    let mut builder = GlyphMeshBuilder::default();
    let mut records = Vec::with_capacity(labels.len());
    for (fi, lbl) in labels.iter().enumerate() {
        if lbl.text.is_empty() {
            continue;
        }
        let is_ward = lbl.kind == CityMicroLabelKind::Ward;
        let upper;
        let text = if is_ward {
            upper = lbl.text.to_uppercase();
            upper.as_str()
        } else {
            lbl.text.as_str()
        };
        let (fs, halo, tracking, cat, min_z) = if is_ward {
            (15.5_f64, 2.8_f32, 1.8_f64, 20u32, lbl.min_zoom.max(14) as f32)
        } else {
            (16.5_f64, 2.9_f32, 0.35_f64, 21u32, lbl.min_zoom.max(15) as f32)
        };
        let rx = lbl.x_meters as f32;
        let ry = (-lbl.y_meters) as f32;
        let nx = (origin_nx + lbl.x_meters * merc_per_meter) as f32;
        let ny = (origin_ny - lbl.y_meters * merc_per_meter) as f32;
        let adv = measure_text(text, atlas, fs, tracking);
        let params = [fs as f32, halo, lbl.priority as f32, cat as f32];
        let (first_index, index_count) =
            builder.push_text_run(atlas, [rx, ry], text, -adv * 0.5, fs * 0.34, fs, tracking, params);
        if index_count > 0 {
            records.push(GpuLabelRecord {
                anchor_nx: nx,
                anchor_ny: ny,
                half_w_px: ((adv * 0.5 + 8.0) * 0.95) as f32,
                half_h_px: ((fs * 0.65 + 5.0) * 0.95) as f32,
                priority: lbl.priority as f32,
                min_zoom: min_z,
                max_zoom: 22.0,
                category: cat,
                first_index,
                index_count,
                is_ocean_pass: 0,
                layer_id: StudioLayerId::CityMicroLabels as u32,
                entity_id: lbl.id,
                symbol_kind: SYMBOL_KIND_TEXT,
                _pad0: GpuLabelRecord::pack_meta(1, false, fi as u32),
                _pad1: (adv as f32).to_bits(),
            });
        }
    }
    sort_label_records(&mut records);
    (records, builder.into_raw())
}
