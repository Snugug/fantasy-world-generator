//! Per-layer pass recording helpers for `render_plan.rs` across all 49 Studio layers:
//! world RTC polygons/lines (eager + lazy overlays), city polygons/shadows/lines/details,
//! city macro-road/rail overrides, GPU ward highlight ring, and 10-layer culled symbols.

use fmg_worldgen::bakeoff_world_gpu::{StudioLayerId, WorldChunkMeta};

use crate::bakeoff_runtime::{
    chunk_rtc_matrix_webgl2, CameraState, ShaderFamily, StudioPassSpec, TileDrawUniforms, TileKey,
};

use super::cities::CityGpuManager;
use super::highlight_gpu::{
    HighlightRingGpu, HIGHLIGHT_CASING_COLOR, HIGHLIGHT_CASING_WIDTH_PX, HIGHLIGHT_FILL_COLOR,
    HIGHLIGHT_LINE_COLOR, HIGHLIGHT_LINE_WIDTH_PX,
};
use super::label_cull::world_symbol_bucket;
use super::programs::ProgramId;
use super::render_plan::{CityLineKind, DrawCmd, FrameScratch, INV_WORLD_CHUNK_SCALE};
use super::ubo_ring::UboRing;
use super::world_gpu::{GpuChunkedLines, GpuChunkedPolys, GpuWorldBuffers};

#[inline]
fn chunk_matrix_of(scratch: &FrameScratch, ci: u32) -> Option<([f32; 16], f64, f64)> {
    scratch.chunk_matrices.get(ci as usize).copied()
}

fn record_world_poly_pass(
    pass: &StudioPassSpec,
    chunks: &[WorldChunkMeta],
    polys: &GpuChunkedPolys,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    if polys.mesh.is_none() {
        return;
    }
    let prog = ProgramId::from_shader_family(pass.shader);
    let is_river = matches!(pass.layer, StudioLayerId::RiverWater | StudioLayerId::RiverBars);
    let [v0, v1, v2, v3] = scratch.view_bounds_padded;
    for r in &polys.ranges {
        let Some(meta) = chunks.get(r.chunk_index as usize) else { continue };
        if !r.intersects_view(meta, v0, v1, v2, v3) {
            continue;
        }
        let Some((mat, ox, oy)) = chunk_matrix_of(scratch, r.chunk_index) else { continue };
        let mut ubo = TileDrawUniforms::from_studio_pass(mat, TileKey::new(0, 0, 0), pass);
        if is_river {
            ubo.tile_coord[0] = (ox * 1024.0).fract() as f32;
            ubo.tile_coord[1] = (oy * 1024.0).fract() as f32;
            ubo.extra[3] = INV_WORLD_CHUNK_SCALE as f32;
        }
        let ubo_off = ubos.push_tile(&ubo);
        scratch.commands.push(DrawCmd::WorldPoly {
            prog,
            stencil: pass.stencil,
            ubo_off,
            layer: pass.layer,
            first_index: r.first as i32,
            index_count: r.count as i32,
        });
    }
}

fn record_world_line_pass(
    pass: &StudioPassSpec,
    chunks: &[WorldChunkMeta],
    lines: &GpuChunkedLines,
    use_overrides: bool,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    let prog = ProgramId::from_shader_family(pass.shader);
    let [v0, v1, v2, v3] = scratch.view_bounds_padded;
    for (chunk_slot, c) in lines.chunks.iter().enumerate() {
        let Some(meta) = chunks.get(c.chunk_index as usize) else { continue };
        if !c.intersects_view(meta, v0, v1, v2, v3) {
            continue;
        }
        let Some((mat, _, _)) = chunk_matrix_of(scratch, c.chunk_index) else { continue };
        let mut ubo = TileDrawUniforms::from_studio_pass(mat, TileKey::new(0, 0, 0), pass);
        ubo.extra[3] = INV_WORLD_CHUNK_SCALE as f32;
        let ubo_off = ubos.push_tile(&ubo);
        scratch.commands.push(DrawCmd::WorldLine {
            prog,
            stencil: pass.stencil,
            ubo_off,
            layer: pass.layer,
            chunk_slot,
            use_overrides,
        });
    }
}

fn record_city_poly_pass(
    pass: &StudioPassSpec,
    cities: &CityGpuManager,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    let is_buildings = pass.layer == StudioLayerId::CityBuildings;
    for &(city_idx, mat, ox, oy, mpm) in &scratch.city_matrices {
        let Some(city) = cities.get(city_idx) else { continue };
        let mesh = match pass.layer {
            StudioLayerId::CityGround => city.city_ground.as_ref(),
            StudioLayerId::CityRailGround => city.city_rail_ground.as_ref(),
            StudioLayerId::CityWater => city.city_water.as_ref(),
            StudioLayerId::CityBuildings => city.city_buildings.as_ref(),
            _ => None,
        };
        let Some(mesh) = mesh else { continue };

        if is_buildings {
            for sr in &city.scene.shadow_ranges {
                if sr.index_count == 0 {
                    continue;
                }
                let mut su = TileDrawUniforms::from_studio_pass(mat, TileKey::new(0, 0, 0), pass);
                su.params0 = [sr.offset_local, sr.offset_local, f32::from(sr.height_class), 0.0];
                let ubo_off = ubos.push_tile(&su);
                scratch.commands.push(DrawCmd::CityPoly {
                    prog: ProgramId::CityPolygonShadow,
                    stencil: pass.stencil,
                    ubo_off,
                    city_idx,
                    layer: pass.layer,
                    first_index: sr.first_index as i32,
                    index_count: sr.index_count as i32,
                });
            }
        }
        let mut ubo = TileDrawUniforms::from_studio_pass(mat, TileKey::new(0, 0, 0), pass);
        ubo.tile_coord[0] = (ox * 16384.0).fract() as f32;
        ubo.tile_coord[1] = (oy * 16384.0).fract() as f32;
        ubo.extra[3] = mpm;
        let ubo_off = ubos.push_tile(&ubo);
        scratch.commands.push(DrawCmd::CityPoly {
            prog: ProgramId::CityPolygon,
            stencil: pass.stencil,
            ubo_off,
            city_idx,
            layer: pass.layer,
            first_index: 0,
            index_count: mesh.index_count,
        });
    }
}

fn record_city_lines(
    pass: &StudioPassSpec,
    kind: CityLineKind,
    prog: ProgramId,
    cities: &CityGpuManager,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    for &(city_idx, mat, _, _, mpm) in &scratch.city_matrices {
        let Some(city) = cities.get(city_idx) else { continue };
        let present = match kind {
            CityLineKind::Streets => city.city_streets.is_some(),
            CityLineKind::RailTracks => city.city_rail_tracks.is_some(),
            CityLineKind::Walls => city.city_walls.is_some(),
            CityLineKind::Details => city.city_details.is_some(),
            CityLineKind::RailDetails => city.city_rail_details.is_some(),
            CityLineKind::Routes => city.city_routes.is_some(),
            CityLineKind::Rails => city.city_rails.is_some(),
            CityLineKind::RailsThrough => city.city_rails_through.is_some(),
        };
        if !present {
            continue;
        }
        let mut ubo = TileDrawUniforms::from_studio_pass(mat, TileKey::new(0, 0, 0), pass);
        ubo.extra[3] = mpm;
        let ubo_off = ubos.push_tile(&ubo);
        scratch.commands.push(DrawCmd::CityLine { prog, stencil: pass.stencil, ubo_off, city_idx, kind });
    }
}

/// Stages the 3 UBOs (fill, dark casing, brass outline) for the active GPU highlight ring.
pub fn record_highlight_ring(
    cam: &CameraState,
    ring: &HighlightRingGpu,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    if !ring.is_active() {
        return;
    }
    let mat = chunk_rtc_matrix_webgl2(cam, ring.origin_nx, ring.origin_ny, INV_WORLD_CHUNK_SCALE);
    let make_ubo = |width_px: f32, color: [f32; 4], is_line: bool| TileDrawUniforms {
        tile_matrix: mat,
        tile_coord: [0.0, 0.0, 0.0, 1.0],
        params0: [width_px, 0.0, 0.0, 0.0],
        params1: [0.0; 4],
        color_a: color,
        color_b: [0.0; 4],
        color_c: [0.0; 4],
        extra: [0.0, 0.0, 0.0, if is_line { INV_WORLD_CHUNK_SCALE as f32 } else { 0.0 }],
        _pad1: [0.0; 4],
    };
    let fill_ubo = ubos.push_tile(&make_ubo(0.0, HIGHLIGHT_FILL_COLOR, false));
    let casing_ubo = ubos.push_tile(&make_ubo(HIGHLIGHT_CASING_WIDTH_PX, HIGHLIGHT_CASING_COLOR, true));
    let line_ubo = ubos.push_tile(&make_ubo(HIGHLIGHT_LINE_WIDTH_PX, HIGHLIGHT_LINE_COLOR, true));
    scratch.commands.push(DrawCmd::HighlightRing { fill_ubo, casing_ubo, line_ubo });
}

fn record_symbol_pass(
    pass: &StudioPassSpec,
    is_ocean: bool,
    cam: &CameraState,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    if pass.layer == StudioLayerId::CityMicroLabels {
        for i in 0..scratch.city_label_ranges.len() {
            let (city_idx, first_index, index_count) = scratch.city_label_ranges[i];
            let Some(&(_, mat, _, _, _)) = scratch.city_matrices.iter().find(|c| c.0 == city_idx) else {
                continue;
            };
            let ubo_off = ubos.push_tile(&TileDrawUniforms::from_studio_pass(mat, TileKey::new(0, 0, 0), pass));
            scratch.commands.push(DrawCmd::CitySymbols { ubo_off, is_ocean, city_idx, first_index, index_count });
        }
        return;
    }
    let Some(bucket) = world_symbol_bucket(pass.layer as u32) else { return };
    let (first_index, index_count) = scratch.world_symbol_ranges[bucket];
    if index_count <= 0 {
        return;
    }
    let mat = chunk_rtc_matrix_webgl2(cam, 0.0, 0.0, 1.0);
    let ubo_off = ubos.push_tile(&TileDrawUniforms::from_studio_pass(mat, TileKey::new(0, 0, 0), pass));
    scratch.commands.push(DrawCmd::WorldSymbols { ubo_off, is_ocean, first_index, index_count });
}

pub fn record_pass_layer(
    pass: &StudioPassSpec,
    cam: &CameraState,
    chunks: &[WorldChunkMeta],
    world_bufs: &GpuWorldBuffers,
    cities: &CityGpuManager,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    if pass.shader == ShaderFamily::Symbol {
        if let Some(is_ocean) = pass.symbol_ocean_pass {
            record_symbol_pass(pass, is_ocean, cam, ubos, scratch);
        }
        return;
    }
    match pass.layer {
        StudioLayerId::CityGround
        | StudioLayerId::CityRailGround
        | StudioLayerId::CityWater
        | StudioLayerId::CityBuildings => record_city_poly_pass(pass, cities, ubos, scratch),
        StudioLayerId::CityStreets => record_city_lines(pass, CityLineKind::Streets, ProgramId::CityLinePull, cities, ubos, scratch),
        StudioLayerId::CityRailTracks => record_city_lines(pass, CityLineKind::RailTracks, ProgramId::CityLinePull, cities, ubos, scratch),
        StudioLayerId::CityWalls => record_city_lines(pass, CityLineKind::Walls, ProgramId::CityLinePull, cities, ubos, scratch),
        StudioLayerId::CityDetails => record_city_lines(pass, CityLineKind::Details, ProgramId::CityLinePull, cities, ubos, scratch),
        StudioLayerId::CityRailDetails => record_city_lines(pass, CityLineKind::RailDetails, ProgramId::CityLinePull, cities, ubos, scratch),
        StudioLayerId::Routes => {
            if let Some(lines) = world_bufs.world_line_for_zoom(pass.layer, cam.zoom) {
                record_world_line_pass(pass, chunks, lines, scratch.override_count > 0, ubos, scratch);
            }
            record_city_lines(pass, CityLineKind::Routes, ProgramId::LinePull, cities, ubos, scratch);
        }
        StudioLayerId::Rails => {
            if let Some(lines) = world_bufs.world_line_for_zoom(pass.layer, cam.zoom) {
                record_world_line_pass(pass, chunks, lines, scratch.override_count > 0, ubos, scratch);
            }
            record_city_lines(pass, CityLineKind::Rails, ProgramId::LinePull, cities, ubos, scratch);
            record_city_lines(pass, CityLineKind::RailsThrough, ProgramId::LinePull, cities, ubos, scratch);
        }
        layer => {
            if let Some(polys) = world_bufs.world_poly(layer) {
                record_world_poly_pass(pass, chunks, polys, ubos, scratch);
            } else if let Some(lines) = world_bufs.world_line_for_zoom(layer, cam.zoom) {
                record_world_line_pass(pass, chunks, lines, false, ubos, scratch);
            }
        }
    }
}
