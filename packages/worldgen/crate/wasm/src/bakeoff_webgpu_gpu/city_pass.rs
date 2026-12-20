//! Per-city uniform packing and draw helpers (polygons, override stencil mask, direct vertex-pulled
//! lines, zero-duplication GPU shadow pass, and city micro-labels) for `render_pass.rs`.

#![cfg(web_sys_unstable_apis)]

use js_sys::Number;
use web_sys::{
    GpuBindGroup, GpuBuffer, GpuIndexFormat, GpuRenderPassEncoder, GpuRenderPipeline,
};

use crate::bakeoff_runtime::{
    chunk_rtc_matrix_webgpu, slice_draw_plan_ref, CameraState, LayerPassSpec, ThemeId,
    TileDrawUniforms,
};

use super::city_gpu::{GpuCityEntry, LineSegRange, PackedMeshRange};
use super::pipelines::GpuFirstPipelines;
use super::ubo_ring::DynamicUboRing;

/// Fixed per-city UBO slot offsets allocated past `world.total_world_ubo_slots`.
pub struct CityFrameSlots {
    pub city_index: usize,
    pub base_slot: u32,
}

/// UBO slot budget per visible city (ground, rail_ground, water, override, 3 streets, 2 routes,
/// 3 rail_tracks, 3 rails, walls, 4 shadow classes, buildings, 2 micro-labels = 23 <= 24).
pub const CITY_UBO_SLOT_STRIDE: u32 = 24;
pub const SLOT_CITY_GROUND: u32 = 0;
pub const SLOT_CITY_RAIL_GROUND: u32 = 1;
pub const SLOT_CITY_WATER: u32 = 2;
pub const SLOT_CITY_OVERRIDE: u32 = 3;
pub const SLOT_CITY_STREETS_1: u32 = 4;
pub const SLOT_CITY_ROUTES_1: u32 = 7;
pub const SLOT_CITY_RAIL_TRACKS_4: u32 = 9;
pub const SLOT_CITY_RAILS_4: u32 = 12;
pub const SLOT_CITY_WALLS: u32 = 15;
pub const SLOT_CITY_SHADOW_0: u32 = 16;
pub const SLOT_CITY_BUILDINGS: u32 = 20;
pub const SLOT_CITY_MICRO_OCEAN: u32 = 21;
pub const SLOT_CITY_MICRO_LAND: u32 = 22;

fn make_city_ubo(mat: [f32; 16], z_freq: f32, p: &LayerPassSpec, extra_w: f32) -> TileDrawUniforms {
    let mut extra = p.extra;
    extra[3] = extra_w;
    TileDrawUniforms {
        tile_matrix: mat,
        tile_coord: [0.0, 0.0, z_freq, p.opacity],
        params0: p.params0,
        params1: p.params1,
        color_a: p.color_a,
        color_b: p.color_b,
        color_c: p.color_c,
        extra,
        _pad1: [0.0; 4],
    }
}

/// Writes `TileDrawUniforms` for every visible city into `ubo_ring` starting at `start_slot`.
pub fn write_city_frame_ubos(
    cam: &CameraState,
    theme: ThemeId,
    cities: &[(usize, &GpuCityEntry)],
    start_slot: u32,
    ubo_ring: &mut DynamicUboRing,
) -> Vec<CityFrameSlots> {
    let plan = slice_draw_plan_ref(theme);
    let find = |id: &str, rp: f32, sym: Option<bool>| -> &LayerPassSpec {
        plan.iter()
            .find(|p| p.id == id && (p.road_pass - rp).abs() < 0.01 && p.symbol_ocean_pass == sym)
            .unwrap_or(&plan[0])
    };
    let mut out = Vec::with_capacity(cities.len());
    for (ci, &(city_index, c)) in cities.iter().enumerate() {
        let base = start_slot + (ci as u32) * CITY_UBO_SLOT_STRIDE;
        let mat = chunk_rtc_matrix_webgpu(cam, c.origin_nx, c.origin_ny, c.merc_per_meter);
        let mpm = c.merc_per_meter as f32;
        ubo_ring.write_slot(base + SLOT_CITY_GROUND, &make_city_ubo(mat, c.tile_z_freq, find("city-ground", 0.0, None), 0.0));
        ubo_ring.write_slot(base + SLOT_CITY_RAIL_GROUND, &make_city_ubo(mat, c.tile_z_freq, find("city-rail-ground", 0.0, None), 0.0));
        ubo_ring.write_slot(base + SLOT_CITY_WATER, &make_city_ubo(mat, c.tile_z_freq, find("city-water", 0.0, None), 0.0));
        ubo_ring.write_slot(base + SLOT_CITY_OVERRIDE, &make_city_ubo(mat, 0.0, find("map-ocean", 0.0, None), 0.0));
        for (i, rp) in [1.0_f32, 2.0, 3.0].iter().enumerate() {
            ubo_ring.write_slot(base + SLOT_CITY_STREETS_1 + i as u32, &make_city_ubo(mat, c.tile_z_freq, find("city-streets", *rp, None), mpm));
        }
        for (i, rp) in [1.0_f32, 2.0].iter().enumerate() {
            ubo_ring.write_slot(base + SLOT_CITY_ROUTES_1 + i as u32, &make_city_ubo(mat, c.tile_z_freq, find("routes", *rp, None), mpm));
        }
        for (i, rp) in [4.0_f32, 5.0, 6.0].iter().enumerate() {
            ubo_ring.write_slot(base + SLOT_CITY_RAIL_TRACKS_4 + i as u32, &make_city_ubo(mat, c.tile_z_freq, find("city-rail-tracks", *rp, None), mpm));
            ubo_ring.write_slot(base + SLOT_CITY_RAILS_4 + i as u32, &make_city_ubo(mat, c.tile_z_freq, find("rails", *rp, None), mpm));
        }
        ubo_ring.write_slot(base + SLOT_CITY_WALLS, &make_city_ubo(mat, c.tile_z_freq, find("city-walls", 0.0, None), mpm));
        let b_spec = find("city-buildings", 0.0, None);
        for (k, sr) in c.shadow_ranges.iter().enumerate() {
            let mut sh_u = make_city_ubo(mat, c.tile_z_freq, b_spec, 0.0);
            sh_u.params0 = [sr.offset_local, sr.offset_local, 0.0, 0.0];
            ubo_ring.write_slot(base + SLOT_CITY_SHADOW_0 + k as u32, &sh_u);
        }
        ubo_ring.write_slot(base + SLOT_CITY_BUILDINGS, &make_city_ubo(mat, c.tile_z_freq, b_spec, 0.0));
        ubo_ring.write_slot(base + SLOT_CITY_MICRO_OCEAN, &make_city_ubo(mat, c.tile_z_freq, find("city-micro-labels", 0.0, Some(true)), 0.0));
        ubo_ring.write_slot(base + SLOT_CITY_MICRO_LAND, &make_city_ubo(mat, c.tile_z_freq, find("city-micro-labels", 0.0, Some(false)), 0.0));
        out.push(CityFrameSlots { city_index, base_slot: base });
    }
    out
}

pub fn draw_packed_mesh(
    pass: &GpuRenderPassEncoder,
    pipe: &GpuRenderPipeline,
    frame_bg: &GpuBindGroup,
    ubo_ring: &DynamicUboRing,
    slot: u32,
    buf: &GpuBuffer,
    range: PackedMeshRange,
) -> u32 {
    if range.is_empty() {
        return 0;
    }
    pass.set_pipeline(pipe);
    pass.set_bind_group(0, Some(frame_bg));
    let off = [Number::from(slot * ubo_ring.stride)];
    pass.set_bind_group_with_u32_sequence(1, Some(&ubo_ring.bind_group), &off);
    pass.set_vertex_buffer_with_u32_and_u32(0, Some(buf), range.vb_offset as u32, range.vb_size as u32);
    pass.set_index_buffer_with_u32_and_u32(buf, GpuIndexFormat::Uint32, range.ib_offset as u32, range.ib_size as u32);
    pass.draw_indexed(range.index_count);
    1
}

pub fn draw_city_lines(
    pass: &GpuRenderPassEncoder,
    pipe: &GpuRenderPipeline,
    frame_bg: &GpuBindGroup,
    ubo_ring: &DynamicUboRing,
    slot: u32,
    seg_bg: &GpuBindGroup,
    range: LineSegRange,
) -> u32 {
    if range.is_empty() {
        return 0;
    }
    pass.set_pipeline(pipe);
    pass.set_bind_group(0, Some(frame_bg));
    let off = [Number::from(slot * ubo_ring.stride)];
    pass.set_bind_group_with_u32_sequence(1, Some(&ubo_ring.bind_group), &off);
    pass.set_bind_group(2, Some(seg_bg));
    pass.draw_with_instance_count_and_first_vertex_and_first_instance(6, range.seg_count, 0, range.first_seg);
    1
}

pub fn draw_city_buildings_and_shadows(
    pass: &GpuRenderPassEncoder,
    pipelines: &GpuFirstPipelines,
    frame_bg: &GpuBindGroup,
    ubo_ring: &DynamicUboRing,
    city: &GpuCityEntry,
    base: u32,
) -> u32 {
    if city.buildings.is_empty() {
        return 0;
    }
    let mut draws = 0u32;
    let r = city.buildings;
    pass.set_pipeline(&pipelines.city_poly_shadow);
    pass.set_bind_group(0, Some(frame_bg));
    pass.set_vertex_buffer_with_u32_and_u32(0, Some(&city.mesh_buf), r.vb_offset as u32, r.vb_size as u32);
    pass.set_index_buffer_with_u32_and_u32(&city.mesh_buf, GpuIndexFormat::Uint32, r.ib_offset as u32, r.ib_size as u32);
    for (k, sr) in city.shadow_ranges.iter().enumerate() {
        if sr.index_count == 0 {
            continue;
        }
        let off = [Number::from((base + SLOT_CITY_SHADOW_0 + k as u32) * ubo_ring.stride)];
        pass.set_bind_group_with_u32_sequence(1, Some(&ubo_ring.bind_group), &off);
        pass.draw_indexed_with_instance_count_and_first_index(sr.index_count, 1, sr.first_index);
        draws += 1;
    }
    draws + draw_packed_mesh(pass, &pipelines.city_poly_none, frame_bg, ubo_ring, base + SLOT_CITY_BUILDINGS, &city.mesh_buf, r)
}

#[allow(clippy::too_many_arguments)]
pub fn draw_city_micro_labels(
    pass: &GpuRenderPassEncoder,
    pipelines: &GpuFirstPipelines,
    frame_bg: &GpuBindGroup,
    ubo_ring: &DynamicUboRing,
    glyph_atlas_bg: &GpuBindGroup,
    cities: &[(usize, &GpuCityEntry)],
    city_slots: &[CityFrameSlots],
) -> u32 {
    let mut draws = 0u32;
    for (pipe, slot_off, sref) in [
        (&pipelines.symbol_ocean, SLOT_CITY_MICRO_OCEAN, 0x00u32),
        (&pipelines.symbol_land, SLOT_CITY_MICRO_LAND, 0x01u32),
    ] {
        pass.set_stencil_reference(sref);
        for (ci, (_, c)) in cities.iter().enumerate() {
            if c.micro_labels.is_empty() {
                continue;
            }
            pass.set_pipeline(pipe);
            pass.set_bind_group(0, Some(frame_bg));
            let off = [Number::from((city_slots[ci].base_slot + slot_off) * ubo_ring.stride)];
            pass.set_bind_group_with_u32_sequence(1, Some(&ubo_ring.bind_group), &off);
            pass.set_bind_group(2, Some(glyph_atlas_bg));
            pass.set_vertex_buffer_with_u32_and_u32(0, Some(&c.mesh_buf), c.micro_labels.vb_offset as u32, c.micro_labels.vb_size as u32);
            pass.set_index_buffer_with_u32_and_u32(&c.mesh_buf, GpuIndexFormat::Uint32, c.micro_labels.ib_offset as u32, c.micro_labels.ib_size as u32);
            pass.draw_indexed(c.micro_labels.index_count);
            draws += 1;
        }
    }
    draws
}
