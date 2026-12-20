//! Per-layer pass recording helpers for `render_plan.rs` (world RTC polygons/lines, city
//! polygons/shadows/lines, city macro-road/rail overrides, and culled symbols).

use fmg_worldgen::bakeoff_tiles::SliceLayerId;

use crate::bakeoff_runtime::{
    chunk_rtc_matrix_webgl2, CameraState, LayerPassSpec, TileDrawUniforms, TileKey,
};

use super::cities::CityGpuManager;
use super::programs::ProgramId;
use super::render_plan::{CityLineKind, DrawCmd, FrameScratch, INV_WORLD_CHUNK_SCALE};
use super::ubo_ring::UboRing;
use super::world_gpu::{GpuChunkedLines, GpuChunkedPolys, GpuWorldBuffers};

fn chunk_matrix_of(scratch: &FrameScratch, ci: u32) -> Option<([f32; 16], f64, f64)> {
    scratch
        .chunk_matrices
        .iter()
        .find(|(id, _, _, _)| *id == ci)
        .map(|&(_, mat, ox, oy)| (mat, ox, oy))
}

fn record_world_poly_pass(
    pass: &LayerPassSpec,
    layer: SliceLayerId,
    polys: &GpuChunkedPolys,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    if polys.mesh.is_none() {
        return;
    }
    let prog = ProgramId::from_shader_family(pass.shader);
    let is_river = matches!(layer, SliceLayerId::RiverWater | SliceLayerId::RiverBars);
    for r in &polys.ranges {
        if !scratch.visible_chunk_set.contains(&r.chunk_index) {
            continue;
        }
        let Some((mat, ox, oy)) = chunk_matrix_of(scratch, r.chunk_index) else { continue };
        let mut ubo = TileDrawUniforms::from_pass(mat, TileKey::new(0, 0, 0), pass);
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
            layer,
            first_index: r.first as i32,
            index_count: r.count as i32,
        });
    }
}

fn record_world_line_pass(
    pass: &LayerPassSpec,
    layer: SliceLayerId,
    lines: &GpuChunkedLines,
    use_overrides: bool,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    let prog = ProgramId::from_shader_family(pass.shader);
    for (chunk_slot, c) in lines.chunks.iter().enumerate() {
        if !scratch.visible_chunk_set.contains(&c.chunk_index) {
            continue;
        }
        let Some((mat, _, _)) = chunk_matrix_of(scratch, c.chunk_index) else { continue };
        let mut ubo = TileDrawUniforms::from_pass(mat, TileKey::new(0, 0, 0), pass);
        ubo.extra[3] = INV_WORLD_CHUNK_SCALE as f32;
        let ubo_off = ubos.push_tile(&ubo);
        scratch.commands.push(DrawCmd::WorldLine {
            prog,
            stencil: pass.stencil,
            ubo_off,
            layer,
            chunk_slot,
            use_overrides,
        });
    }
}

fn record_city_poly_pass(
    pass: &LayerPassSpec,
    layer: SliceLayerId,
    cities: &CityGpuManager,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    let is_buildings = layer == SliceLayerId::CityBuildings;
    for &(city_idx, mat, ox, oy, mpm) in &scratch.city_matrices {
        let Some(city) = cities.get(city_idx) else { continue };
        let mesh = match layer {
            SliceLayerId::CityGround => city.city_ground.as_ref(),
            SliceLayerId::CityRailGround => city.city_rail_ground.as_ref(),
            SliceLayerId::CityWater => city.city_water.as_ref(),
            SliceLayerId::CityBuildings => city.city_buildings.as_ref(),
            _ => None,
        };
        let Some(mesh) = mesh else { continue };

        if is_buildings {
            for sr in &city.scene.shadow_ranges {
                if sr.index_count == 0 {
                    continue;
                }
                let mut su = TileDrawUniforms::from_pass(mat, TileKey::new(0, 0, 0), pass);
                su.params0 = [sr.offset_local, sr.offset_local, f32::from(sr.height_class), 0.0];
                let ubo_off = ubos.push_tile(&su);
                scratch.commands.push(DrawCmd::CityPoly {
                    prog: ProgramId::CityPolygonShadow,
                    stencil: pass.stencil,
                    ubo_off,
                    city_idx,
                    layer,
                    first_index: sr.first_index as i32,
                    index_count: sr.index_count as i32,
                });
            }
        }
        let mut ubo = TileDrawUniforms::from_pass(mat, TileKey::new(0, 0, 0), pass);
        ubo.tile_coord[0] = (ox * 16384.0).fract() as f32;
        ubo.tile_coord[1] = (oy * 16384.0).fract() as f32;
        ubo.extra[3] = mpm;
        let ubo_off = ubos.push_tile(&ubo);
        scratch.commands.push(DrawCmd::CityPoly {
            prog: ProgramId::CityPolygon,
            stencil: pass.stencil,
            ubo_off,
            city_idx,
            layer,
            first_index: 0,
            index_count: mesh.index_count,
        });
    }
}

fn record_city_lines(
    pass: &LayerPassSpec,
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
            CityLineKind::Routes => city.city_routes.is_some(),
            CityLineKind::Rails => city.city_rails.is_some(),
            CityLineKind::RailsThrough => city.city_rails_through.is_some(),
        };
        if !present {
            continue;
        }
        let mut ubo = TileDrawUniforms::from_pass(mat, TileKey::new(0, 0, 0), pass);
        ubo.extra[3] = mpm;
        let ubo_off = ubos.push_tile(&ubo);
        scratch.commands.push(DrawCmd::CityLine { prog, stencil: pass.stencil, ubo_off, city_idx, kind });
    }
}

pub fn record_pass_layer(
    pass: &LayerPassSpec,
    layer: SliceLayerId,
    cam: &CameraState,
    world_bufs: &GpuWorldBuffers,
    cities: &CityGpuManager,
    ubos: &mut UboRing,
    scratch: &mut FrameScratch,
) {
    let has_overrides = scratch.override_count > 0;
    match (layer, pass.symbol_ocean_pass) {
        (SliceLayerId::MapOcean, _) => record_world_poly_pass(pass, layer, &world_bufs.map_ocean, ubos, scratch),
        (SliceLayerId::Landmass, _) => record_world_poly_pass(pass, layer, &world_bufs.landmass, ubos, scratch),
        (SliceLayerId::Polities, _) => record_world_poly_pass(pass, layer, &world_bufs.polities, ubos, scratch),
        (SliceLayerId::Lakes, _) => record_world_poly_pass(pass, layer, &world_bufs.lakes, ubos, scratch),
        (SliceLayerId::RiverWater, _) => record_world_poly_pass(pass, layer, &world_bufs.river_water, ubos, scratch),
        (SliceLayerId::RiverBars, _) => record_world_poly_pass(pass, layer, &world_bufs.river_bars, ubos, scratch),
        (SliceLayerId::Rivers, _) => record_world_line_pass(pass, layer, &world_bufs.rivers, false, ubos, scratch),
        (SliceLayerId::Borders, _) => record_world_line_pass(pass, layer, &world_bufs.borders, false, ubos, scratch),
        (SliceLayerId::Coastlines, _) => record_world_line_pass(pass, layer, &world_bufs.coastlines, false, ubos, scratch),
        (SliceLayerId::MapFrame, _) => record_world_line_pass(pass, layer, &world_bufs.map_frame, false, ubos, scratch),
        (SliceLayerId::Routes, _) => {
            record_world_line_pass(pass, layer, &world_bufs.routes, has_overrides, ubos, scratch);
            record_city_lines(pass, CityLineKind::Routes, ProgramId::LinePull, cities, ubos, scratch);
        }
        (SliceLayerId::Rails, _) => {
            record_world_line_pass(pass, layer, &world_bufs.rails, has_overrides, ubos, scratch);
            record_city_lines(pass, CityLineKind::Rails, ProgramId::LinePull, cities, ubos, scratch);
            record_city_lines(pass, CityLineKind::RailsThrough, ProgramId::LinePull, cities, ubos, scratch);
        }
        (SliceLayerId::CityGround | SliceLayerId::CityRailGround | SliceLayerId::CityWater | SliceLayerId::CityBuildings, _) => {
            record_city_poly_pass(pass, layer, cities, ubos, scratch);
        }
        (SliceLayerId::CityStreets, _) => record_city_lines(pass, CityLineKind::Streets, ProgramId::CityLinePull, cities, ubos, scratch),
        (SliceLayerId::CityRailTracks, _) => record_city_lines(pass, CityLineKind::RailTracks, ProgramId::CityLinePull, cities, ubos, scratch),
        (SliceLayerId::CityWalls, _) => record_city_lines(pass, CityLineKind::Walls, ProgramId::CityLinePull, cities, ubos, scratch),
        (SliceLayerId::CountryLabels, Some(is_ocean)) if !scratch.world_label_indices.is_empty() => {
            let mat = chunk_rtc_matrix_webgl2(cam, 0.0, 0.0, 1.0);
            let ubo_off = ubos.push_tile(&TileDrawUniforms::from_pass(mat, TileKey::new(0, 0, 0), pass));
            scratch.commands.push(DrawCmd::WorldSymbols {
                ubo_off,
                is_ocean,
                index_count: scratch.world_label_indices.len() as i32,
            });
        }
        (SliceLayerId::CityMicroLabels, Some(is_ocean)) => {
            for i in 0..scratch.city_label_ranges.len() {
                let (city_idx, first_index, index_count) = scratch.city_label_ranges[i];
                let Some(&(_, mat, _, _, _)) = scratch.city_matrices.iter().find(|c| c.0 == city_idx) else { continue };
                let ubo_off = ubos.push_tile(&TileDrawUniforms::from_pass(mat, TileKey::new(0, 0, 0), pass));
                scratch.commands.push(DrawCmd::CitySymbols { ubo_off, is_ocean, city_idx, first_index, index_count });
            }
        }
        _ => {}
    }
}
