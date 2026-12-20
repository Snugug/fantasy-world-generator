//! Upload-once GPU representation of a single settlement (`CityGpuScene` -> `GpuCityEntry`).
//! Packs ALL polygon meshes (`city_ground`, `city_rail_ground`, `city_water`, `city_buildings`,
//! `micro_label_mesh`) + override stencil mask quad into 1 `mappedAtCreation` `GPUBuffer`, and
//! ALL 6 city line layers into 1 `STORAGE` buffer (2 GPU buffers total per city!).

#![cfg(web_sys_unstable_apis)]

use fmg_worldgen::bakeoff_tiles::RawMesh;
use fmg_worldgen::bakeoff_world_gpu::{CityGpuScene, ShadowClassRange};
use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBuffer, GpuBufferBinding, GpuDevice,
};

use super::device::{
    align_up_4, buf_usage, create_mapped_buffer, create_packed_mapped_buffer, f32_slice_as_bytes,
    u32_slice_as_bytes,
};
use super::layouts::GpuFirstLayouts;

/// Sub-range of a mesh packed into `GpuCityEntry::mesh_buf`.
#[derive(Clone, Copy, Debug, Default)]
pub struct PackedMeshRange {
    pub vb_offset: u64,
    pub vb_size: u64,
    pub ib_offset: u64,
    pub ib_size: u64,
    pub index_count: u32,
}

impl PackedMeshRange {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.index_count == 0
    }
}

/// Sub-range of 64 B/seg line segments packed into `GpuCityEntry::line_seg_buf`.
#[derive(Clone, Copy, Debug, Default)]
pub struct LineSegRange {
    pub first_seg: u32,
    pub seg_count: u32,
}

impl LineSegRange {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.seg_count == 0
    }
}

/// Upload-once GPU resources for a single settlement (2 buffers total: 1 mesh + 1 line storage).
pub struct GpuCityEntry {
    pub origin_nx: f64,
    pub origin_ny: f64,
    pub merc_per_meter: f64,
    /// `tile_coord.z` value calibrated so `city_polygon.wgsl` procedural patterns match z14 tiles.
    pub tile_z_freq: f32,
    pub mesh_buf: GpuBuffer,
    pub ground: PackedMeshRange,
    pub rail_ground: PackedMeshRange,
    pub water: PackedMeshRange,
    pub buildings: PackedMeshRange,
    pub micro_labels: PackedMeshRange,
    pub override_quad: PackedMeshRange,
    pub shadow_ranges: [ShadowClassRange; 4],
    pub line_seg_buf: GpuBuffer,
    pub line_seg_bg: GpuBindGroup,
    pub streets: LineSegRange,
    pub rail_tracks: LineSegRange,
    pub walls: LineSegRange,
    pub routes: LineSegRange,
    pub rails: LineSegRange,
    pub rails_through: LineSegRange,
    pub gpu_bytes: u64,
}

/// Builds a 2-triangle quad in city-local meters covering `override_box_merc` to stamp stencil bit 2.
fn build_override_mask_mesh(scene: &CityGpuScene) -> RawMesh {
    let inv_mpm = 1.0 / scene.merc_per_meter.max(1e-12);
    let [min_nx, min_ny, max_nx, max_ny] = scene.override_box_merc.map(f64::from);
    let x0 = ((min_nx - scene.origin_nx) * inv_mpm) as f32;
    let y0 = ((min_ny - scene.origin_ny) * inv_mpm) as f32;
    let x1 = ((max_nx - scene.origin_nx) * inv_mpm) as f32;
    let y1 = ((max_ny - scene.origin_ny) * inv_mpm) as f32;
    RawMesh {
        vertices: vec![
            x0, y0, 0.0, 0.0, 0.0, 0.0,
            x1, y0, 0.0, 0.0, 0.0, 0.0,
            x1, y1, 0.0, 0.0, 0.0, 0.0,
            x0, y1, 0.0, 0.0, 0.0, 0.0,
        ],
        indices: vec![0, 1, 2, 0, 2, 3],
    }
}

fn upload_city_meshes(
    device: &GpuDevice,
    meshes: [&RawMesh; 6],
) -> Result<(GpuBuffer, [PackedMeshRange; 6], u64), JsError> {
    let mut cursor = 0usize;
    let mut slices: Vec<(usize, &[u8])> = Vec::with_capacity(12);
    let mut ranges = [PackedMeshRange::default(); 6];
    for (i, m) in meshes.iter().enumerate() {
        if m.is_empty() {
            continue;
        }
        let vb = f32_slice_as_bytes(&m.vertices);
        let ib = u32_slice_as_bytes(&m.indices);
        let vb_off = align_up_4(cursor);
        slices.push((vb_off, vb));
        cursor = vb_off + vb.len();
        let ib_off = align_up_4(cursor);
        slices.push((ib_off, ib));
        cursor = ib_off + ib.len();
        ranges[i] = PackedMeshRange {
            vb_offset: vb_off as u64,
            vb_size: vb.len() as u64,
            ib_offset: ib_off as u64,
            ib_size: ib.len() as u64,
            index_count: m.indices.len() as u32,
        };
    }
    let (buf, bytes) = create_packed_mapped_buffer(
        device, cursor, &slices, buf_usage::VERTEX | buf_usage::INDEX, "gf-city-mesh-buf",
    )?;
    Ok((buf, ranges, bytes))
}

fn upload_city_lines(
    device: &GpuDevice,
    layouts: &GpuFirstLayouts,
    line_slices: [&[f32]; 6],
) -> Result<(GpuBuffer, GpuBindGroup, [LineSegRange; 6], u64), JsError> {
    let total_floats: usize = line_slices.iter().map(|s| s.len()).sum();
    let mut packed = Vec::with_capacity(total_floats.max(16));
    let mut ranges = [LineSegRange::default(); 6];
    for (i, segs) in line_slices.iter().enumerate() {
        let first_seg = (packed.len() / 16) as u32;
        let seg_count = (segs.len() / 16) as u32;
        packed.extend_from_slice(segs);
        ranges[i] = LineSegRange { first_seg, seg_count };
    }
    let (buf, bytes) = create_mapped_buffer(
        device, f32_slice_as_bytes(&packed), 64, buf_usage::STORAGE, "gf-city-lines",
    )?;
    let bind = GpuBufferBinding::new(&buf);
    let entries = [GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &bind)];
    let bg = device.create_bind_group(&GpuBindGroupDescriptor::new(&entries, &layouts.line_seg_bgl));
    Ok((buf, bg, ranges, bytes))
}

impl GpuCityEntry {
    pub fn upload(
        device: &GpuDevice,
        layouts: &GpuFirstLayouts,
        scene: &CityGpuScene,
    ) -> Result<Self, JsError> {
        let override_mesh = build_override_mask_mesh(scene);
        let (mesh_buf, ranges, mesh_bytes) = upload_city_meshes(
            device,
            [
                &scene.city_ground,
                &scene.city_rail_ground,
                &scene.city_water,
                &scene.city_buildings,
                &scene.micro_label_mesh,
                &override_mesh,
            ],
        )?;
        let (line_seg_buf, line_seg_bg, line_ranges, line_bytes) = upload_city_lines(
            device,
            layouts,
            [
                &scene.city_streets,
                &scene.city_rail_tracks,
                &scene.city_walls,
                &scene.city_routes,
                &scene.city_rails,
                &scene.city_rails_through,
            ],
        )?;
        let freq_ratio = (scene.merc_per_meter * 16384.0 * 4096.0).max(1e-6);
        let tile_z_freq = (14.0 - freq_ratio.log2()) as f32;
        Ok(Self {
            origin_nx: scene.origin_nx,
            origin_ny: scene.origin_ny,
            merc_per_meter: scene.merc_per_meter,
            tile_z_freq,
            mesh_buf,
            ground: ranges[0],
            rail_ground: ranges[1],
            water: ranges[2],
            buildings: ranges[3],
            micro_labels: ranges[4],
            override_quad: ranges[5],
            shadow_ranges: scene.shadow_ranges,
            line_seg_buf,
            line_seg_bg,
            streets: line_ranges[0],
            rail_tracks: line_ranges[1],
            walls: line_ranges[2],
            routes: line_ranges[3],
            rails: line_ranges[4],
            rails_through: line_ranges[5],
            gpu_bytes: mesh_bytes + line_bytes,
        })
    }

    pub fn destroy(&mut self) {
        self.mesh_buf.destroy();
        self.line_seg_buf.destroy();
    }
}
