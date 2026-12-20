//! Static per-layer `GPURenderBundle` recording & UBO slot assignment for `WorldGpuResources`.
//! Bundles are recorded ONCE per `(theme, has_cities)` state and NEVER wiped when terrain tiles load.

#![cfg(web_sys_unstable_apis)]

use fmg_worldgen::bakeoff_tiles::SliceLayerId;
use js_sys::{JsString, Number};
use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuDevice, GpuIndexFormat, GpuRenderBundle, GpuRenderBundleEncoder,
    GpuRenderBundleEncoderDescriptor, GpuRenderPipeline, GpuTextureFormat,
};

use crate::bakeoff_runtime::{slice_draw_plan_ref, LayerPassSpec, PassSource, ThemeId};

use super::device::{js_err, js_some};
use super::pipelines::GpuFirstPipelines;
use super::targets::MSAA_SAMPLE_COUNT;
use super::ubo_ring::DynamicUboRing;
use super::world_gpu::WorldGpuResources;
use super::world_pack::{LayerChunkSpan, WorldLineKind, WorldPolyKind};

/// Static world layer-pass binding a fixed UBO slot block to a pre-recorded `GPURenderBundle`.
pub struct WorldPassSlot {
    pub pass_index: usize,
    pub first_ubo_slot: u32,
    pub is_poly: bool,
    pub layer_idx: usize,
}

fn map_world_layer(source: PassSource) -> Option<(bool, usize)> {
    let PassSource::Mesh(id) = source else {
        return None;
    };
    match id {
        SliceLayerId::MapOcean => Some((true, WorldPolyKind::MapOcean as usize)),
        SliceLayerId::Landmass => Some((true, WorldPolyKind::Landmass as usize)),
        SliceLayerId::Lakes => Some((true, WorldPolyKind::Lakes as usize)),
        SliceLayerId::Polities => Some((true, WorldPolyKind::Polities as usize)),
        SliceLayerId::RiverWater => Some((true, WorldPolyKind::RiverWater as usize)),
        SliceLayerId::RiverBars => Some((true, WorldPolyKind::RiverBars as usize)),
        SliceLayerId::Coastlines => Some((false, WorldLineKind::Coastlines as usize)),
        SliceLayerId::Borders => Some((false, WorldLineKind::Borders as usize)),
        SliceLayerId::MapFrame => Some((false, WorldLineKind::MapFrame as usize)),
        SliceLayerId::Rivers => Some((false, WorldLineKind::Rivers as usize)),
        SliceLayerId::Routes => Some((false, WorldLineKind::Routes as usize)),
        SliceLayerId::Rails => Some((false, WorldLineKind::Rails as usize)),
        _ => None,
    }
}

pub fn assign_world_pass_slots(
    poly_spans: &[LayerChunkSpan; 6],
    line_spans: &[LayerChunkSpan; 6],
) -> (Vec<WorldPassSlot>, u32, u32, u32) {
    let plan = slice_draw_plan_ref(ThemeId::CleanAtlas);
    let mut passes = Vec::with_capacity(16);
    let mut cursor = 0u32;
    for (pi, pass) in plan.iter().enumerate() {
        let Some((is_poly, idx)) = map_world_layer(pass.source) else {
            continue;
        };
        let count = if is_poly { poly_spans[idx].desc_count } else { line_spans[idx].desc_count };
        passes.push(WorldPassSlot { pass_index: pi, first_ubo_slot: cursor, is_poly, layer_idx: idx });
        cursor += count;
    }
    let ocean_slot = cursor;
    let land_slot = cursor + 1;
    (passes, ocean_slot, land_slot, cursor + 2)
}

fn select_world_pipeline<'a>(
    pipelines: &'a GpuFirstPipelines,
    pass: &LayerPassSpec,
    has_cities: bool,
) -> &'a GpuRenderPipeline {
    let PassSource::Mesh(id) = pass.source else {
        return &pipelines.poly_none;
    };
    match id {
        SliceLayerId::MapOcean => &pipelines.poly_none,
        SliceLayerId::Landmass => &pipelines.poly_write_land,
        SliceLayerId::Polities => &pipelines.poly_test_land,
        SliceLayerId::Lakes => &pipelines.poly_clear_land,
        SliceLayerId::RiverWater => &pipelines.river_water,
        SliceLayerId::RiverBars => &pipelines.river_bar,
        SliceLayerId::Borders => &pipelines.line_pull_test_land,
        SliceLayerId::Rivers => &pipelines.line_pull_write_water,
        SliceLayerId::Routes | SliceLayerId::Rails => {
            if has_cities { &pipelines.line_pull_not_city } else { &pipelines.line_pull_none }
        }
        _ => &pipelines.line_pull_none,
    }
}

fn new_scene_bundle_enc(device: &GpuDevice, label: &str) -> Result<GpuRenderBundleEncoder, JsError> {
    let fmts = [js_some(JsString::from("rgba8unorm")), js_some(JsString::from("rgba8unorm"))];
    let desc = GpuRenderBundleEncoderDescriptor::new(&fmts);
    desc.set_depth_stencil_format(GpuTextureFormat::Depth24plusStencil8);
    desc.set_sample_count(MSAA_SAMPLE_COUNT);
    desc.set_label(label);
    device.create_render_bundle_encoder(&desc).map_err(|e| js_err(label, e))
}

fn record_world_layer_bundle(
    world: &WorldGpuResources,
    device: &GpuDevice,
    pipelines: &GpuFirstPipelines,
    frame_bg: &GpuBindGroup,
    ubo_ring: &DynamicUboRing,
    wp: &WorldPassSlot,
    pass: &LayerPassSpec,
    has_cities: bool,
) -> Result<Option<GpuRenderBundle>, JsError> {
    let span = if wp.is_poly { world.poly_spans[wp.layer_idx] } else { world.line_spans[wp.layer_idx] };
    if span.desc_count == 0 {
        return Ok(None);
    }
    let enc = new_scene_bundle_enc(device, pass.id)?;
    enc.set_pipeline(select_world_pipeline(pipelines, pass, has_cities));
    enc.set_bind_group(0, Some(frame_bg));
    if wp.is_poly {
        enc.set_vertex_buffer(0, Some(&world.poly_vb));
        enc.set_index_buffer(&world.poly_ib, GpuIndexFormat::Uint32);
        for k in 0..span.desc_count {
            let off = [Number::from((wp.first_ubo_slot + k) * ubo_ring.stride)];
            enc.set_bind_group_with_u32_sequence(1, Some(&ubo_ring.bind_group), &off);
            enc.draw_indexed_indirect_with_u32(&world.poly_indirect_buf, (span.first_desc + k) * 20);
        }
    } else {
        enc.set_bind_group(2, Some(&world.line_seg_bg));
        for k in 0..span.desc_count {
            let off = [Number::from((wp.first_ubo_slot + k) * ubo_ring.stride)];
            enc.set_bind_group_with_u32_sequence(1, Some(&ubo_ring.bind_group), &off);
            enc.draw_indirect_with_u32(&world.line_indirect_buf, (span.first_desc + k) * 16);
        }
    }
    Ok(Some(enc.finish()))
}

fn record_label_bundle(
    world: &WorldGpuResources,
    device: &GpuDevice,
    pipe: &GpuRenderPipeline,
    frame_bg: &GpuBindGroup,
    ubo_ring: &DynamicUboRing,
    glyph_atlas_bg: &GpuBindGroup,
    ubo_slot: u32,
) -> Result<Option<GpuRenderBundle>, JsError> {
    if world.label_indirect_slots == 0 {
        return Ok(None);
    }
    let enc = new_scene_bundle_enc(device, "world-labels-bundle")?;
    enc.set_pipeline(pipe);
    enc.set_bind_group(0, Some(frame_bg));
    let off = [Number::from(ubo_slot * ubo_ring.stride)];
    enc.set_bind_group_with_u32_sequence(1, Some(&ubo_ring.bind_group), &off);
    enc.set_bind_group(2, Some(glyph_atlas_bg));
    enc.set_vertex_buffer(0, Some(&world.label_vb));
    enc.set_index_buffer(&world.label_ib, GpuIndexFormat::Uint32);
    for slot in 0..world.label_indirect_slots {
        enc.draw_indexed_indirect_with_u32(&world.label_indirect_buf, slot * 20);
    }
    Ok(Some(enc.finish()))
}

/// Ensures static per-layer & world-label `GPURenderBundle`s are built for `(theme, has_cities)`.
#[allow(clippy::too_many_arguments)]
pub fn ensure_world_bundles(
    world: &mut WorldGpuResources,
    device: &GpuDevice,
    pipelines: &GpuFirstPipelines,
    frame_bg: &GpuBindGroup,
    ubo_ring: &DynamicUboRing,
    glyph_atlas_bg: &GpuBindGroup,
    theme: ThemeId,
    has_cities: bool,
) -> Result<(), JsError> {
    if world.cached_theme == Some(theme) && world.cached_city_mask == has_cities {
        return Ok(());
    }
    let plan = slice_draw_plan_ref(theme);
    let mut next_layers = Vec::with_capacity(world.world_passes.len());
    for wp in &world.world_passes {
        let b = record_world_layer_bundle(
            world, device, pipelines, frame_bg, ubo_ring, wp, &plan[wp.pass_index], has_cities,
        )?;
        next_layers.push(b);
    }
    let ocean = record_label_bundle(
        world, device, &pipelines.symbol_ocean, frame_bg, ubo_ring, glyph_atlas_bg,
        world.world_label_ocean_ubo_slot,
    )?;
    let land = record_label_bundle(
        world, device, &pipelines.symbol_land, frame_bg, ubo_ring, glyph_atlas_bg,
        world.world_label_land_ubo_slot,
    )?;
    world.layer_bundles = next_layers;
    world.label_ocean_bundle = ocean;
    world.label_land_bundle = land;
    world.cached_theme = Some(theme);
    world.cached_city_mask = has_cities;
    Ok(())
}
