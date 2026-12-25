//! 4x MSAA MRT scene render targets (`RGBA8` color + `RGBA8` aux + `DEPTH24_STENCIL8`
//! renderbuffers) resolved into immutable `texStorage2D` `RGBA8` textures with
//! `gl.invalidateFramebuffer` after resolve to discard transient MSAA tiles.

use wasm_bindgen::JsValue;
use web_sys::{WebGl2RenderingContext as GL, WebGlFramebuffer, WebGlRenderbuffer, WebGlTexture};

fn make_gl_enum_array(vals: &[u32]) -> js_sys::Array {
    let arr = js_sys::Array::new_with_length(vals.len() as u32);
    for (i, &v) in vals.iter().enumerate() {
        arr.set(i as u32, JsValue::from(v));
    }
    arr
}

fn create_immutable_rgba8_texture(gl: &GL, width: i32, height: i32) -> Result<WebGlTexture, String> {
    let tex = gl.create_texture().ok_or("create_texture failed for MRT target")?;
    gl.bind_texture(GL::TEXTURE_2D, Some(&tex));
    gl.tex_storage_2d(GL::TEXTURE_2D, 1, GL::RGBA8, width, height);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MIN_FILTER, GL::LINEAR as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MAG_FILTER, GL::LINEAR as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_S, GL::CLAMP_TO_EDGE as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_T, GL::CLAMP_TO_EDGE as i32);
    Ok(tex)
}

fn attach_msaa_rb(
    gl: &GL,
    rb: &WebGlRenderbuffer,
    attachment: u32,
    samples: i32,
    format: u32,
    width: i32,
    height: i32,
) {
    gl.bind_renderbuffer(GL::RENDERBUFFER, Some(rb));
    gl.renderbuffer_storage_multisample(GL::RENDERBUFFER, samples, format, width, height);
    gl.framebuffer_renderbuffer(GL::FRAMEBUFFER, attachment, GL::RENDERBUFFER, Some(rb));
}

/// Manages 4x MSAA MRT scene FBO, single-sample resolve FBO, and `invalidateFramebuffer` lists.
pub struct MrtTargets {
    width: i32,
    height: i32,
    msaa_samples: i32,
    msaa_fbo: Option<WebGlFramebuffer>,
    msaa_color_rb: Option<WebGlRenderbuffer>,
    msaa_aux_rb: Option<WebGlRenderbuffer>,
    msaa_ds_rb: Option<WebGlRenderbuffer>,
    resolve_fbo: Option<WebGlFramebuffer>,
    color_tex: Option<WebGlTexture>,
    aux_tex: Option<WebGlTexture>,
    single_ds_rb: Option<WebGlRenderbuffer>,
    draw_bufs_both: js_sys::Array,
    draw_bufs_color_only: js_sys::Array,
    draw_bufs_aux_only: js_sys::Array,
    invalidate_msaa_list: js_sys::Array,
}

impl MrtTargets {
    pub fn new() -> Self {
        Self {
            width: 0,
            height: 0,
            msaa_samples: 0,
            msaa_fbo: None,
            msaa_color_rb: None,
            msaa_aux_rb: None,
            msaa_ds_rb: None,
            resolve_fbo: None,
            color_tex: None,
            aux_tex: None,
            single_ds_rb: None,
            draw_bufs_both: make_gl_enum_array(&[GL::COLOR_ATTACHMENT0, GL::COLOR_ATTACHMENT1]),
            draw_bufs_color_only: make_gl_enum_array(&[GL::COLOR_ATTACHMENT0, GL::NONE]),
            draw_bufs_aux_only: make_gl_enum_array(&[GL::NONE, GL::COLOR_ATTACHMENT1]),
            invalidate_msaa_list: make_gl_enum_array(&[
                GL::COLOR_ATTACHMENT0,
                GL::COLOR_ATTACHMENT1,
                GL::DEPTH_STENCIL_ATTACHMENT,
            ]),
        }
    }

    pub fn ensure(&mut self, gl: &GL, width: u32, height: u32, allow_msaa: bool) -> Result<(), String> {
        let (w, h) = (width.max(1) as i32, height.max(1) as i32);
        if self.resolve_fbo.is_some() && self.width == w && self.height == h {
            return Ok(());
        }
        self.dispose(gl);

        let color_tex = create_immutable_rgba8_texture(gl, w, h)?;
        let aux_tex = create_immutable_rgba8_texture(gl, w, h)?;
        let resolve_fbo = gl.create_framebuffer().ok_or("create_framebuffer failed")?;
        gl.bind_framebuffer(GL::FRAMEBUFFER, Some(&resolve_fbo));
        gl.framebuffer_texture_2d(GL::FRAMEBUFFER, GL::COLOR_ATTACHMENT0, GL::TEXTURE_2D, Some(&color_tex), 0);
        gl.framebuffer_texture_2d(GL::FRAMEBUFFER, GL::COLOR_ATTACHMENT1, GL::TEXTURE_2D, Some(&aux_tex), 0);
        gl.draw_buffers(&self.draw_bufs_both);

        self.color_tex = Some(color_tex);
        self.aux_tex = Some(aux_tex);
        self.resolve_fbo = Some(resolve_fbo);
        if allow_msaa {
            self.try_alloc_msaa(gl, w, h);
        }
        if self.msaa_fbo.is_none() {
            self.attach_single_sample_ds(gl, w, h);
        }
        gl.bind_texture(GL::TEXTURE_2D, None);
        gl.bind_framebuffer(GL::FRAMEBUFFER, None);
        self.width = w;
        self.height = h;
        Ok(())
    }

    fn try_alloc_msaa(&mut self, gl: &GL, w: i32, h: i32) {
        let max_samples = gl
            .get_parameter(GL::MAX_SAMPLES)
            .ok()
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0) as i32;
        if max_samples <= 1 {
            return;
        }
        let samples = max_samples.min(4);
        let (Some(fbo), Some(c_rb), Some(a_rb), Some(ds_rb)) = (
            gl.create_framebuffer(),
            gl.create_renderbuffer(),
            gl.create_renderbuffer(),
            gl.create_renderbuffer(),
        ) else {
            return;
        };
        gl.bind_framebuffer(GL::FRAMEBUFFER, Some(&fbo));
        attach_msaa_rb(gl, &c_rb, GL::COLOR_ATTACHMENT0, samples, GL::RGBA8, w, h);
        attach_msaa_rb(gl, &a_rb, GL::COLOR_ATTACHMENT1, samples, GL::RGBA8, w, h);
        attach_msaa_rb(gl, &ds_rb, GL::DEPTH_STENCIL_ATTACHMENT, samples, GL::DEPTH24_STENCIL8, w, h);
        gl.bind_renderbuffer(GL::RENDERBUFFER, None);
        gl.draw_buffers(&self.draw_bufs_both);

        if gl.check_framebuffer_status(GL::FRAMEBUFFER) == GL::FRAMEBUFFER_COMPLETE {
            self.msaa_fbo = Some(fbo);
            self.msaa_color_rb = Some(c_rb);
            self.msaa_aux_rb = Some(a_rb);
            self.msaa_ds_rb = Some(ds_rb);
            self.msaa_samples = samples;
        } else {
            gl.delete_framebuffer(Some(&fbo));
            gl.delete_renderbuffer(Some(&c_rb));
            gl.delete_renderbuffer(Some(&a_rb));
            gl.delete_renderbuffer(Some(&ds_rb));
        }
    }

    fn attach_single_sample_ds(&mut self, gl: &GL, w: i32, h: i32) {
        if let (Some(fbo), Some(rb)) = (&self.resolve_fbo, gl.create_renderbuffer()) {
            gl.bind_framebuffer(GL::FRAMEBUFFER, Some(fbo));
            gl.bind_renderbuffer(GL::RENDERBUFFER, Some(&rb));
            gl.renderbuffer_storage(GL::RENDERBUFFER, GL::DEPTH24_STENCIL8, w, h);
            gl.framebuffer_renderbuffer(GL::FRAMEBUFFER, GL::DEPTH_STENCIL_ATTACHMENT, GL::RENDERBUFFER, Some(&rb));
            gl.bind_renderbuffer(GL::RENDERBUFFER, None);
            self.single_ds_rb = Some(rb);
        }
    }

    pub fn bind_scene_fbo(&self, gl: &GL) {
        let fbo = self.msaa_fbo.as_ref().or(self.resolve_fbo.as_ref());
        gl.bind_framebuffer(GL::FRAMEBUFFER, fbo);
        gl.draw_buffers(&self.draw_bufs_both);
    }

    #[inline]
    pub fn set_aux_write_enabled(&self, gl: &GL, enabled: bool) {
        let bufs = if enabled { &self.draw_bufs_both } else { &self.draw_bufs_color_only };
        gl.draw_buffers(bufs);
    }

    /// Blit-resolves MSAA color & aux renderbuffers and invalidates transient MSAA attachments.
    pub fn resolve_and_invalidate(&self, gl: &GL) {
        let (Some(msaa), Some(resolve)) = (&self.msaa_fbo, &self.resolve_fbo) else {
            return;
        };
        let (w, h) = (self.width, self.height);
        gl.bind_framebuffer(GL::READ_FRAMEBUFFER, Some(msaa));
        gl.bind_framebuffer(GL::DRAW_FRAMEBUFFER, Some(resolve));

        gl.read_buffer(GL::COLOR_ATTACHMENT0);
        gl.draw_buffers(&self.draw_bufs_color_only);
        gl.blit_framebuffer(0, 0, w, h, 0, 0, w, h, GL::COLOR_BUFFER_BIT, GL::NEAREST);

        gl.read_buffer(GL::COLOR_ATTACHMENT1);
        gl.draw_buffers(&self.draw_bufs_aux_only);
        gl.blit_framebuffer(0, 0, w, h, 0, 0, w, h, GL::COLOR_BUFFER_BIT, GL::NEAREST);

        let _ = gl.invalidate_framebuffer(GL::READ_FRAMEBUFFER, &self.invalidate_msaa_list);
        gl.read_buffer(GL::COLOR_ATTACHMENT0);
        gl.draw_buffers(&self.draw_bufs_both);
        gl.bind_framebuffer(GL::FRAMEBUFFER, None);
    }

    #[inline]
    pub fn color_tex(&self) -> Option<&WebGlTexture> {
        self.color_tex.as_ref()
    }

    #[inline]
    pub fn aux_tex(&self) -> Option<&WebGlTexture> {
        self.aux_tex.as_ref()
    }

    pub fn tracked_gpu_bytes(&self) -> u64 {
        let px = (self.width.max(0) as u64) * (self.height.max(0) as u64);
        if self.msaa_fbo.is_some() {
            px * (12 * self.msaa_samples.max(1) as u64 + 8)
        } else {
            px * 12
        }
    }

    pub fn dispose(&mut self, gl: &GL) {
        if let Some(f) = self.msaa_fbo.take() { gl.delete_framebuffer(Some(&f)); }
        if let Some(r) = self.msaa_color_rb.take() { gl.delete_renderbuffer(Some(&r)); }
        if let Some(r) = self.msaa_aux_rb.take() { gl.delete_renderbuffer(Some(&r)); }
        if let Some(r) = self.msaa_ds_rb.take() { gl.delete_renderbuffer(Some(&r)); }
        if let Some(f) = self.resolve_fbo.take() { gl.delete_framebuffer(Some(&f)); }
        if let Some(t) = self.color_tex.take() { gl.delete_texture(Some(&t)); }
        if let Some(t) = self.aux_tex.take() { gl.delete_texture(Some(&t)); }
        if let Some(r) = self.single_ds_rb.take() { gl.delete_renderbuffer(Some(&r)); }
        self.width = 0;
        self.height = 0;
        self.msaa_samples = 0;
    }
}

impl Default for MrtTargets {
    fn default() -> Self {
        Self::new()
    }
}
