//! Settlement, standalone rural-site, and highlight-ring WebGL2 draw execution for the
//! `Painter` of `render_exec.rs`.

use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;
use web_sys::WebGl2RenderingContext as GL;

use crate::bakeoff_runtime::StencilMode;

use super::draw_cmd::{CityLineKind, IndexRange, PassState, SiteRef};
use super::programs::ProgramId;
use super::render_exec::{ExecCtx, Painter, TaggedVao};
use super::world_gpu::{GpuLineBuf, GpuPolyMesh};

fn resolve_site_poly<'a>(ctx: &'a ExecCtx<'a>, site: SiteRef, layer: StudioLayerId) -> Option<&'a GpuPolyMesh> {
    if site.is_rural {
        ctx.cities.get_rural(site.idx)?.poly(layer)
    } else {
        ctx.cities.get(site.idx)?.poly(layer)
    }
}

fn resolve_site_line<'a>(ctx: &'a ExecCtx<'a>, site: SiteRef, kind: CityLineKind) -> Option<&'a GpuLineBuf> {
    if site.is_rural {
        ctx.cities.get_rural(site.idx)?.line(kind)
    } else {
        ctx.cities.get(site.idx)?.line(kind)
    }
}

impl<'a> Painter<'a> {
    /// The micro-label vertex array of a prepared settlement or rural site.
    pub(super) fn site_label_vao(&self, site: SiteRef) -> Option<TaggedVao<'a>> {
        let ctx = self.ctx;
        if site.is_rural {
            let rural = ctx.cities.get_rural(site.idx)?;
            return Some((rural.micro_label_vao_tag, rural.micro_label_vao.as_ref()?));
        }
        let city = ctx.cities.get(site.idx)?;
        Some((city.micro_label_vao_tag, city.micro_label_vao.as_ref()?))
    }

    pub(super) fn city_poly(&mut self, pass: PassState, site: SiteRef, layer: StudioLayerId, range: IndexRange) {
        let ctx = self.ctx;
        let Some(mesh) = resolve_site_poly(ctx, site, layer) else { return };
        if !self.begin_mesh_pass(pass) {
            return;
        }
        self.state.bind_vao(ctx.gl, mesh.vao_tag, Some(&mesh.vao));
        self.ubos.bind_slot(ctx.gl, pass.ubo_off);
        ctx.gl.draw_elements_with_i32(GL::TRIANGLES, range.count, GL::UNSIGNED_INT, range.first * 4);
    }

    pub(super) fn city_line(&mut self, pass: PassState, site: SiteRef, kind: CityLineKind) {
        let ctx = self.ctx;
        let Some(buf) = resolve_site_line(ctx, site, kind) else { return };
        if !self.begin_mesh_pass(pass) {
            return;
        }
        if pass.prog == ProgramId::LinePull {
            self.state.set_line_overrides(ctx.gl, ctx.programs, &[]);
        }
        self.state.bind_vao(ctx.gl, buf.vao_tag, Some(&buf.vao));
        self.ubos.bind_slot(ctx.gl, pass.ubo_off);
        ctx.gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, buf.seg_count);
    }

    pub(super) fn highlight_ring(&mut self, fill_ubo: i32, casing_ubo: i32, line_ubo: i32) {
        let (ctx, gl) = (self.ctx, self.ctx.gl);
        self.state.set_aux_write(gl, ctx.targets, true);
        self.state.set_stencil_mode(gl, StencilMode::None);
        self.state.set_scissor(gl, None);
        if let Some(fill) = ctx.highlight_ring.fill.as_ref() {
            if self.state.use_program(gl, ctx.programs, ProgramId::Polygon) {
                self.state.bind_vao(gl, fill.vao_tag, Some(&fill.vao));
                self.ubos.bind_slot(gl, fill_ubo);
                gl.draw_elements_with_i32(GL::TRIANGLES, fill.index_count, GL::UNSIGNED_INT, 0);
            }
        }
        if let Some(stroke) = ctx.highlight_ring.stroke.as_ref() {
            if self.state.use_program(gl, ctx.programs, ProgramId::LinePull) {
                self.state.set_line_overrides(gl, ctx.programs, &[]);
                self.state.bind_vao(gl, stroke.vao_tag, Some(&stroke.vao));
                self.ubos.bind_slot(gl, casing_ubo);
                gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, stroke.seg_count);
                self.ubos.bind_slot(gl, line_ubo);
                gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, stroke.seg_count);
            }
        }
    }
}
