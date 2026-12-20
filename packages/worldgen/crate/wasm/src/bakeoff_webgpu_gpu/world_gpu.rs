//! Upload-once GPU resources for `WorldGpuScene` (1 combined poly VB, 1 combined poly IB,
//! 1 combined 64 B/seg line storage buffer, per-chunk `ChunkDesc` + indirect draw buffers) and
//! `WorldGpuLabels` (mesh VB+IB + `LabelDesc` + 8×8 px atomic `occ_grid` + compacted indirect).

#![cfg(web_sys_unstable_apis)]

use fmg_worldgen::bakeoff_world_gpu::{WorldChunkMeta, WorldGpuLabels, WorldGpuScene, WORLD_CHUNK_SCALE};
use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBuffer, GpuBufferBinding,
    GpuBufferDescriptor, GpuDevice, GpuRenderBundle,
};

use crate::bakeoff_runtime::{
    chunk_rtc_matrix_webgpu, slice_draw_plan_ref, CameraState, LayerPassSpec, ThemeId,
    TileDrawUniforms,
};

use super::device::{
    buf_usage, create_mapped_buffer, dynamic_ubo_stride_for, f32_slice_as_bytes, js_err,
    u32_slice_as_bytes,
};
use super::layouts::{GpuFirstLayouts, CULL_UBO_SIZE, LABEL_COLLIDE_UBO_SIZE};
use super::ubo_ring::DynamicUboRing;
use super::world_bundles::{assign_world_pass_slots, WorldPassSlot};
use super::world_pack::{
    chunk_descs_as_bytes, label_descs_as_bytes, pack_world_geometry, pack_world_label_descs,
    LabelTierRange, LayerChunkSpan, PackedWorldGeometry,
};

/// Max indirect label draws executed per pass (screen holds <= ~200 non-overlapping labels).
pub const MAX_WORLD_LABEL_INDIRECT_SLOTS: u32 = 384;
/// Maximum occupancy grid words (supports up to 2560×2048 px @ 4×4 px cells = 16384 words = 64 KB).
pub const OCC_GRID_WORDS: u32 = 16384;

/// Complete upload-once world GPU buffers + compute culling/label buffers + static layer bundles.
pub struct WorldGpuResources {
    pub chunks: Vec<WorldChunkMeta>,
    pub poly_vb: GpuBuffer,
    pub poly_ib: GpuBuffer,
    pub poly_descs_buf: GpuBuffer,
    pub poly_indirect_buf: GpuBuffer,
    pub poly_vis_count_buf: GpuBuffer,
    pub poly_chunk_ids: Vec<u32>,
    pub poly_spans: [LayerChunkSpan; 6],
    pub poly_desc_count: u32,
    pub line_seg_buf: GpuBuffer,
    pub line_seg_bg: GpuBindGroup,
    pub line_descs_buf: GpuBuffer,
    pub line_indirect_buf: GpuBuffer,
    pub line_vis_count_buf: GpuBuffer,
    pub line_chunk_ids: Vec<u32>,
    pub line_spans: [LayerChunkSpan; 6],
    pub line_desc_count: u32,
    pub cull_ubo: GpuBuffer,
    pub cull_ubo_stride: u32,
    pub cull_poly_bg: GpuBindGroup,
    pub cull_line_bg: GpuBindGroup,
    pub label_vb: GpuBuffer,
    pub label_ib: GpuBuffer,
    pub label_descs_buf: GpuBuffer,
    pub label_occ_grid_buf: GpuBuffer,
    pub label_vis_buf: GpuBuffer,
    pub label_indirect_buf: GpuBuffer,
    pub label_draw_count_buf: GpuBuffer,
    pub label_ubo: GpuBuffer,
    pub label_ubo_stride: u32,
    pub label_clear_bg: GpuBindGroup,
    pub label_collide_bg: GpuBindGroup,
    pub label_count: u32,
    pub label_indirect_slots: u32,
    pub label_tiers: Vec<LabelTierRange>,
    pub world_passes: Vec<WorldPassSlot>,
    pub world_label_ocean_ubo_slot: u32,
    pub world_label_land_ubo_slot: u32,
    pub total_world_ubo_slots: u32,
    pub(super) cached_theme: Option<ThemeId>,
    pub(super) cached_city_mask: bool,
    pub layer_bundles: Vec<Option<GpuRenderBundle>>,
    pub label_ocean_bundle: Option<GpuRenderBundle>,
    pub label_land_bundle: Option<GpuRenderBundle>,
    pub gpu_bytes: u64,
}

fn empty_storage_buf(device: &GpuDevice, bytes: u32, usage: u32, label: &str) -> Result<(GpuBuffer, u64), JsError> {
    let sz = bytes.max(16);
    let desc = GpuBufferDescriptor::new(sz, usage);
    desc.set_label(label);
    let buf = device.create_buffer(&desc).map_err(|e| js_err(label, e))?;
    Ok((buf, sz as u64))
}

fn make_cull_bg(
    device: &GpuDevice,
    layouts: &GpuFirstLayouts,
    cull_ubo: &GpuBuffer,
    descs: &GpuBuffer,
    indirect: &GpuBuffer,
    vis_count: &GpuBuffer,
    label: &str,
) -> GpuBindGroup {
    let b0 = GpuBufferBinding::new(cull_ubo);
    b0.set_size(CULL_UBO_SIZE);
    let (b1, b2, b3) = (
        GpuBufferBinding::new(descs),
        GpuBufferBinding::new(indirect),
        GpuBufferBinding::new(vis_count),
    );
    let entries = [
        GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &b0),
        GpuBindGroupEntry::new_with_gpu_buffer_binding(1, &b1),
        GpuBindGroupEntry::new_with_gpu_buffer_binding(2, &b2),
        GpuBindGroupEntry::new_with_gpu_buffer_binding(3, &b3),
    ];
    let desc = GpuBindGroupDescriptor::new(&entries, &layouts.compute_cull_bgl);
    desc.set_label(label);
    device.create_bind_group(&desc)
}

struct UploadedLabelsGpu {
    vb: GpuBuffer,
    ib: GpuBuffer,
    descs: GpuBuffer,
    occ: GpuBuffer,
    vis: GpuBuffer,
    indirect: GpuBuffer,
    count_buf: GpuBuffer,
    ubo: GpuBuffer,
    ubo_stride: u32,
    clear_bg: GpuBindGroup,
    collide_bg: GpuBindGroup,
    count: u32,
    tiers: Vec<LabelTierRange>,
    bytes: u64,
}

fn upload_world_labels(
    device: &GpuDevice,
    layouts: &GpuFirstLayouts,
    labels: &WorldGpuLabels,
    min_align: u32,
) -> Result<UploadedLabelsGpu, JsError> {
    let (descs_cpu, tiers) = pack_world_label_descs(labels);
    let ubo_stride = dynamic_ubo_stride_for(LABEL_COLLIDE_UBO_SIZE, min_align);
    let count = descs_cpu.len() as u32;
    let (vb, b0) = create_mapped_buffer(device, f32_slice_as_bytes(&labels.mesh.vertices), 40, buf_usage::VERTEX, "w-lbl-vb")?;
    let (ib, b1) = create_mapped_buffer(device, u32_slice_as_bytes(&labels.mesh.indices), 4, buf_usage::INDEX, "w-lbl-ib")?;
    let (descs, b2) = create_mapped_buffer(device, label_descs_as_bytes(&descs_cpu), 48, buf_usage::STORAGE, "w-lbl-descs")?;
    let (occ, b3) = empty_storage_buf(device, OCC_GRID_WORDS * 4, buf_usage::STORAGE, "w-lbl-occ")?;
    let (vis, b4) = empty_storage_buf(device, count.max(1) * 4, buf_usage::STORAGE, "w-lbl-vis")?;
    let (indirect, b5) = empty_storage_buf(device, count.max(1) * 20, buf_usage::STORAGE | buf_usage::INDIRECT | buf_usage::COPY_DST, "w-lbl-ind")?;
    let (count_buf, b6) = empty_storage_buf(device, 16, buf_usage::STORAGE | buf_usage::COPY_DST, "w-lbl-cnt")?;
    let (ubo, b7) = empty_storage_buf(device, ubo_stride * ((tiers.len() as u32).max(1) + 1), buf_usage::UNIFORM | buf_usage::COPY_DST, "w-lbl-ubo")?;

    let lb4 = GpuBufferBinding::new(&ubo);
    lb4.set_size(LABEL_COLLIDE_UBO_SIZE);
    let (lb5, lb6, lb7, lb8, lb9) = (
        GpuBufferBinding::new(&descs), GpuBufferBinding::new(&occ),
        GpuBufferBinding::new(&vis), GpuBufferBinding::new(&indirect), GpuBufferBinding::new(&count_buf),
    );
    let clear_entries = [
        GpuBindGroupEntry::new_with_gpu_buffer_binding(4, &lb4),
        GpuBindGroupEntry::new_with_gpu_buffer_binding(6, &lb6),
        GpuBindGroupEntry::new_with_gpu_buffer_binding(9, &lb9),
    ];
    let clear_bg = device.create_bind_group(&GpuBindGroupDescriptor::new(&clear_entries, &layouts.compute_clear_lbl_bgl));
    let col_entries = [
        GpuBindGroupEntry::new_with_gpu_buffer_binding(4, &lb4),
        GpuBindGroupEntry::new_with_gpu_buffer_binding(5, &lb5),
        GpuBindGroupEntry::new_with_gpu_buffer_binding(6, &lb6),
        GpuBindGroupEntry::new_with_gpu_buffer_binding(7, &lb7),
        GpuBindGroupEntry::new_with_gpu_buffer_binding(8, &lb8),
        GpuBindGroupEntry::new_with_gpu_buffer_binding(9, &lb9),
    ];
    let collide_bg = device.create_bind_group(&GpuBindGroupDescriptor::new(&col_entries, &layouts.compute_collide_lbl_bgl));
    Ok(UploadedLabelsGpu {
        vb, ib, descs, occ, vis, indirect, count_buf, ubo, ubo_stride, clear_bg, collide_bg, count,
        tiers, bytes: b0 + b1 + b2 + b3 + b4 + b5 + b6 + b7,
    })
}

fn upload_world_chunks(
    device: &GpuDevice,
    layouts: &GpuFirstLayouts,
    g: &PackedWorldGeometry,
    min_align: u32,
) -> Result<(
    [GpuBuffer; 5],
    [GpuBuffer; 4],
    GpuBindGroup,
    GpuBuffer,
    u32,
    GpuBindGroup,
    GpuBindGroup,
    u64,
), JsError> {
    let cull_ubo_stride = dynamic_ubo_stride_for(CULL_UBO_SIZE, min_align);
    let (p_vb, b0) = create_mapped_buffer(device, f32_slice_as_bytes(&g.poly_verts), 24, buf_usage::VERTEX, "w-poly-vb")?;
    let (p_ib, b1) = create_mapped_buffer(device, u32_slice_as_bytes(&g.poly_indices), 4, buf_usage::INDEX, "w-poly-ib")?;
    let (p_descs, b2) = create_mapped_buffer(device, chunk_descs_as_bytes(&g.poly_descs), 48, buf_usage::STORAGE, "w-poly-descs")?;
    let p_n = (g.poly_descs.len() as u32).max(1);
    let (p_ind, b3) = empty_storage_buf(device, p_n * 20, buf_usage::STORAGE | buf_usage::INDIRECT | buf_usage::COPY_DST, "w-poly-ind")?;
    let (p_vis, b4) = empty_storage_buf(device, 16, buf_usage::STORAGE | buf_usage::COPY_DST, "w-poly-vis")?;

    let (l_seg, b5) = create_mapped_buffer(device, f32_slice_as_bytes(&g.line_segs), 64, buf_usage::STORAGE, "w-line-segs")?;
    let seg_bind = GpuBufferBinding::new(&l_seg);
    let seg_bg = device.create_bind_group(&GpuBindGroupDescriptor::new(
        &[GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &seg_bind)],
        &layouts.line_seg_bgl,
    ));
    let (l_descs, b6) = create_mapped_buffer(device, chunk_descs_as_bytes(&g.line_descs), 48, buf_usage::STORAGE, "w-line-descs")?;
    let l_n = (g.line_descs.len() as u32).max(1);
    let (l_ind, b7) = empty_storage_buf(device, l_n * 16, buf_usage::STORAGE | buf_usage::INDIRECT | buf_usage::COPY_DST, "w-line-ind")?;
    let (l_vis, b8) = empty_storage_buf(device, 16, buf_usage::STORAGE | buf_usage::COPY_DST, "w-line-vis")?;
    let (cull_ubo, b9) = empty_storage_buf(device, cull_ubo_stride * 2, buf_usage::UNIFORM | buf_usage::COPY_DST, "w-cull-ubo")?;
    let cull_poly_bg = make_cull_bg(device, layouts, &cull_ubo, &p_descs, &p_ind, &p_vis, "cull-poly-bg");
    let cull_line_bg = make_cull_bg(device, layouts, &cull_ubo, &l_descs, &l_ind, &l_vis, "cull-line-bg");
    let bytes = b0 + b1 + b2 + b3 + b4 + b5 + b6 + b7 + b8 + b9;
    Ok(([p_vb, p_ib, p_descs, p_ind, p_vis], [l_seg, l_descs, l_ind, l_vis], seg_bg, cull_ubo, cull_ubo_stride, cull_poly_bg, cull_line_bg, bytes))
}

impl WorldGpuResources {
    pub fn upload(
        device: &GpuDevice,
        layouts: &GpuFirstLayouts,
        scene: &WorldGpuScene,
        labels: &WorldGpuLabels,
    ) -> Result<Self, JsError> {
        let g = pack_world_geometry(scene);
        let min_align = device.limits().min_uniform_buffer_offset_alignment();
        let ([poly_vb, poly_ib, poly_descs_buf, poly_indirect_buf, poly_vis_count_buf], [line_seg_buf, line_descs_buf, line_indirect_buf, line_vis_count_buf], line_seg_bg, cull_ubo, cull_ubo_stride, cull_poly_bg, cull_line_bg, geom_bytes) =
            upload_world_chunks(device, layouts, &g, min_align)?;
        let lbl = upload_world_labels(device, layouts, labels, min_align)?;
        let (world_passes, world_label_ocean_ubo_slot, world_label_land_ubo_slot, total_world_ubo_slots) =
            assign_world_pass_slots(&g.poly_spans, &g.line_spans);
        Ok(Self {
            chunks: scene.chunks.clone(),
            poly_vb, poly_ib, poly_descs_buf, poly_indirect_buf, poly_vis_count_buf,
            poly_chunk_ids: g.poly_chunk_ids, poly_spans: g.poly_spans, poly_desc_count: g.poly_descs.len() as u32,
            line_seg_buf, line_seg_bg, line_descs_buf, line_indirect_buf, line_vis_count_buf,
            line_chunk_ids: g.line_chunk_ids, line_spans: g.line_spans, line_desc_count: g.line_descs.len() as u32,
            cull_ubo, cull_ubo_stride, cull_poly_bg, cull_line_bg,
            label_vb: lbl.vb, label_ib: lbl.ib, label_descs_buf: lbl.descs, label_occ_grid_buf: lbl.occ,
            label_vis_buf: lbl.vis, label_indirect_buf: lbl.indirect, label_draw_count_buf: lbl.count_buf,
            label_ubo: lbl.ubo, label_ubo_stride: lbl.ubo_stride, label_clear_bg: lbl.clear_bg,
            label_collide_bg: lbl.collide_bg, label_count: lbl.count,
            label_indirect_slots: lbl.count.min(MAX_WORLD_LABEL_INDIRECT_SLOTS), label_tiers: lbl.tiers,
            world_passes, world_label_ocean_ubo_slot, world_label_land_ubo_slot, total_world_ubo_slots,
            cached_theme: None, cached_city_mask: false, layer_bundles: Vec::new(),
            label_ocean_bundle: None, label_land_bundle: None, gpu_bytes: geom_bytes + lbl.bytes,
        })
    }

    pub fn invalidate_bundles(&mut self) {
        self.cached_theme = None;
        self.layer_bundles.clear();
        self.label_ocean_bundle = None;
        self.label_land_bundle = None;
    }

    /// Writes `TileDrawUniforms` for all visible world chunks + world labels into `ubo_ring`.
    pub fn write_frame_ubos(
        &self,
        cam: &CameraState,
        theme: ThemeId,
        view_bounds: [f64; 4],
        ubo_ring: &mut DynamicUboRing,
    ) -> u32 {
        let plan = slice_draw_plan_ref(theme);
        let rtc_scale = 1.0 / WORLD_CHUNK_SCALE;
        let mut vis_mats: [Option<[f32; 16]>; 256] = [None; 256];
        let mut vis_coords: [[f32; 2]; 256] = [[0.0; 2]; 256];
        let mut vis_count = 0u32;
        for (i, c) in self.chunks.iter().enumerate() {
            if c.intersects(view_bounds[0], view_bounds[1], view_bounds[2], view_bounds[3]) {
                vis_mats[i] = Some(chunk_rtc_matrix_webgpu(cam, c.origin_nx, c.origin_ny, rtc_scale));
                vis_coords[i] = [(c.origin_nx * 16.0).fract() as f32, (c.origin_ny * 16.0).fract() as f32];
                vis_count += 1;
            }
        }
        for wp in &self.world_passes {
            let pass = &plan[wp.pass_index];
            let (span, cids) = if wp.is_poly {
                (self.poly_spans[wp.layer_idx], self.poly_chunk_ids.as_slice())
            } else {
                (self.line_spans[wp.layer_idx], self.line_chunk_ids.as_slice())
            };
            let mut extra = pass.extra;
            if !wp.is_poly { extra[3] = rtc_scale as f32; }
            for k in 0..span.desc_count {
                let ci = cids[(span.first_desc + k) as usize] as usize;
                if let Some(mat) = vis_mats[ci] {
                    let ubo = TileDrawUniforms {
                        tile_matrix: mat, tile_coord: [vis_coords[ci][0], vis_coords[ci][1], 4.0, pass.opacity],
                        params0: pass.params0, params1: pass.params1,
                        color_a: pass.color_a, color_b: pass.color_b, color_c: pass.color_c,
                        extra, _pad1: [0.0; 4],
                    };
                    ubo_ring.write_slot(wp.first_ubo_slot + k, &ubo);
                }
            }
        }
        let world_mat = chunk_rtc_matrix_webgpu(cam, 0.0, 0.0, 1.0);
        let mk = |ocean: bool| {
            let p: &LayerPassSpec = plan.iter().find(|p| p.id == "country-labels" && p.symbol_ocean_pass == Some(ocean)).unwrap();
            TileDrawUniforms {
                tile_matrix: world_mat, tile_coord: [0.0, 0.0, 0.0, p.opacity],
                params0: p.params0, params1: p.params1, color_a: p.color_a, color_b: p.color_b,
                color_c: p.color_c, extra: p.extra, _pad1: [0.0; 4],
            }
        };
        ubo_ring.write_slot(self.world_label_ocean_ubo_slot, &mk(true));
        ubo_ring.write_slot(self.world_label_land_ubo_slot, &mk(false));
        vis_count
    }

    pub fn destroy(&mut self) {
        self.invalidate_bundles();
        for b in [
            &self.poly_vb, &self.poly_ib, &self.poly_descs_buf, &self.poly_indirect_buf,
            &self.poly_vis_count_buf, &self.line_seg_buf, &self.line_descs_buf,
            &self.line_indirect_buf, &self.line_vis_count_buf, &self.cull_ubo,
            &self.label_vb, &self.label_ib, &self.label_descs_buf, &self.label_occ_grid_buf,
            &self.label_vis_buf, &self.label_indirect_buf, &self.label_draw_count_buf, &self.label_ubo,
        ] {
            b.destroy();
        }
    }
}
