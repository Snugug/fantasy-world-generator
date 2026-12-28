//! Zero-allocation Phase-1 frame recorder (`FrameScratch`, `DrawCmd`, `record_frame_draws`):
//! culls visible world RTC chunks, collects unlimited `f64` city override boxes (filtered per chunk),
//! prepares standalone rural-site matrices, runs exact quantized-zoom label collision, and stages
//! every `TileDrawUniforms` into `UboRing` BEFORE any GL draw call.

use fmg_worldgen::bakeoff_world_gpu::{
    StudioLayerId, WorldGpuCache, STUDIO_LAYER_COUNT, WORLD_CHUNK_SCALE,
};

use crate::bakeoff_runtime::{
    chunk_rtc_matrix_webgl2, lon_lat_to_mercator, visible_world_bounds_nx_ny, CameraState,
    RenderSlot, ShaderFamily, StudioPassSpec, TileDrawUniforms,
};

use super::cities::{CityGpuManager, CityOverrideBox};
use super::highlight_gpu::HighlightRingGpu;
use super::label_cull::{LabelCullGrid, WORLD_SYMBOL_LAYER_COUNT};
use super::programs::ProgramId;
use super::draw_cmd::{DrawCmd, IndexRange, OverrideSpan, SiteRef};
use super::render_passes::PassRecorder;
use super::ubo_ring::UboRing;
use super::world_gpu::GpuWorldBuffers;

pub const MAX_CITY_OVERRIDES: usize = 8;
pub const INV_WORLD_CHUNK_SCALE: f64 = 1.0 / WORLD_CHUNK_SCALE;

/// A world chunk's RTC matrix with the chunk origin it is relative to.
#[derive(Clone, Copy, Debug)]
pub struct ChunkMatrix {
    pub mat: [f32; 16],
    pub origin_nx: f64,
    pub origin_ny: f64,
}

/// A visible settlement's or rural site's RTC matrix, origin and scale.
#[derive(Clone, Copy, Debug)]
pub struct SiteMatrix {
    pub idx: usize,
    pub mat: [f32; 16],
    pub origin_nx: f64,
    pub origin_ny: f64,
    pub merc_per_meter: f32,
}

/// Everything a frame is recorded from; nothing here changes while it is recorded.
pub struct FrameInputs<'a> {
    pub cam: &'a CameraState,
    pub draw_plan: &'a [StudioPassSpec],
    pub visibility_mask: u64,
    pub layer_opacities: &'a [Option<f32>; STUDIO_LAYER_COUNT],
    pub terrain_slots: &'a [RenderSlot],
    pub world_gpu: &'a WorldGpuCache,
    pub world_bufs: &'a GpuWorldBuffers,
    pub cities: &'a CityGpuManager,
    pub highlight_ring: &'a HighlightRingGpu,
}

/// Reusable per-frame scratch buffers (zero heap allocations on steady-state frames).
#[derive(Default)]
pub struct FrameScratch {
    pub view_bounds_padded: [f64; 4],
    pub chunk_matrices: Vec<ChunkMatrix>,
    pub visible_cities: Vec<usize>,
    pub visible_rural: Vec<usize>,
    pub city_matrices: Vec<SiteMatrix>,
    pub rural_matrices: Vec<SiteMatrix>,
    pub all_override_boxes: Vec<CityOverrideBox>,
    pub chunk_override_boxes_fb: Vec<f32>,
    pub chunk_override_scratch: Vec<[f64; 4]>,
    pub label_grid: LabelCullGrid,
    pub world_symbol_buckets: [Vec<u32>; WORLD_SYMBOL_LAYER_COUNT],
    pub world_symbol_ranges: [IndexRange; WORLD_SYMBOL_LAYER_COUNT],
    pub world_label_indices: Vec<u32>,
    pub city_label_indices: Vec<u32>,
    pub city_label_ranges: Vec<(SiteRef, IndexRange)>,
    pub commands: Vec<DrawCmd>,
}

fn collect_visible_world_chunks(
    cam: &CameraState,
    world_gpu: &WorldGpuCache,
    scratch: &mut FrameScratch,
) {
    let [min_nx, min_ny, max_nx, max_ny] = visible_world_bounds_nx_ny(cam);
    let pad = 32.0 / cam.world_pixels().max(1.0);
    scratch.view_bounds_padded = [
        (min_nx - pad).max(0.0),
        (min_ny - pad).max(0.0),
        (max_nx + pad).min(1.0),
        (max_ny + pad).min(1.0),
    ];
    scratch.chunk_matrices.clear();
    scratch.chunk_matrices.reserve(world_gpu.scene.chunks.len());
    for meta in &world_gpu.scene.chunks {
        let mat = chunk_rtc_matrix_webgl2(cam, meta.origin_nx, meta.origin_ny, INV_WORLD_CHUNK_SCALE);
        scratch.chunk_matrices.push(ChunkMatrix { mat, origin_nx: meta.origin_nx, origin_ny: meta.origin_ny });
    }
}

fn site_matrix(cam: &CameraState, idx: usize, origin_nx: f64, origin_ny: f64, merc_per_meter: f64) -> SiteMatrix {
    let mat = chunk_rtc_matrix_webgl2(cam, origin_nx, origin_ny, merc_per_meter);
    SiteMatrix { idx, mat, origin_nx, origin_ny, merc_per_meter: merc_per_meter as f32 }
}

fn collect_site_matrices_and_overrides(
    cam: &CameraState,
    cities: &CityGpuManager,
    scratch: &mut FrameScratch,
) {
    scratch.city_matrices.clear();
    scratch.rural_matrices.clear();
    scratch.chunk_override_boxes_fb.clear();

    for &idx in &scratch.visible_cities {
        let Some(city) = cities.get(idx) else { continue };
        let sc = &city.scene;
        scratch.city_matrices.push(site_matrix(cam, idx, sc.origin_nx, sc.origin_ny, sc.merc_per_meter));
    }
    for &idx in &scratch.visible_rural {
        let Some(rural) = cities.get_rural(idx) else { continue };
        let sc = &rural.scene;
        scratch.rural_matrices.push(site_matrix(cam, idx, sc.origin_nx, sc.origin_ny, sc.merc_per_meter));
    }
    let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
    cities.collect_override_boxes(&scratch.visible_cities, cx, cy, &mut scratch.all_override_boxes);
}

/// Projects chunk-overlapping `f64` city override boxes into `scratch.chunk_override_boxes_fb`.
pub(super) fn stage_chunk_overrides(
    cam: &CameraState,
    chunk_bounds: [f64; 4],
    scratch: &mut FrameScratch,
) -> OverrideSpan {
    if scratch.all_override_boxes.is_empty() {
        return OverrideSpan::default();
    }
    CityGpuManager::filter_chunk_override_boxes(
        &scratch.all_override_boxes,
        chunk_bounds,
        &mut scratch.chunk_override_scratch,
    );
    if scratch.chunk_override_scratch.is_empty() {
        return OverrideSpan::default();
    }
    let start = scratch.chunk_override_boxes_fb.len() as u32;
    let count = scratch.chunk_override_scratch.len().min(MAX_CITY_OVERRIDES);
    let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
    let wp = cam.world_pixels();
    let half_w = cam.width_px.max(1.0) * 0.5;
    let half_h = cam.height_px.max(1.0) * 0.5;
    let dpr = cam.dpr.max(1.0);
    let fb_h = cam.fb_height() as f64;
    for &[bx0, by0, bx1, by1] in scratch.chunk_override_scratch.iter().take(count) {
        scratch.chunk_override_boxes_fb.extend_from_slice(&[
            (((bx0 - cx) * wp + half_w) * dpr) as f32,
            (fb_h - ((by1 - cy) * wp + half_h) * dpr) as f32,
            (((bx1 - cx) * wp + half_w) * dpr) as f32,
            (fb_h - ((by0 - cy) * wp + half_h) * dpr) as f32,
        ]);
    }
    OverrideSpan { start, count: count as u8 }
}

fn cull_all_labels(
    cam: &CameraState,
    visibility_mask: u64,
    world_gpu: &WorldGpuCache,
    cities: &CityGpuManager,
    scratch: &mut FrameScratch,
) {
    scratch.label_grid.clear_drawn();
    scratch.label_grid.reset();
    for b in &mut scratch.world_symbol_buckets {
        b.clear();
    }
    scratch.label_grid.cull_world_in_bounds_into(
        cam,
        visibility_mask,
        Some(world_gpu.scene.world_merc_bounds),
        &world_gpu.labels.records,
        &world_gpu.labels.mesh.indices,
        &mut scratch.world_symbol_buckets,
    );
    scratch.world_label_indices.clear();
    for (i, b) in scratch.world_symbol_buckets.iter().enumerate() {
        let first = scratch.world_label_indices.len() as i32;
        scratch.world_label_indices.extend_from_slice(b);
        scratch.world_symbol_ranges[i] = IndexRange { first, count: b.len() as i32 };
    }

    scratch.city_label_indices.clear();
    scratch.city_label_ranges.clear();
    let micro_vis = (visibility_mask & StudioLayerId::CityMicroLabels.bit()) != 0;
    if micro_vis && cam.zoom >= 14.0 && (!scratch.city_matrices.is_empty() || !scratch.rural_matrices.is_empty()) {
        scratch.label_grid.reset();
        for m in &scratch.city_matrices {
            let Some(city) = cities.get(m.idx) else { continue };
            let first = scratch.city_label_indices.len() as i32;
            scratch.label_grid.cull_into(
                cam, visibility_mask, &city.scene.micro_labels,
                &city.scene.micro_label_mesh.indices, &mut scratch.city_label_indices,
            );
            let count = scratch.city_label_indices.len() as i32 - first;
            if count > 0 {
                scratch.city_label_ranges.push((SiteRef { idx: m.idx, is_rural: false }, IndexRange { first, count }));
            }
        }
        for m in &scratch.rural_matrices {
            let Some(rural) = cities.get_rural(m.idx) else { continue };
            let first = scratch.city_label_indices.len() as i32;
            scratch.label_grid.cull_into(
                cam, visibility_mask, &rural.scene.micro_labels,
                &rural.scene.micro_label_mesh.indices, &mut scratch.city_label_indices,
            );
            let count = scratch.city_label_indices.len() as i32 - first;
            if count > 0 {
                scratch.city_label_ranges.push((SiteRef { idx: m.idx, is_rural: true }, IndexRange { first, count }));
            }
        }
    }
}

/// Records the terrain tiles of one terrain-textured pass.
fn record_terrain_pass(pass: &StudioPassSpec, slots: &[RenderSlot], ubos: &mut UboRing, commands: &mut Vec<DrawCmd>) {
    let prog = ProgramId::from_shader_family(pass.shader);
    for slot in slots {
        let ubo = TileDrawUniforms::from_studio_pass(slot.matrix_gl, slot.data, pass);
        let ubo_off = ubos.push_tile(&ubo);
        commands.push(DrawCmd::Terrain { prog, ubo_off, tile_key: slot.data, scissor: slot.scissor_gl });
    }
}

/// Records all draw commands & dynamic UBO slots for one frame across all 49 layers (zero GL calls).
pub fn record_frame_draws(inp: &FrameInputs<'_>, ubos: &mut UboRing, scratch: &mut FrameScratch) {
    let cam = inp.cam;
    ubos.begin_frame();
    scratch.commands.clear();
    collect_visible_world_chunks(cam, inp.world_gpu, scratch);
    collect_site_matrices_and_overrides(cam, inp.cities, scratch);
    cull_all_labels(cam, inp.visibility_mask, inp.world_gpu, inp.cities, scratch);

    let mut rec = PassRecorder { inp, ubos, scratch };
    let mut highlight_emitted = !inp.highlight_ring.is_active();
    for pass in inp.draw_plan {
        if !highlight_emitted && pass.shader == ShaderFamily::Symbol {
            rec.highlight_ring();
            highlight_emitted = true;
        }
        if (inp.visibility_mask & pass.layer.bit()) == 0 || !pass.visible_at_zoom(cam.zoom) {
            continue;
        }
        let mut eff_pass = *pass;
        if let Some(op) = inp.layer_opacities[pass.layer.index()] {
            eff_pass.opacity = op;
        }
        if eff_pass.opacity <= 0.0 {
            continue;
        }
        if matches!(eff_pass.layer, StudioLayerId::Terrain | StudioLayerId::HypsometricTint) {
            record_terrain_pass(&eff_pass, inp.terrain_slots, rec.ubos, &mut rec.scratch.commands);
        } else {
            rec.pass_layer(&eff_pass);
        }
    }
    if !highlight_emitted {
        rec.highlight_ring();
    }
}
