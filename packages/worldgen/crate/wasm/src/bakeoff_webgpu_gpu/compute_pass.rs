//! Frame GPU compute pass (`cs_cull_chunks` + `cs_clear_label_grid` + tiered `cs_collide_labels`)
//! executed once per frame before the 4x MSAA MRT scene pass.

#![cfg(web_sys_unstable_apis)]

use js_sys::Number;
use wasm_bindgen::JsError;
use web_sys::{GpuCommandEncoder, GpuComputePassDescriptor, GpuQueue};

use crate::bakeoff_runtime::{lon_lat_to_mercator, CameraState};

use super::device::js_err;
use super::pipelines::GpuFirstPipelines;
use super::timestamps::TimestampRing;
use super::world_gpu::{WorldGpuResources, OCC_GRID_WORDS};
use super::world_pack::{CullUniforms, LabelCollideUniforms};

fn upload_cull_and_label_ubos(
    queue: &GpuQueue,
    world: &WorldGpuResources,
    cam: &CameraState,
    view_bounds: [f64; 4],
) -> Result<u32, JsError> {
    let vb = [
        view_bounds[0] as f32,
        view_bounds[1] as f32,
        view_bounds[2] as f32,
        view_bounds[3] as f32,
    ];
    let cull_stride = world.cull_ubo_stride as usize;
    let mut cull_bytes = vec![0u8; cull_stride * 2];
    let u_poly = CullUniforms {
        view_bounds: vb,
        zoom: cam.zoom as f32,
        chunk_count: world.poly_desc_count,
        is_indexed: 1,
        compact_output: 0,
    };
    let u_line = CullUniforms {
        view_bounds: vb,
        zoom: cam.zoom as f32,
        chunk_count: world.line_desc_count,
        is_indexed: 0,
        compact_output: 0,
    };
    cull_bytes[0..32].copy_from_slice(u_poly.as_bytes());
    cull_bytes[cull_stride..cull_stride + 32].copy_from_slice(u_line.as_bytes());
    queue
        .write_buffer_with_u32_and_u8_slice(&world.cull_ubo, 0, &cull_bytes)
        .map_err(|e| js_err("write cull ubo", e))?;

    let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
    let cols = ((cam.width_px.max(1.0) / 4.0).ceil() as u32).max(1);
    let rows = ((cam.height_px.max(1.0) / 4.0).ceil() as u32).max(1);
    let occ_words = ((cols * rows).div_ceil(32)).min(OCC_GRID_WORDS);
    let lbl_stride = world.label_ubo_stride as usize;
    let slots = world.label_tiers.len().max(1) + 1;
    let mut lbl_bytes = vec![0u8; lbl_stride * slots];
    let mk_lbl_u = |start: u32, count: u32| LabelCollideUniforms {
        cam_center_world: [cx as f32, cy as f32, cam.world_pixels() as f32, cam.zoom as f32],
        viewport_pad: [cam.width_px as f32, cam.height_px as f32, 4.0, 1.0],
        grid_dims: [cols, rows, occ_words, world.label_count],
        tier_range: [start, count, 1, 0],
    };
    lbl_bytes[0..64].copy_from_slice(mk_lbl_u(0, world.label_count).as_bytes());
    for (ti, t) in world.label_tiers.iter().enumerate() {
        let off = (ti + 1) * lbl_stride;
        lbl_bytes[off..off + 64].copy_from_slice(mk_lbl_u(t.start, t.count).as_bytes());
    }
    queue
        .write_buffer_with_u32_and_u8_slice(&world.label_ubo, 0, &lbl_bytes)
        .map_err(|e| js_err("write label ubo", e))?;
    Ok(occ_words)
}

/// Uploads compute uniforms and encodes `cs_cull_chunks` + `cs_clear_label_grid` + tiered
/// `cs_collide_labels` inside ONE single `GPUComputePassEncoder`.
pub fn encode_cull_and_labels_compute(
    queue: &GpuQueue,
    encoder: &GpuCommandEncoder,
    pipelines: &GpuFirstPipelines,
    world: &WorldGpuResources,
    cam: &CameraState,
    view_bounds: [f64; 4],
    ts: Option<&TimestampRing>,
) -> Result<(), JsError> {
    let occ_words = upload_cull_and_label_ubos(queue, world, cam, view_bounds)?;
    encoder.clear_buffer(&world.poly_vis_count_buf);
    encoder.clear_buffer(&world.line_vis_count_buf);
    encoder.clear_buffer(&world.label_indirect_buf);

    let pass_desc = GpuComputePassDescriptor::new();
    if let Some(ring) = ts {
        let tw = ring.compute_writes();
        pass_desc.set_timestamp_writes(&tw);
    }
    let pass = encoder.begin_compute_pass_with_descriptor(&pass_desc);
    pass.set_pipeline(&pipelines.cs_cull);
    if world.poly_desc_count > 0 {
        pass.set_bind_group_with_u32_sequence(0, Some(&world.cull_poly_bg), &[Number::from(0)]);
        pass.dispatch_workgroups(world.poly_desc_count.div_ceil(64));
    }
    if world.line_desc_count > 0 {
        let off = [Number::from(world.cull_ubo_stride)];
        pass.set_bind_group_with_u32_sequence(0, Some(&world.cull_line_bg), &off);
        pass.dispatch_workgroups(world.line_desc_count.div_ceil(64));
    }
    if world.label_count > 0 {
        pass.set_pipeline(&pipelines.cs_clear_labels);
        pass.set_bind_group_with_u32_sequence(0, Some(&world.label_clear_bg), &[Number::from(0)]);
        pass.dispatch_workgroups(occ_words.div_ceil(64));
        pass.set_pipeline(&pipelines.cs_collide_labels);
        for (ti, t) in world.label_tiers.iter().enumerate() {
            let dyn_off = [Number::from(((ti + 1) as u32) * world.label_ubo_stride)];
            pass.set_bind_group_with_u32_sequence(0, Some(&world.label_collide_bg), &dyn_off);
            pass.dispatch_workgroups(t.count.div_ceil(64));
        }
    }
    pass.end();
    Ok(())
}
