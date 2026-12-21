//! Settlement, standalone rural-site, and highlight-ring WebGL2 draw execution helpers for
//! `render_exec.rs`.

use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;
use web_sys::WebGl2RenderingContext as GL;

use crate::bakeoff_runtime::StencilMode;

use super::programs::ProgramId;
use super::render_exec::ExecCtx;
use super::render_plan::CityLineKind;
use super::state_cache::GlStateCache;
use super::ubo_ring::UboRing;
use super::world_gpu::{GpuLineBuf, GpuPolyMesh};

fn resolve_site_poly<'a>(
    ctx: &'a ExecCtx<'a>,
    city_idx: usize,
    is_rural: bool,
    layer: StudioLayerId,
) -> Option<&'a GpuPolyMesh> {
    if is_rural {
        let rural = ctx.cities.get_rural(city_idx)?;
        return match layer {
            StudioLayerId::CityGround => rural.city_ground.as_ref(),
            StudioLayerId::CityWater => rural.city_water.as_ref(),
            StudioLayerId::CityBuildings => rural.city_buildings.as_ref(),
            _ => None,
        };
    }
    let city = ctx.cities.get(city_idx)?;
    match layer {
        StudioLayerId::CityGround => city.city_ground.as_ref(),
        StudioLayerId::CityRailGround => city.city_rail_ground.as_ref(),
        StudioLayerId::CityWater => city.city_water.as_ref(),
        StudioLayerId::CityBuildings => city.city_buildings.as_ref(),
        _ => None,
    }
}

fn resolve_site_line<'a>(
    ctx: &'a ExecCtx<'a>,
    city_idx: usize,
    is_rural: bool,
    kind: CityLineKind,
) -> Option<&'a GpuLineBuf> {
    if is_rural {
        let rural = ctx.cities.get_rural(city_idx)?;
        return match kind {
            CityLineKind::Streets => rural.city_streets.as_ref(),
            CityLineKind::Walls => rural.city_walls.as_ref(),
            CityLineKind::Details => rural.city_details.as_ref(),
            _ => None,
        };
    }
    let city = ctx.cities.get(city_idx)?;
    match kind {
        CityLineKind::Streets => city.city_streets.as_ref(),
        CityLineKind::RailTracks => city.city_rail_tracks.as_ref(),
        CityLineKind::Walls => city.city_walls.as_ref(),
        CityLineKind::Details => city.city_details.as_ref(),
        CityLineKind::RailDetails => city.city_rail_details.as_ref(),
        CityLineKind::Routes => city.city_routes.as_ref(),
        CityLineKind::Rails => city.city_rails.as_ref(),
        CityLineKind::RailsThrough => city.city_rails_through.as_ref(),
        CityLineKind::RailServices => city.city_rail_services.as_ref(),
        CityLineKind::Airships => city.city_airships.as_ref(),
        CityLineKind::Teleportation => city.city_teleportation.as_ref(),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn exec_city_poly(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    prog: ProgramId,
    stencil: StencilMode,
    ubo_off: i32,
    city_idx: usize,
    is_rural: bool,
    layer: StudioLayerId,
    first_index: i32,
    index_count: i32,
) -> u32 {
    let Some(mesh) = resolve_site_poly(ctx, city_idx, is_rural, layer) else { return 0 };
    if !state.use_program(ctx.gl, ctx.programs, prog) { return 0; }
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, stencil);
    state.set_scissor(ctx.gl, None);
    state.bind_vao(ctx.gl, mesh.vao_tag, Some(&mesh.vao));
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_elements_with_i32(GL::TRIANGLES, index_count, GL::UNSIGNED_INT, first_index * 4);
    1
}

#[allow(clippy::too_many_arguments)]
pub(super) fn exec_city_line(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    prog: ProgramId,
    stencil: StencilMode,
    ubo_off: i32,
    city_idx: usize,
    is_rural: bool,
    kind: CityLineKind,
) -> u32 {
    let Some(buf) = resolve_site_line(ctx, city_idx, is_rural, kind) else { return 0 };
    if !state.use_program(ctx.gl, ctx.programs, prog) { return 0; }
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, stencil);
    state.set_scissor(ctx.gl, None);
    if prog == ProgramId::LinePull {
        state.set_line_overrides(ctx.gl, ctx.programs, 0, &[]);
    }
    state.bind_vao(ctx.gl, buf.vao_tag, Some(&buf.vao));
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, buf.seg_count);
    1
}

pub(super) fn exec_highlight_ring(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    fill_ubo: i32,
    casing_ubo: i32,
    line_ubo: i32,
) -> u32 {
    let mut draws = 0u32;
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, StencilMode::None);
    state.set_scissor(ctx.gl, None);
    if let Some(fill) = ctx.highlight_ring.fill.as_ref() {
        if state.use_program(ctx.gl, ctx.programs, ProgramId::Polygon) {
            state.bind_vao(ctx.gl, fill.vao_tag, Some(&fill.vao));
            ubos.bind_slot(ctx.gl, fill_ubo);
            ctx.gl.draw_elements_with_i32(GL::TRIANGLES, fill.index_count, GL::UNSIGNED_INT, 0);
            draws += 1;
        }
    }
    if let Some(stroke) = ctx.highlight_ring.stroke.as_ref() {
        if state.use_program(ctx.gl, ctx.programs, ProgramId::LinePull) {
            state.set_line_overrides(ctx.gl, ctx.programs, 0, &[]);
            state.bind_vao(ctx.gl, stroke.vao_tag, Some(&stroke.vao));
            ubos.bind_slot(ctx.gl, casing_ubo);
            ctx.gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, stroke.seg_count);
            ubos.bind_slot(ctx.gl, line_ubo);
            ctx.gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, stroke.seg_count);
            draws += 2;
        }
    }
    draws
}
