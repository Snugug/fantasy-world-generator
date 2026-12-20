//! 4x MSAA MRT scene render pass, standalone `postprocess_standalone.wgsl` pass directly to
//! the swapchain (or transient `rgba8unorm` capture target), and `copyTextureToBuffer` readback.

#![cfg(web_sys_unstable_apis)]

use fmg_worldgen::bakeoff_tiles::SliceLayerId;
use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBuffer, GpuColorDict, GpuCommandEncoder, GpuDevice, GpuExtent3dDict,
    GpuLoadOp, GpuQueue, GpuRenderPassColorAttachment, GpuRenderPassDepthStencilAttachment,
    GpuRenderPassDescriptor, GpuRenderPassEncoder, GpuStoreOp, GpuTexelCopyBufferInfo,
    GpuTexelCopyTextureInfo, GpuTexture, GpuTextureView,
};

use crate::bakeoff_runtime::{
    post_process_for_theme, slice_draw_plan_ref, theme_globals, CameraState, LayerPassSpec,
    PassSource, RenderSlot, ThemeId, TileDrawUniforms,
};

use super::city_gpu::GpuCityEntry;
use super::city_pass::{
    draw_city_buildings_and_shadows, draw_city_lines, draw_city_micro_labels, draw_packed_mesh,
    CityFrameSlots, SLOT_CITY_GROUND, SLOT_CITY_OVERRIDE, SLOT_CITY_RAILS_4, SLOT_CITY_RAIL_GROUND,
    SLOT_CITY_RAIL_TRACKS_4, SLOT_CITY_ROUTES_1, SLOT_CITY_STREETS_1, SLOT_CITY_WALLS,
    SLOT_CITY_WATER,
};
use super::device::{js_err, js_some};
use super::pipelines::GpuFirstPipelines;
use super::targets::SceneTargets;
use super::terrain_gpu::TerrainGpuSystem;
use super::timestamps::TimestampRing;
use super::ubo_ring::DynamicUboRing;
use super::world_gpu::WorldGpuResources;

fn build_scene_pass_desc(
    targets: &SceneTargets,
    theme: ThemeId,
    ts: Option<&TimestampRing>,
) -> GpuRenderPassDescriptor {
    let bg = theme_globals(theme).background_color;
    let color_att = GpuRenderPassColorAttachment::new_with_gpu_texture_view(
        GpuLoadOp::Clear, GpuStoreOp::Discard, &targets.msaa_color_view,
    );
    color_att.set_resolve_target_gpu_texture_view(&targets.resolved_color_view);
    color_att.set_clear_value_gpu_color_dict(&GpuColorDict::new(
        bg[3] as f64, bg[2] as f64, bg[1] as f64, bg[0] as f64,
    ));
    let aux_att = GpuRenderPassColorAttachment::new_with_gpu_texture_view(
        GpuLoadOp::Clear, GpuStoreOp::Discard, &targets.msaa_aux_view,
    );
    aux_att.set_resolve_target_gpu_texture_view(&targets.resolved_aux_view);
    aux_att.set_clear_value_gpu_color_dict(&GpuColorDict::new(0.0, 0.0, 0.0, 0.0));
    let ds_att = GpuRenderPassDepthStencilAttachment::new_with_gpu_texture_view(
        &targets.depth_stencil_view,
    );
    ds_att.set_depth_load_op(GpuLoadOp::Clear);
    ds_att.set_depth_store_op(GpuStoreOp::Discard);
    ds_att.set_depth_clear_value(1.0);
    ds_att.set_stencil_load_op(GpuLoadOp::Clear);
    ds_att.set_stencil_store_op(GpuStoreOp::Discard);
    ds_att.set_stencil_clear_value(0);
    let atts = [js_some(color_att), js_some(aux_att)];
    let desc = GpuRenderPassDescriptor::new(&atts);
    desc.set_depth_stencil_attachment(&ds_att);
    if let Some(ring) = ts {
        let tw = ring.scene_writes();
        desc.set_timestamp_writes(&tw);
    }
    desc
}

#[allow(clippy::too_many_arguments)]
fn draw_terrain_slots(
    device: &GpuDevice,
    queue: &GpuQueue,
    pass: &GpuRenderPassEncoder,
    pipelines: &GpuFirstPipelines,
    frame_bg: &GpuBindGroup,
    terrain: &mut TerrainGpuSystem,
    slots: &[RenderSlot],
    theme: ThemeId,
    fb_w: u32,
    fb_h: u32,
) -> Result<u32, JsError> {
    let plan = slice_draw_plan_ref(theme);
    let t_pass = plan.iter().find(|p| p.source == PassSource::Terrain).unwrap();
    let pipe = match theme {
        ThemeId::CleanAtlas => &pipelines.terrain_hillshade,
        ThemeId::FantasyParchment => &pipelines.terrain_parchment,
    };
    let mut exact_bundles = Vec::with_capacity(slots.len());
    let mut fallback_indices = Vec::new();
    let mut draws = 0u32;
    for (idx, s) in slots.iter().enumerate() {
        let Some(tile) = terrain.get_mut(s.data) else { continue };
        tile.update_ubo(queue, &TileDrawUniforms::from_pass(s.matrix_wgpu, s.data, t_pass))?;
        if s.is_exact() {
            exact_bundles.push(tile.ensure_bundle(device, pipelines, frame_bg, theme)?);
            draws += 1;
        } else {
            fallback_indices.push(idx);
        }
    }
    if !exact_bundles.is_empty() {
        pass.execute_bundles(&exact_bundles);
    }
    for idx in fallback_indices {
        let s = &slots[idx];
        let Some(tile) = terrain.get_mut(s.data) else { continue };
        let [sx, sy, sw, sh] = s.scissor_wgpu;
        pass.set_scissor_rect(sx, sy, sw, sh);
        pass.set_pipeline(pipe);
        pass.set_bind_group(0, Some(frame_bg));
        pass.set_bind_group(1, Some(&tile.render_bg));
        pass.draw(6);
        draws += 1;
    }
    pass.set_scissor_rect(0, 0, fb_w, fb_h);
    Ok(draws)
}

#[allow(clippy::too_many_arguments)]
fn draw_world_and_city_overrides(
    pass: &GpuRenderPassEncoder,
    pipelines: &GpuFirstPipelines,
    frame_bg: &GpuBindGroup,
    ubo_ring: &DynamicUboRing,
    world: &WorldGpuResources,
    cities: &[(usize, &GpuCityEntry)],
    city_slots: &[CityFrameSlots],
    world_cursor: usize,
    spec: &LayerPassSpec,
    city_mask_written: &mut bool,
) -> u32 {
    let mut draws = 0u32;
    if matches!(spec.source, PassSource::Mesh(SliceLayerId::Routes | SliceLayerId::Rails))
        && !*city_mask_written
        && !cities.is_empty()
    {
        for (ci, (_, c)) in cities.iter().enumerate() {
            draws += draw_packed_mesh(
                pass, &pipelines.poly_city_override, frame_bg, ubo_ring,
                city_slots[ci].base_slot + SLOT_CITY_OVERRIDE, &c.mesh_buf, c.override_quad,
            );
        }
        *city_mask_written = true;
    }
    if let Some(Some(b)) = world.layer_bundles.get(world_cursor) {
        pass.execute_bundles(&[b.clone()]);
        draws += 1;
    }
    if spec.id == "routes" && !cities.is_empty() {
        let off = (spec.road_pass as u32).saturating_sub(1);
        for (ci, (_, c)) in cities.iter().enumerate() {
            draws += draw_city_lines(
                pass, &pipelines.line_pull_none, frame_bg, ubo_ring,
                city_slots[ci].base_slot + SLOT_CITY_ROUTES_1 + off, &c.line_seg_bg, c.routes,
            );
        }
    } else if spec.id == "rails" && !cities.is_empty() {
        let off = (spec.road_pass as u32).saturating_sub(4);
        for (ci, (_, c)) in cities.iter().enumerate() {
            let slot = city_slots[ci].base_slot + SLOT_CITY_RAILS_4 + off;
            draws += draw_city_lines(pass, &pipelines.line_pull_none, frame_bg, ubo_ring, slot, &c.line_seg_bg, c.rails);
            draws += draw_city_lines(pass, &pipelines.line_pull_none, frame_bg, ubo_ring, slot, &c.line_seg_bg, c.rails_through);
        }
    }
    draws
}

#[allow(clippy::too_many_arguments)]
fn draw_city_layer_spec(
    pass: &GpuRenderPassEncoder,
    pipelines: &GpuFirstPipelines,
    frame_bg: &GpuBindGroup,
    ubo_ring: &DynamicUboRing,
    cities: &[(usize, &GpuCityEntry)],
    city_slots: &[CityFrameSlots],
    spec: &LayerPassSpec,
) -> u32 {
    let mut draws = 0u32;
    let PassSource::Mesh(id) = spec.source else { return 0 };
    for (ci, (_, c)) in cities.iter().enumerate() {
        let base = city_slots[ci].base_slot;
        draws += match id {
            SliceLayerId::CityGround => draw_packed_mesh(pass, &pipelines.city_poly_test_land, frame_bg, ubo_ring, base + SLOT_CITY_GROUND, &c.mesh_buf, c.ground),
            SliceLayerId::CityRailGround => draw_packed_mesh(pass, &pipelines.city_poly_test_land, frame_bg, ubo_ring, base + SLOT_CITY_RAIL_GROUND, &c.mesh_buf, c.rail_ground),
            SliceLayerId::CityWater => draw_packed_mesh(pass, &pipelines.city_poly_none, frame_bg, ubo_ring, base + SLOT_CITY_WATER, &c.mesh_buf, c.water),
            SliceLayerId::CityStreets => draw_city_lines(pass, &pipelines.city_line_pull, frame_bg, ubo_ring, base + SLOT_CITY_STREETS_1 + (spec.road_pass as u32).saturating_sub(1), &c.line_seg_bg, c.streets),
            SliceLayerId::CityRailTracks => draw_city_lines(pass, &pipelines.city_line_pull, frame_bg, ubo_ring, base + SLOT_CITY_RAIL_TRACKS_4 + (spec.road_pass as u32).saturating_sub(4), &c.line_seg_bg, c.rail_tracks),
            SliceLayerId::CityWalls => draw_city_lines(pass, &pipelines.city_line_pull, frame_bg, ubo_ring, base + SLOT_CITY_WALLS, &c.line_seg_bg, c.walls),
            SliceLayerId::CityBuildings => draw_city_buildings_and_shadows(pass, pipelines, frame_bg, ubo_ring, c, base),
            _ => 0,
        };
    }
    draws
}

/// Encodes the complete 4x MSAA MRT scene pass in exact cartographic layer order.
#[allow(clippy::too_many_arguments)]
pub fn encode_scene_pass(
    device: &GpuDevice,
    queue: &GpuQueue,
    encoder: &GpuCommandEncoder,
    pipelines: &GpuFirstPipelines,
    targets: &SceneTargets,
    frame_bg: &GpuBindGroup,
    ubo_ring: &DynamicUboRing,
    glyph_atlas_bg: &GpuBindGroup,
    terrain: &mut TerrainGpuSystem,
    world: &WorldGpuResources,
    cities: &[(usize, &GpuCityEntry)],
    city_slots: &[CityFrameSlots],
    terrain_slots: &[RenderSlot],
    cam: &CameraState,
    theme: ThemeId,
    ts: Option<&TimestampRing>,
) -> Result<u32, JsError> {
    let desc = build_scene_pass_desc(targets, theme, ts);
    let pass = encoder.begin_render_pass(&desc).map_err(|e| js_err("scene pass", e))?;
    pass.set_stencil_reference(0x07);
    let plan = slice_draw_plan_ref(theme);
    let mut draws = 0u32;
    let mut world_cursor = 0usize;
    let mut city_mask_written = false;

    for (pi, spec) in plan.iter().enumerate() {
        let vis = spec.visible_at_zoom(cam.zoom);
        if world_cursor < world.world_passes.len() && world.world_passes[world_cursor].pass_index == pi {
            if vis {
                draws += draw_world_and_city_overrides(
                    &pass, pipelines, frame_bg, ubo_ring, world, cities, city_slots,
                    world_cursor, spec, &mut city_mask_written,
                );
            }
            world_cursor += 1;
            continue;
        }
        if !vis { continue; }
        if spec.source == PassSource::Terrain {
            draws += draw_terrain_slots(device, queue, &pass, pipelines, frame_bg, terrain, terrain_slots, theme, targets.width, targets.height)?;
        } else if !cities.is_empty() {
            draws += draw_city_layer_spec(&pass, pipelines, frame_bg, ubo_ring, cities, city_slots, spec);
        }
    }

    if let Some(ref b) = world.label_ocean_bundle {
        pass.set_stencil_reference(0x00);
        pass.execute_bundles(&[b.clone()]);
        draws += 1;
    }
    if let Some(ref b) = world.label_land_bundle {
        pass.set_stencil_reference(0x01);
        pass.execute_bundles(&[b.clone()]);
        draws += 1;
    }
    if cam.zoom >= 14.0 && !cities.is_empty() {
        draws += draw_city_micro_labels(&pass, pipelines, frame_bg, ubo_ring, glyph_atlas_bg, cities, city_slots);
    }
    pass.end();
    Ok(draws)
}

/// Encodes standalone `postprocess_standalone.wgsl` (`@group(0)` frame + `@group(1)` targets).
#[allow(clippy::too_many_arguments)]
pub fn encode_post_pass(
    encoder: &GpuCommandEncoder,
    pipelines: &GpuFirstPipelines,
    frame_bg: &GpuBindGroup,
    targets: &SceneTargets,
    theme: ThemeId,
    target_view: &GpuTextureView,
    for_capture_rgba8: bool,
    ts: Option<&TimestampRing>,
) -> Result<(), JsError> {
    let att = GpuRenderPassColorAttachment::new_with_gpu_texture_view(
        GpuLoadOp::Clear, GpuStoreOp::Store, target_view,
    );
    att.set_clear_value_gpu_color_dict(&GpuColorDict::new(1.0, 0.0, 0.0, 0.0));
    let atts = [js_some(att)];
    let desc = GpuRenderPassDescriptor::new(&atts);
    if let Some(ring) = ts {
        let tw = ring.post_writes();
        desc.set_timestamp_writes(&tw);
    }
    let pass = encoder.begin_render_pass(&desc).map_err(|e| js_err("post pass", e))?;
    pass.set_pipeline(pipelines.post_pipeline(post_process_for_theme(theme), for_capture_rgba8));
    pass.set_bind_group(0, Some(frame_bg));
    pass.set_bind_group(1, Some(&targets.post_bind_group));
    pass.draw(3);
    pass.end();
    Ok(())
}

/// Encodes `copyTextureToBuffer` from the transient `rgba8unorm` capture target into `staging`.
pub fn encode_capture_copy(
    encoder: &GpuCommandEncoder,
    capture_tex: &GpuTexture,
    staging: &GpuBuffer,
    fb_w: u32,
    fb_h: u32,
    bytes_per_row: u32,
) -> Result<(), JsError> {
    let src = GpuTexelCopyTextureInfo::new(capture_tex);
    let dst = GpuTexelCopyBufferInfo::new(staging);
    dst.set_bytes_per_row(bytes_per_row);
    dst.set_rows_per_image(fb_h);
    let extent = GpuExtent3dDict::new(fb_w);
    extent.set_height(fb_h);
    extent.set_depth_or_array_layers(1);
    encoder
        .copy_texture_to_buffer_with_gpu_extent_3d_dict(&src, &dst, &extent)
        .map_err(|e| js_err("copy_texture_to_buffer", e))
}
