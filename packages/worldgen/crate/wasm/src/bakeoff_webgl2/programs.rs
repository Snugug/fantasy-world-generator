//! Two-phase parallel WebGL2 program compilation (`ProgramSet::begin_compile_all` + `finalize`)
//! overlapping ANGLE shader compilation with world generation via `KHR_parallel_shader_compile`,
//! sharing identical vertex shaders across terrain, river, and post-process programs.

use web_sys::{WebGl2RenderingContext as GL, WebGlProgram, WebGlShader};

pub use super::program_sources::{
    fragment_shader_source_for, shader_sources_for, vertex_shader_source_for, ProgramId,
    VertexShaderId, FRAME_UBO_BINDING, PROGRAM_COUNT, TILE_UBO_BINDING, VERTEX_SHADER_COUNT,
};

fn start_shader(gl: &GL, kind: u32, src: &str, label: &str) -> Result<WebGlShader, String> {
    let shader = gl
        .create_shader(kind)
        .ok_or_else(|| format!("create_shader failed for {label}"))?;
    gl.shader_source(&shader, src);
    gl.compile_shader(&shader);
    Ok(shader)
}

fn format_link_failure(
    gl: &GL,
    prog: &WebGlProgram,
    vs: &WebGlShader,
    fs: &WebGlShader,
    id: ProgramId,
) -> String {
    let vs_ok = gl.get_shader_parameter(vs, GL::COMPILE_STATUS).as_bool().unwrap_or(false);
    let fs_ok = gl.get_shader_parameter(fs, GL::COMPILE_STATUS).as_bool().unwrap_or(false);
    let mut msg = format!("GLSL link failed ({}):", id.name());
    if !vs_ok {
        let log = gl.get_shader_info_log(vs).unwrap_or_default();
        msg.push_str(&format!(" VS compile error: {log}"));
    }
    if !fs_ok {
        let log = gl.get_shader_info_log(fs).unwrap_or_default();
        msg.push_str(&format!(" FS compile error: {log}"));
    }
    let plog = gl.get_program_info_log(prog).unwrap_or_default();
    if !plog.is_empty() {
        msg.push_str(&format!(" Program log: {plog}"));
    }
    msg
}

fn bind_static_program_state(gl: &GL, prog: &WebGlProgram, id: ProgramId) {
    let frame_idx = gl.get_uniform_block_index(prog, "FrameBlock");
    if frame_idx != GL::INVALID_INDEX {
        gl.uniform_block_binding(prog, frame_idx, FRAME_UBO_BINDING);
    }
    let tile_idx = gl.get_uniform_block_index(prog, "TileDrawBlock");
    if tile_idx != GL::INVALID_INDEX {
        gl.uniform_block_binding(prog, tile_idx, TILE_UBO_BINDING);
    }
    gl.use_program(Some(prog));
    match id {
        ProgramId::TerrainHillshade | ProgramId::TerrainParchment => {
            if let Some(loc) = gl.get_uniform_location(prog, "u_terrainTex") {
                gl.uniform1i(Some(&loc), 0);
            }
        }
        ProgramId::Symbol => {
            if let Some(loc) = gl.get_uniform_location(prog, "u_glyphAtlasTex") {
                gl.uniform1i(Some(&loc), 0);
            }
        }
        ProgramId::CoastalShelf | ProgramId::ParchmentGrain => {
            if let Some(loc) = gl.get_uniform_location(prog, "u_sceneColorTex") {
                gl.uniform1i(Some(&loc), 0);
            }
            if let Some(loc) = gl.get_uniform_location(prog, "u_sceneAuxTex") {
                gl.uniform1i(Some(&loc), 1);
            }
        }
        _ => {}
    }
}

struct PendingShaders {
    vs: [Option<WebGlShader>; VERTEX_SHADER_COUNT],
    fs: [Option<WebGlShader>; PROGRAM_COUNT],
}

impl PendingShaders {
    fn empty() -> Self {
        Self {
            vs: std::array::from_fn(|_| None),
            fs: std::array::from_fn(|_| None),
        }
    }

    fn delete_all(&mut self, gl: &GL) {
        for slot in &mut self.vs {
            if let Some(sh) = slot.take() {
                gl.delete_shader(Some(&sh));
            }
        }
        for slot in &mut self.fs {
            if let Some(sh) = slot.take() {
                gl.delete_shader(Some(&sh));
            }
        }
    }
}

/// Fixed-size registry of all 11 WebGL2 programs with non-blocking parallel compilation.
pub struct ProgramSet {
    programs: [Option<WebGlProgram>; PROGRAM_COUNT],
    pending: Option<PendingShaders>,
    finalized: bool,
}

impl ProgramSet {
    /// Kicks off compilation of 8 shared vertex shaders + 11 fragment shaders and links all 11
    /// programs WITHOUT blocking on `COMPILE_STATUS`/`LINK_STATUS`.
    pub fn begin_compile_all(gl: &GL, manual_bilinear: bool) -> Result<Self, String> {
        let mut set = Self {
            programs: std::array::from_fn(|_| None),
            pending: Some(PendingShaders::empty()),
            finalized: false,
        };
        if let Err(e) = set.kick_off_all(gl, manual_bilinear) {
            set.dispose(gl);
            return Err(e);
        }
        gl.flush();
        Ok(set)
    }

    fn kick_off_all(&mut self, gl: &GL, manual_bilinear: bool) -> Result<(), String> {
        let pending = self.pending.as_mut().expect("pending shaders present");
        for vid in VertexShaderId::ALL {
            let src = vertex_shader_source_for(vid);
            pending.vs[vid.index()] = Some(start_shader(gl, GL::VERTEX_SHADER, &src, vid.name())?);
        }
        for id in ProgramId::ALL {
            let fs_src = fragment_shader_source_for(id, manual_bilinear);
            let fs = start_shader(gl, GL::FRAGMENT_SHADER, &fs_src, id.name())?;
            let vs = pending.vs[id.vertex_shader_id().index()].as_ref().expect("vs created");
            let prog = gl
                .create_program()
                .ok_or_else(|| format!("create_program failed for {}", id.name()))?;
            gl.attach_shader(&prog, vs);
            gl.attach_shader(&prog, &fs);
            gl.link_program(&prog);
            pending.fs[id.index()] = Some(fs);
            self.programs[id.index()] = Some(prog);
        }
        Ok(())
    }

    /// Verifies `LINK_STATUS` (inspecting `COMPILE_STATUS` only on failure), binds static UBO
    /// blocks & sampler units, and detaches/deletes intermediate shader objects.
    pub fn finalize(&mut self, gl: &GL) -> Result<(), String> {
        if self.finalized {
            return Ok(());
        }
        let mut pending = self
            .pending
            .take()
            .ok_or_else(|| "ProgramSet already disposed".to_string())?;
        for id in ProgramId::ALL {
            let prog = self.programs[id.index()]
                .as_ref()
                .ok_or_else(|| format!("missing program {}", id.name()))?;
            let vs = pending.vs[id.vertex_shader_id().index()].as_ref().expect("vs");
            let fs = pending.fs[id.index()].as_ref().expect("fs");
            let ok = gl.get_program_parameter(prog, GL::LINK_STATUS).as_bool().unwrap_or(false);
            if !ok {
                let err = format_link_failure(gl, prog, vs, fs, id);
                pending.delete_all(gl);
                self.dispose(gl);
                return Err(err);
            }
            bind_static_program_state(gl, prog, id);
            gl.detach_shader(prog, vs);
            gl.detach_shader(prog, fs);
        }
        pending.delete_all(gl);
        gl.use_program(None);
        self.finalized = true;
        Ok(())
    }

    #[inline]
    pub fn get(&self, id: ProgramId) -> Option<&WebGlProgram> {
        if !self.finalized {
            return None;
        }
        self.programs[id.index()].as_ref()
    }

    pub fn dispose(&mut self, gl: &GL) {
        if let Some(mut pending) = self.pending.take() {
            pending.delete_all(gl);
        }
        for slot in &mut self.programs {
            if let Some(prog) = slot.take() {
                gl.delete_program(Some(&prog));
            }
        }
        self.finalized = false;
    }
}
