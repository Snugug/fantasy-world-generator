//! Zero-allocation Phase-1 frame recorder (`FrameScratch`, `DrawCmd`, `record_frame_draws`):
//! culls visible world RTC chunks, collects unlimited `f64` city override boxes (filtered per chunk),
//! prepares standalone rural-site matrices, runs exact quantized-zoom label collision, and stages
//! every `TileDrawUniforms` into `UboRing` BEFORE any GL draw call.

use fmg_worldgen::bakeoff_world_gpu::{
    StudioLayerId, WorldGpuCache, STUDIO_LAYER_COUNT, WORLD_CHUNK_SCALE,
};

use crate::bakeoff_runtime::{
    chunk_rtc_matrix_webgl2, lon_lat_to_mercator, visible_world_bounds_nx_ny, CameraState,
    RenderSlot, ShaderFamily, StencilMode, StudioPassSpec, TileDrawUniforms, TileKey,
};

use super::cities::{CityGpuManager, CityOverrideBox};
use super::highlight_gpu::HighlightRingGpu;
use super::label_cull::{LabelCullGrid, WORLD_SYMBOL_LAYER_COUNT};
use super::programs::ProgramId;
use super::render_passes::{record_highlight_ring, record_pass_layer};
use super::ubo_ring::UboRing;
use super::world_gpu::GpuWorldBuffers;

pub const MAX_CITY_OVERRIDES: usize = 8;
pub const INV_WORLD_CHUNK_SCALE: f64 = 1.0 / WORLD_CHUNK_SCALE;

/// Recorded GPU draw command referencing pre-staged `UboRing` offsets.
#[derive(Clone, Copy, Debug)]
pub enum DrawCmd {
    Terrain {
        prog: ProgramId,
        ubo_off: i32,
        tile_key: TileKey,
        scissor: [i32; 4],
    },
    WorldPoly {
        prog: ProgramId,
        stencil: StencilMode,
        ubo_off: i32,
        layer: StudioLayerId,
        first_index: i32,
        index_count: i32,
    },
    WorldLine {
        prog: ProgramId,
        stencil: StencilMode,
        ubo_off: i32,
        layer: StudioLayerId,
        chunk_slot: usize,
        override_start: u32,
        override_count: u8,
    },
    CityPoly {
        prog: ProgramId,
        stencil: StencilMode,
        ubo_off: i32,
        city_idx: usize,
        is_rural: bool,
        layer: StudioLayerId,
        first_index: i32,
        index_count: i32,
    },
    CityLine {
        prog: ProgramId,
        stencil: StencilMode,
        ubo_off: i32,
        city_idx: usize,
        is_rural: bool,
        kind: CityLineKind,
    },
    HighlightRing {
        fill_ubo: i32,
        casing_ubo: i32,
        line_ubo: i32,
    },
    WorldSymbols {
        ubo_off: i32,
        is_ocean: bool,
        first_index: i32,
        index_count: i32,
    },
    CitySymbols {
        ubo_off: i32,
        is_ocean: bool,
        city_idx: usize,
        is_rural: bool,
        first_index: i32,
        index_count: i32,
    },
}

#[derive(Clone, Copy, Debug)]
pub enum CityLineKind {
    Streets,
    RailTracks,
    Walls,
    Details,
    RailDetails,
    Routes,
    Rails,
    RailsThrough,
    RailServices,
    Airships,
    Teleportation,
}

/// Reusable per-frame scratch buffers (zero heap allocations on steady-state frames).
#[derive(Default)]
pub struct FrameScratch {
    pub view_bounds_padded: [f64; 4],
    pub chunk_matrices: Vec<([f32; 16], f64, f64)>,
    pub visible_cities: Vec<usize>,
    pub visible_rural: Vec<usize>,
    pub city_matrices: Vec<(usize, [f32; 16], f64, f64, f32)>,
    pub rural_matrices: Vec<(usize, [f32; 16], f64, f64, f32)>,
    pub all_override_boxes: Vec<CityOverrideBox>,
    pub chunk_override_boxes_fb: Vec<f32>,
    pub chunk_override_scratch: Vec<[f64; 4]>,
    pub label_grid: LabelCullGrid,
    pub world_symbol_buckets: [Vec<u32>; WORLD_SYMBOL_LAYER_COUNT],
    pub world_symbol_ranges: [(i32, i32); WORLD_SYMBOL_LAYER_COUNT],
    pub world_label_indices: Vec<u32>,
    pub city_label_indices: Vec<u32>,
    pub city_label_ranges: Vec<(usize, bool, i32, i32)>,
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
        scratch.chunk_matrices.push((mat, meta.origin_nx, meta.origin_ny));
    }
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
        let mat = chunk_rtc_matrix_webgl2(cam, sc.origin_nx, sc.origin_ny, sc.merc_per_meter);
        scratch.city_matrices.push((idx, mat, sc.origin_nx, sc.origin_ny, sc.merc_per_meter as f32));
    }
    for &idx in &scratch.visible_rural {
        let Some(rural) = cities.get_rural(idx) else { continue };
        let sc = &rural.scene;
        let mat = chunk_rtc_matrix_webgl2(cam, sc.origin_nx, sc.origin_ny, sc.merc_per_meter);
        scratch.rural_matrices.push((idx, mat, sc.origin_nx, sc.origin_ny, sc.merc_per_meter as f32));
    }
    let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
    cities.collect_override_boxes(&scratch.visible_cities, cx, cy, &mut scratch.all_override_boxes);
}

/// Projects chunk-overlapping `f64` city override boxes into `scratch.chunk_override_boxes_fb`.
pub(super) fn stage_chunk_overrides(
    cam: &CameraState,
    chunk_bounds: [f64; 4],
    scratch: &mut FrameScratch,
) -> (u32, u8) {
    if scratch.all_override_boxes.is_empty() {
        return (0, 0);
    }
    CityGpuManager::filter_chunk_override_boxes(
        &scratch.all_override_boxes,
        chunk_bounds,
        &mut scratch.chunk_override_scratch,
    );
    if scratch.chunk_override_scratch.is_empty() {
        return (0, 0);
    }
    let start = scratch.chunk_override_boxes_fb.len() as u32;
    let count = scratch.chunk_override_scratch.len().min(MAX_CITY_OVERRIDES);
    let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
    let wp = cam.world_pixels();
    let half_w = cam.width_px.max(1.0) * 0.5;
    let half_h = cam.height_px.max(1.0) * 0.5;
    let dpr = cam.dpr.max(1.0);
    let fb_h = cam.fb_height() as f64;
    for i in 0..count {
        let [bx0, by0, bx1, by1] = scratch.chunk_override_scratch[i];
        scratch.chunk_override_boxes_fb.extend_from_slice(&[
            (((bx0 - cx) * wp + half_w) * dpr) as f32,
            (fb_h - ((by1 - cy) * wp + half_h) * dpr) as f32,
            (((bx1 - cx) * wp + half_w) * dpr) as f32,
            (fb_h - ((by0 - cy) * wp + half_h) * dpr) as f32,
        ]);
    }
    (start, count as u8)
}

fn cull_all_labels(
    cam: &CameraState,
    visibility_mask: u64,
    world_gpu: &WorldGpuCache,
    cities: &CityGpuManager,
    scratch: &mut FrameScratch,
) {
    scratch.label_grid.clear_drawn();
    scratch.label_grid.reset(cam.width_px, cam.height_px);
    for b in &mut scratch.world_symbol_buckets {
        b.clear();
    }
    scratch.label_grid.cull_world_into(
        cam,
        visibility_mask,
        &world_gpu.labels.records,
        &world_gpu.labels.mesh.indices,
        &mut scratch.world_symbol_buckets,
    );
    scratch.world_label_indices.clear();
    for (i, b) in scratch.world_symbol_buckets.iter().enumerate() {
        let first = scratch.world_label_indices.len() as i32;
        scratch.world_label_indices.extend_from_slice(b);
        scratch.world_symbol_ranges[i] = (first, b.len() as i32);
    }

    scratch.city_label_indices.clear();
    scratch.city_label_ranges.clear();
    let micro_vis = (visibility_mask & StudioLayerId::CityMicroLabels.bit()) != 0;
    if micro_vis && cam.zoom >= 14.0 && (!scratch.city_matrices.is_empty() || !scratch.rural_matrices.is_empty()) {
        scratch.label_grid.reset(cam.width_px, cam.height_px);
        for &(city_idx, _, _, _, _) in &scratch.city_matrices {
            let Some(city) = cities.get(city_idx) else { continue };
            let first = scratch.city_label_indices.len() as i32;
            scratch.label_grid.cull_into(
                cam, visibility_mask, &city.scene.micro_labels,
                &city.scene.micro_label_mesh.indices, &mut scratch.city_label_indices,
            );
            let count = scratch.city_label_indices.len() as i32 - first;
            if count > 0 {
                scratch.city_label_ranges.push((city_idx, false, first, count));
            }
        }
        for &(site_idx, _, _, _, _) in &scratch.rural_matrices {
            let Some(rural) = cities.get_rural(site_idx) else { continue };
            let first = scratch.city_label_indices.len() as i32;
            scratch.label_grid.cull_into(
                cam, visibility_mask, &rural.scene.micro_labels,
                &rural.scene.micro_label_mesh.indices, &mut scratch.city_label_indices,
            );
            let count = scratch.city_label_indices.len() as i32 - first;
            if count > 0 {
                scratch.city_label_ranges.push((site_idx, true, first, count));
            }
        }
    }
}

/// Records all draw commands & dynamic UBO slots for one frame across all 49 layers (zero GL calls).
#[allow(clippy::too_many_arguments)]
pub fn record_frame_draws(
    cam: &CameraState,
    draw_plan: &[StudioPassSpec],
    visibility_mask: u64,
    layer_opacities: &[Option<f32>; STUDIO_LAYER_COUNT],
    terrain_slots: &[RenderSlot],
    world_gpu: &WorldGpuCache,
    world_bufs: &GpuWorldBuffers,
    cities: &CityGpuManager,
    highlight_ring: &HighlightRingGpu,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    ubos.begin_frame();
    scratch.commands.clear();
    collect_visible_world_chunks(cam, world_gpu, scratch);
    collect_site_matrices_and_overrides(cam, cities, scratch);
    cull_all_labels(cam, visibility_mask, world_gpu, cities, scratch);

    let mut highlight_emitted = !highlight_ring.is_active();
    for pass in draw_plan {
        if !highlight_emitted && pass.shader == ShaderFamily::Symbol {
            record_highlight_ring(cam, highlight_ring, ubos, scratch);
            highlight_emitted = true;
        }
        if (visibility_mask & pass.layer.bit()) == 0 || !pass.visible_at_zoom(cam.zoom) {
            continue;
        }
        let mut eff_pass = *pass;
        if let Some(op) = layer_opacities[pass.layer.index()] {
            eff_pass.opacity = op;
        }
        if eff_pass.opacity <= 0.0 {
            continue;
        }
        if matches!(eff_pass.layer, StudioLayerId::Terrain | StudioLayerId::HypsometricTint) {
            let prog = ProgramId::from_shader_family(eff_pass.shader);
            for slot in terrain_slots {
                let ubo = TileDrawUniforms::from_studio_pass(slot.matrix_gl, slot.data, &eff_pass);
                let ubo_off = ubos.push_tile(&ubo);
                scratch.commands.push(DrawCmd::Terrain {
                    prog, ubo_off, tile_key: slot.data, scissor: slot.scissor_gl,
                });
            }
        } else {
            record_pass_layer(&eff_pass, cam, &world_gpu.scene.chunks, world_bufs, cities, ubos, scratch);
        }
    }
    if !highlight_emitted {
        record_highlight_ring(cam, highlight_ring, ubos, scratch);
    }
}
