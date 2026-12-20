//! 4x MSAA MRT scene render targets (`RGBA8` color + `RGBA8` aux + `DEPTH24_STENCIL8` renderbuffers,
//! resolved via `blit_framebuffer` to single-sample textures) and top-down RGBA row flip helper.

use wasm_bindgen::JsValue;
use web_sys::{WebGl2RenderingContext as GL, WebGlFramebuffer, WebGlRenderbuffer, WebGlTexture};

fn make_draw_buffers_array(a: u32, b: u32) -> js_sys::Array {
    let arr = js_sys::Array::new_with_length(2);
    arr.set(0, JsValue::from(a));
    arr.set(1, JsValue::from(b));
    arr
}

fn create_rgba8_texture(gl: &GL, width: i32, height: i32) -> Result<WebGlTexture, String> {
    let tex = gl.create_texture().ok_or("create_texture failed for MRT target")?;
    gl.bind_texture(GL::TEXTURE_2D, Some(&tex));
    gl.tex_image_2d_with_i32_and_i32_and_i32_and_format_and_type_and_opt_u8_array(
        GL::TEXTURE_2D,
        0,
        GL::RGBA8 as i32,
        width,
        height,
        0,
        GL::RGBA,
        GL::UNSIGNED_BYTE,
        None,
    )
    .map_err(|e| format!("tex_image_2d MRT target failed: {e:?}"))?;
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

/// Manages 4x MSAA MRT scene FBO, single-sample resolve FBO, and pre-allocated `drawBuffers` lists.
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
            draw_bufs_both: make_draw_buffers_array(GL::COLOR_ATTACHMENT0, GL::COLOR_ATTACHMENT1),
            draw_bufs_color_only: make_draw_buffers_array(GL::COLOR_ATTACHMENT0, GL::NONE),
            draw_bufs_aux_only: make_draw_buffers_array(GL::NONE, GL::COLOR_ATTACHMENT1),
        }
    }

    pub fn ensure(&mut self, gl: &GL, width: u32, height: u32) -> Result<(), String> {
        let (w, h) = (width.max(1) as i32, height.max(1) as i32);
        if self.resolve_fbo.is_some() && self.width == w && self.height == h {
            return Ok(());
        }
        self.dispose(gl);

        let color_tex = create_rgba8_texture(gl, w, h)?;
        let aux_tex = create_rgba8_texture(gl, w, h)?;
        let resolve_fbo = gl.create_framebuffer().ok_or("create_framebuffer failed")?;
        gl.bind_framebuffer(GL::FRAMEBUFFER, Some(&resolve_fbo));
        gl.framebuffer_texture_2d(GL::FRAMEBUFFER, GL::COLOR_ATTACHMENT0, GL::TEXTURE_2D, Some(&color_tex), 0);
        gl.framebuffer_texture_2d(GL::FRAMEBUFFER, GL::COLOR_ATTACHMENT1, GL::TEXTURE_2D, Some(&aux_tex), 0);
        gl.draw_buffers(&self.draw_bufs_both);

        self.color_tex = Some(color_tex);
        self.aux_tex = Some(aux_tex);
        self.resolve_fbo = Some(resolve_fbo);
        self.try_alloc_msaa(gl, w, h);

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

    /// Toggles writing to semantic `outAux` (used by 2-pass symbol land draw to preserve `aux.g`).
    #[inline]
    pub fn set_aux_write_enabled(&self, gl: &GL, enabled: bool) {
        let bufs = if enabled { &self.draw_bufs_both } else { &self.draw_bufs_color_only };
        gl.draw_buffers(bufs);
    }

    /// Blit-resolves MSAA color & aux renderbuffers into single-sample textures for post-process.
    pub fn resolve_msaa(&self, gl: &GL) {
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
            // MSAA: (color 4 B + aux 4 B + depth24/stencil8 4 B) * samples + resolved (color 4 B + aux 4 B).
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

/// Flips WebGL bottom-up `readPixels` RGBA8 rows into top-down image order in-place.
pub fn flip_rgba_rows_top_down(rgba: &mut [u8], width: usize, height: usize) {
    let row_bytes = width.saturating_mul(4);
    if row_bytes == 0 || height <= 1 || rgba.len() < row_bytes * height {
        return;
    }
    for top in 0..(height / 2) {
        let bot = height - 1 - top;
        let (head, tail) = rgba.split_at_mut(bot * row_bytes);
        let top_row = &mut head[top * row_bytes..(top + 1) * row_bytes];
        let bot_row = &mut tail[..row_bytes];
        top_row.swap_with_slice(bot_row);
    }
}
