//! `FrameUniforms` builder, plus re-exports of the 49-layer × 4-theme Studio draw plan, its
//! default visibility masks and theme globals.

use super::camera::CameraState;
use super::uniforms::{FrameUniforms, ThemeId};

pub use super::studio_plan::studio_draw_plan_ref;
pub use super::studio_visibility::{default_visibility_mask, post_process_for_theme, theme_globals};

/// Builds a 128-byte `FrameUniforms` ready for `@group(0)` / WebGL2 Frame UBO upload.
pub fn build_frame_uniforms(theme: ThemeId, cam: &CameraState, time_sec: f32) -> FrameUniforms {
    let g = theme_globals(theme);
    FrameUniforms {
        viewport_size: [cam.width_px as f32, cam.height_px as f32],
        zoom: cam.zoom as f32,
        pixel_ratio: cam.dpr.max(1.0) as f32,
        sun_dir: g.sun_dir,
        px_per_meter: cam.px_per_meter(),
        time: time_sec,
        theme_mode: theme.as_u32(),
        _pad0: 0,
        grain_strength: g.grain_strength,
        vignette_strength: g.vignette_strength,
        ocean_bg_color: g.ocean_bg_color,
        ocean_color: g.ocean_color,
        lake_color: g.lake_color,
        salt_lake_color: g.salt_lake_color,
        shallow_tint: g.shallow_tint,
    }
}
