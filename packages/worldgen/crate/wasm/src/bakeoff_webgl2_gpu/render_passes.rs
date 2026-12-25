//! Per-layer pass recording (`PassRecorder`) across all 49 Studio layers: world RTC
//! polygons/lines (eager + lazy overlays), per-chunk `f64` city override boxes, settlement +
//! standalone rural-site polygons/shadows/lines/details, GPU ward highlight ring, and 10-layer
//! culled symbols.

use fmg_worldgen::bakeoff_world_gpu::{ShadowClassRange, StudioLayerId};

use crate::bakeoff_runtime::{
    chunk_rtc_matrix_webgl2, ShaderFamily, StudioPassSpec, TileDrawUniforms, TileKey,
};

use super::draw_cmd::{CityLineKind, DrawCmd, IndexRange, OverrideSpan, PassState, SiteRef};
use super::highlight_gpu::{
    HIGHLIGHT_CASING_COLOR, HIGHLIGHT_CASING_WIDTH_PX, HIGHLIGHT_FILL_COLOR, HIGHLIGHT_LINE_COLOR,
    HIGHLIGHT_LINE_WIDTH_PX,
};
use super::label_cull::world_symbol_bucket;
use super::programs::ProgramId;
use super::render_plan::{
    stage_chunk_overrides, FrameInputs, FrameScratch, SiteMatrix, INV_WORLD_CHUNK_SCALE,
};
use super::ubo_ring::UboRing;
use super::world_gpu::{GpuChunkedLines, GpuChunkedPolys};

/// Stages `pass` drawn through `mat` with no tile coordinate.
#[inline]
fn pass_uniforms(mat: [f32; 16], pass: &StudioPassSpec) -> TileDrawUniforms {
    TileDrawUniforms::from_studio_pass(mat, TileKey::new(0, 0, 0), pass)
}

/// Records one site's polygon layer: its building shadows first when `shadows` is given.
fn emit_site_poly(
    pass: &StudioPassSpec,
    site: SiteRef,
    m: &SiteMatrix,
    index_count: i32,
    shadows: Option<&[ShadowClassRange; 4]>,
    ubos: &mut UboRing,
    commands: &mut Vec<DrawCmd>,
) {
    for sr in shadows.into_iter().flatten().filter(|sr| sr.index_count != 0) {
        let mut su = pass_uniforms(m.mat, pass);
        su.params0 = [sr.offset_local, sr.offset_local, f32::from(sr.height_class), 0.0];
        let state = PassState {
            prog: ProgramId::CityPolygonShadow,
            stencil: pass.stencil,
            ubo_off: ubos.push_tile(&su),
        };
        let range = IndexRange { first: sr.first_index as i32, count: sr.index_count as i32 };
        commands.push(DrawCmd::CityPoly { pass: state, site, layer: pass.layer, range });
    }
    let mut ubo = pass_uniforms(m.mat, pass);
    ubo.tile_coord[0] = (m.origin_nx * 16384.0).fract() as f32;
    ubo.tile_coord[1] = (m.origin_ny * 16384.0).fract() as f32;
    ubo.extra[3] = m.merc_per_meter;
    let state =
        PassState { prog: ProgramId::CityPolygon, stencil: pass.stencil, ubo_off: ubos.push_tile(&ubo) };
    let range = IndexRange { first: 0, count: index_count };
    commands.push(DrawCmd::CityPoly { pass: state, site, layer: pass.layer, range });
}

/// Records passes for one frame: what is drawn (`inp`) and where the draws are staged.
pub struct PassRecorder<'a> {
    pub inp: &'a FrameInputs<'a>,
    pub ubos: &'a mut UboRing,
    pub scratch: &'a mut FrameScratch,
}

impl PassRecorder<'_> {
    fn world_poly_pass(&mut self, pass: &StudioPassSpec, polys: &GpuChunkedPolys) {
        if polys.mesh.is_none() {
            return;
        }
        let chunks = &self.inp.world_gpu.scene.chunks;
        let prog = ProgramId::from_shader_family(pass.shader);
        let is_river = matches!(pass.layer, StudioLayerId::RiverWater | StudioLayerId::RiverBars);
        let [v0, v1, v2, v3] = self.scratch.view_bounds_padded;
        for r in &polys.ranges {
            let Some(meta) = chunks.get(r.chunk_index as usize) else { continue };
            if !r.intersects_view(meta, v0, v1, v2, v3) {
                continue;
            }
            let Some(&cm) = self.scratch.chunk_matrices.get(r.chunk_index as usize) else { continue };
            let mut ubo = pass_uniforms(cm.mat, pass);
            if is_river {
                ubo.tile_coord[0] = (cm.origin_nx * 1024.0).fract() as f32;
                ubo.tile_coord[1] = (cm.origin_ny * 1024.0).fract() as f32;
                ubo.extra[3] = INV_WORLD_CHUNK_SCALE as f32;
            }
            let state = PassState { prog, stencil: pass.stencil, ubo_off: self.ubos.push_tile(&ubo) };
            let range = IndexRange { first: r.first as i32, count: r.count as i32 };
            self.scratch.commands.push(DrawCmd::WorldPoly { pass: state, layer: pass.layer, range });
        }
    }

    fn world_line_pass(&mut self, pass: &StudioPassSpec, lines: &GpuChunkedLines, use_overrides: bool) {
        let chunks = &self.inp.world_gpu.scene.chunks;
        let prog = ProgramId::from_shader_family(pass.shader);
        let [v0, v1, v2, v3] = self.scratch.view_bounds_padded;
        for (chunk_slot, c) in lines.chunks.iter().enumerate() {
            let Some(meta) = chunks.get(c.chunk_index as usize) else { continue };
            if !c.intersects_view(meta, v0, v1, v2, v3) {
                continue;
            }
            let Some(&cm) = self.scratch.chunk_matrices.get(c.chunk_index as usize) else { continue };
            let overrides = if use_overrides {
                stage_chunk_overrides(self.inp.cam, c.merc_bounds(meta), self.scratch)
            } else {
                OverrideSpan::default()
            };
            let mut ubo = pass_uniforms(cm.mat, pass);
            ubo.extra[3] = INV_WORLD_CHUNK_SCALE as f32;
            let state = PassState { prog, stencil: pass.stencil, ubo_off: self.ubos.push_tile(&ubo) };
            self.scratch.commands.push(DrawCmd::WorldLine {
                pass: state, layer: pass.layer, chunk_slot, overrides,
            });
        }
    }

    fn city_poly_pass(&mut self, pass: &StudioPassSpec) {
        let cities = self.inp.cities;
        let is_buildings = pass.layer == StudioLayerId::CityBuildings;
        for m in &self.scratch.city_matrices {
            let Some(city) = cities.get(m.idx) else { continue };
            let Some(mesh) = city.poly(pass.layer) else { continue };
            let sh = is_buildings.then_some(&city.scene.shadow_ranges);
            let site = SiteRef { idx: m.idx, is_rural: false };
            emit_site_poly(pass, site, m, mesh.index_count, sh, self.ubos, &mut self.scratch.commands);
        }
        for m in &self.scratch.rural_matrices {
            let Some(rural) = cities.get_rural(m.idx) else { continue };
            let Some(mesh) = rural.poly(pass.layer) else { continue };
            let sh = is_buildings.then_some(&rural.scene.shadow_ranges);
            let site = SiteRef { idx: m.idx, is_rural: true };
            emit_site_poly(pass, site, m, mesh.index_count, sh, self.ubos, &mut self.scratch.commands);
        }
    }

    /// Records one line draw of `kind` for the site behind `m`.
    fn push_site_line(&mut self, pass: &StudioPassSpec, prog: ProgramId, m: SiteMatrix, site: SiteRef, kind: CityLineKind) {
        let mut ubo = pass_uniforms(m.mat, pass);
        ubo.extra[3] = m.merc_per_meter;
        let state = PassState { prog, stencil: pass.stencil, ubo_off: self.ubos.push_tile(&ubo) };
        self.scratch.commands.push(DrawCmd::CityLine { pass: state, site, kind });
    }

    fn city_lines(&mut self, pass: &StudioPassSpec, kind: CityLineKind, prog: ProgramId) {
        let cities = self.inp.cities;
        for i in 0..self.scratch.city_matrices.len() {
            let m = self.scratch.city_matrices[i];
            if cities.get(m.idx).is_some_and(|city| city.line(kind).is_some()) {
                self.push_site_line(pass, prog, m, SiteRef { idx: m.idx, is_rural: false }, kind);
            }
        }
        for i in 0..self.scratch.rural_matrices.len() {
            let m = self.scratch.rural_matrices[i];
            if cities.get_rural(m.idx).is_some_and(|rural| rural.line(kind).is_some()) {
                self.push_site_line(pass, prog, m, SiteRef { idx: m.idx, is_rural: true }, kind);
            }
        }
    }

    /// Stages the 3 UBOs (fill, dark casing, brass outline) for the active GPU highlight ring.
    pub fn highlight_ring(&mut self) {
        let ring = self.inp.highlight_ring;
        if !ring.is_active() {
            return;
        }
        let mat = chunk_rtc_matrix_webgl2(self.inp.cam, ring.origin_nx, ring.origin_ny, INV_WORLD_CHUNK_SCALE);
        let make_ubo = |width_px: f32, color: [f32; 4], is_line: bool| TileDrawUniforms {
            tile_matrix: mat, tile_coord: [0.0, 0.0, 0.0, 1.0], params0: [width_px, 0.0, 0.0, 0.0],
            params1: [0.0; 4], color_a: color, color_b: [0.0; 4], color_c: [0.0; 4],
            extra: [0.0, 0.0, 0.0, if is_line { INV_WORLD_CHUNK_SCALE as f32 } else { 0.0 }], _pad1: [0.0; 4],
        };
        let fill_ubo = self.ubos.push_tile(&make_ubo(0.0, HIGHLIGHT_FILL_COLOR, false));
        let casing_ubo = self.ubos.push_tile(&make_ubo(HIGHLIGHT_CASING_WIDTH_PX, HIGHLIGHT_CASING_COLOR, true));
        let line_ubo = self.ubos.push_tile(&make_ubo(HIGHLIGHT_LINE_WIDTH_PX, HIGHLIGHT_LINE_COLOR, true));
        self.scratch.commands.push(DrawCmd::HighlightRing { fill_ubo, casing_ubo, line_ubo });
    }

    fn symbol_pass(&mut self, pass: &StudioPassSpec, is_ocean: bool) {
        if pass.layer == StudioLayerId::CityMicroLabels {
            for i in 0..self.scratch.city_label_ranges.len() {
                let (site, range) = self.scratch.city_label_ranges[i];
                let mats = if site.is_rural { &self.scratch.rural_matrices } else { &self.scratch.city_matrices };
                let Some(m) = mats.iter().find(|m| m.idx == site.idx) else { continue };
                let ubo_off = self.ubos.push_tile(&pass_uniforms(m.mat, pass));
                self.scratch.commands.push(DrawCmd::CitySymbols { ubo_off, is_ocean, site, range });
            }
            return;
        }
        let Some(bucket) = world_symbol_bucket(pass.layer as u32) else { return };
        let range = self.scratch.world_symbol_ranges[bucket];
        if range.count <= 0 {
            return;
        }
        let mat = chunk_rtc_matrix_webgl2(self.inp.cam, 0.0, 0.0, 1.0);
        let ubo_off = self.ubos.push_tile(&pass_uniforms(mat, pass));
        self.scratch.commands.push(DrawCmd::WorldSymbols { ubo_off, is_ocean, range });
    }

    /// A world line layer that the towns in view redraw in their own detail.
    fn world_plus_city_override(&mut self, pass: &StudioPassSpec, kind: CityLineKind) {
        let has_ovr = !self.scratch.all_override_boxes.is_empty();
        if let Some(lines) = self.inp.world_bufs.world_line_for_zoom(pass.layer, self.inp.cam.zoom) {
            self.world_line_pass(pass, lines, has_ovr);
        }
        self.city_lines(pass, kind, ProgramId::LinePull);
    }

    pub fn pass_layer(&mut self, pass: &StudioPassSpec) {
        if pass.shader == ShaderFamily::Symbol {
            if let Some(is_ocean) = pass.symbol_ocean_pass {
                self.symbol_pass(pass, is_ocean);
            }
            return;
        }
        let city_lines = ProgramId::CityLinePull;
        match pass.layer {
            StudioLayerId::CityGround
            | StudioLayerId::CityRailGround
            | StudioLayerId::CityWater
            | StudioLayerId::CityBuildings => self.city_poly_pass(pass),
            StudioLayerId::CityStreets => self.city_lines(pass, CityLineKind::Streets, city_lines),
            StudioLayerId::CityRailTracks => self.city_lines(pass, CityLineKind::RailTracks, city_lines),
            StudioLayerId::CityWalls => self.city_lines(pass, CityLineKind::Walls, city_lines),
            StudioLayerId::CityDetails => self.city_lines(pass, CityLineKind::Details, city_lines),
            StudioLayerId::CityRailDetails => self.city_lines(pass, CityLineKind::RailDetails, city_lines),
            StudioLayerId::Routes => self.world_plus_city_override(pass, CityLineKind::Routes),
            StudioLayerId::Rails => {
                self.world_plus_city_override(pass, CityLineKind::Rails);
                self.city_lines(pass, CityLineKind::RailsThrough, ProgramId::LinePull);
            }
            StudioLayerId::RailServices => self.world_plus_city_override(pass, CityLineKind::RailServices),
            StudioLayerId::Airships => self.world_plus_city_override(pass, CityLineKind::Airships),
            StudioLayerId::Teleportation => self.world_plus_city_override(pass, CityLineKind::Teleportation),
            layer => {
                if let Some(polys) = self.inp.world_bufs.world_poly(layer) {
                    self.world_poly_pass(pass, polys);
                } else if let Some(lines) = self.inp.world_bufs.world_line_for_zoom(layer, self.inp.cam.zoom) {
                    self.world_line_pass(pass, lines, false);
                }
            }
        }
    }
}
