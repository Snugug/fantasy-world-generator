//! Camera projection, tile coordinate math, WebGL2/WebGPU matrices, RTC chunk matrices,
//! and scissor rectangles shared by Candidates A, B, C & D.

use fmg_worldgen::core::geo::{
    clamp_lat as core_clamp_lat, lon_lat_to_mercator_normalized, mercator_normalized_to_lon_lat,
};

pub use super::slots::{resolve_slots, resolve_slots_into, RenderSlot};

pub const TILE_PX: f64 = 512.0;
pub const TILE_EXTENT: f64 = 4096.0;
pub const MAX_MERCATOR_LAT: f64 = fmg_worldgen::core::geo::MAX_MERCATOR_LAT;

#[inline]
pub fn clamp_lat(lat: f64) -> f64 {
    core_clamp_lat(lat)
}

#[inline]
pub fn lon_lat_to_mercator(lon: f64, lat: f64) -> [f64; 2] {
    lon_lat_to_mercator_normalized(lon, lat)
}

#[inline]
pub fn mercator_to_lon_lat(nx: f64, ny: f64) -> [f64; 2] {
    mercator_normalized_to_lon_lat(nx, ny)
}

/// Slippy-map tile coordinate `(z, x, y)`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct TileKey {
    pub z: u32,
    pub x: u32,
    pub y: u32,
}

impl TileKey {
    #[inline]
    pub const fn new(z: u32, x: u32, y: u32) -> Self {
        Self { z, x, y }
    }

    #[inline]
    pub const fn parent(self) -> Option<Self> {
        if self.z == 0 {
            None
        } else {
            Some(Self { z: self.z - 1, x: self.x >> 1, y: self.y >> 1 })
        }
    }

    #[inline]
    pub const fn children(self) -> [Self; 4] {
        let (cz, cx, cy) = (self.z + 1, self.x << 1, self.y << 1);
        [
            Self { z: cz, x: cx, y: cy },
            Self { z: cz, x: cx + 1, y: cy },
            Self { z: cz, x: cx, y: cy + 1 },
            Self { z: cz, x: cx + 1, y: cy + 1 },
        ]
    }
}

/// Camera viewport and planetary scale state matching `packages/renderer/src/camera.ts`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CameraState {
    pub center_lon: f64,
    pub center_lat: f64,
    pub zoom: f64,
    pub width_px: f64,
    pub height_px: f64,
    pub dpr: f64,
    pub planet_radius_m: f64,
}

/// Precomputed per-frame projection constants shared across all tile matrices and scissors.
#[derive(Clone, Copy, Debug)]
pub(super) struct CameraProjection {
    cx: f64,
    cy: f64,
    wp: f64,
    width: f64,
    height: f64,
    fb_w: i32,
    fb_h: i32,
}

impl CameraProjection {
    #[inline]
    pub(super) fn from_camera(cam: &CameraState) -> Self {
        let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
        let width = cam.width_px.max(1.0);
        let height = cam.height_px.max(1.0);
        let dpr = cam.dpr.max(1.0);
        Self {
            cx,
            cy,
            wp: cam.world_pixels(),
            width,
            height,
            fb_w: (width * dpr).round().max(1.0) as i32,
            fb_h: (height * dpr).round().max(1.0) as i32,
        }
    }

    #[inline]
    pub(super) fn rtc_ndc_matrix(&self, origin_nx: f64, origin_ny: f64, chunk_scale: f64) -> [f32; 16] {
        let inv_w = 2.0 / self.width;
        let inv_h = 2.0 / self.height;
        let sx = (chunk_scale * self.wp * inv_w) as f32;
        let sy = (-(chunk_scale * self.wp * inv_h)) as f32;
        let tx = ((origin_nx - self.cx) * self.wp * inv_w) as f32;
        let ty = (-((origin_ny - self.cy) * self.wp * inv_h)) as f32;
        [
            sx, 0.0, 0.0, 0.0,
            0.0, sy, 0.0, 0.0,
            0.0, 0.0, 1.0, 0.0,
            tx, ty, 0.0, 1.0,
        ]
    }

    #[inline]
    pub(super) fn tile_ndc_matrix(&self, coord: TileKey) -> [f32; 16] {
        let inv_tile_scale = 1.0 / (1u64 << coord.z.min(30)) as f64;
        self.rtc_ndc_matrix(
            coord.x as f64 * inv_tile_scale,
            coord.y as f64 * inv_tile_scale,
            inv_tile_scale / TILE_EXTENT,
        )
    }

    #[inline]
    fn tile_fb_edges(&self, coord: TileKey) -> (i32, i32, i32, i32) {
        let inv_tile_scale = 1.0 / (1u64 << coord.z.min(30)) as f64;
        let scale_x = self.fb_w as f64 / self.width;
        let scale_y = self.fb_h as f64 / self.height;
        let half_w = self.width * 0.5;
        let half_h = self.height * 0.5;
        let edge_x = |gx: u32| -> i32 {
            let sx = (gx as f64 * inv_tile_scale - self.cx) * self.wp + half_w;
            (sx * scale_x).round() as i32
        };
        let edge_y = |gy: u32| -> i32 {
            let sy = (gy as f64 * inv_tile_scale - self.cy) * self.wp + half_h;
            (sy * scale_y).round() as i32
        };
        let x0 = edge_x(coord.x).clamp(0, self.fb_w);
        let x1 = edge_x(coord.x + 1).clamp(0, self.fb_w);
        let y_top = edge_y(coord.y).clamp(0, self.fb_h);
        let y_bot = edge_y(coord.y + 1).clamp(0, self.fb_h);
        (x0, x1, y_top, y_bot)
    }

    #[inline]
    pub(super) fn tile_scissors(&self, coord: TileKey) -> ([i32; 4], [u32; 4]) {
        let (x0, x1, y_top, y_bot) = self.tile_fb_edges(coord);
        let w = (x1 - x0).max(0);
        let h_wgpu = (y_bot - y_top).max(0);
        let gl_y0 = (self.fb_h - y_bot).clamp(0, self.fb_h);
        let gl_y1 = (self.fb_h - y_top).clamp(0, self.fb_h);
        let sc_gl = [x0, gl_y0, w, (gl_y1 - gl_y0).max(0)];
        let sc_wgpu = [x0 as u32, y_top as u32, w as u32, h_wgpu as u32];
        (sc_gl, sc_wgpu)
    }

    #[inline]
    pub(super) fn visible_tile_range(&self, zoom: f64, max_zoom: u32) -> (u32, u32, u32, u32, u32) {
        let z = (zoom.floor().max(0.0) as u32).min(max_zoom);
        let scale = (1u64 << z.min(30)) as f64;
        let half_w = (self.width * 0.5) / self.wp;
        let half_h = (self.height * 0.5) / self.wp;
        let max_idx = (scale as i64 - 1).max(0);
        let min_x = (((self.cx - half_w) * scale).floor() as i64).clamp(0, max_idx) as u32;
        let max_x = (((self.cx + half_w) * scale).floor() as i64).clamp(0, max_idx) as u32;
        let min_y = (((self.cy - half_h) * scale).floor() as i64).clamp(0, max_idx) as u32;
        let max_y = (((self.cy + half_h) * scale).floor() as i64).clamp(0, max_idx) as u32;
        (z, min_x, max_x, min_y, max_y)
    }
}

impl CameraState {
    #[inline]
    pub fn world_pixels(&self) -> f64 {
        TILE_PX * 2.0_f64.powf(self.zoom)
    }

    #[inline]
    pub fn fb_width(&self) -> u32 {
        (self.width_px.max(1.0) * self.dpr.max(1.0)).round().max(1.0) as u32
    }

    #[inline]
    pub fn fb_height(&self) -> u32 {
        (self.height_px.max(1.0) * self.dpr.max(1.0)).round().max(1.0) as u32
    }

    /// Returns all slippy tiles at `min(max_zoom, floor(zoom))` overlapping the viewport.
    pub fn visible_tiles(&self, max_zoom: u32) -> Vec<TileKey> {
        let proj = CameraProjection::from_camera(self);
        let (z, min_x, max_x, min_y, max_y) = proj.visible_tile_range(self.zoom, max_zoom);
        let mut out = Vec::with_capacity(((max_x - min_x + 1) * (max_y - min_y + 1)) as usize);
        for y in min_y..=max_y {
            for x in min_x..=max_x {
                out.push(TileKey { z, x, y });
            }
        }
        out
    }

    /// Column-major 4×4 matrix mapping tile `[0..4096]` → WebGL2 NDC (exact match to `camera.ts`).
    pub fn tile_matrix_webgl2(&self, coord: TileKey) -> [f32; 16] {
        CameraProjection::from_camera(self).tile_ndc_matrix(coord)
    }

    /// Column-major 4×4 matrix mapping tile `[0..4096]` → native WebGPU clip space.
    pub fn tile_matrix_webgpu(&self, coord: TileKey) -> [f32; 16] {
        CameraProjection::from_camera(self).tile_ndc_matrix(coord)
    }

    /// Bottom-up WebGL2 scissor `[x, y, width, height]` matching `camera.ts:computeTileScissorRect`.
    pub fn scissor_gl(&self, coord: TileKey) -> [i32; 4] {
        CameraProjection::from_camera(self).tile_scissors(coord).0
    }

    /// Top-down WebGPU scissor `[x, y, width, height]` (`y = 0` at framebuffer top).
    pub fn scissor_wgpu(&self, coord: TileKey) -> [u32; 4] {
        CameraProjection::from_camera(self).tile_scissors(coord).1
    }

    /// Screen CSS pixels per physical meter at the viewport center latitude.
    pub fn px_per_meter(&self) -> f32 {
        let cos_lat = (clamp_lat(self.center_lat) * std::f64::consts::PI / 180.0).cos().max(0.15);
        let radius = self.planet_radius_m.max(1.0);
        (self.world_pixels() / (2.0 * std::f64::consts::PI * radius * cos_lat)) as f32
    }
}

/// Column-major 4×4 RTC matrix mapping chunk-local `(lx, ly)` where
/// `world_nx = origin_nx + lx * chunk_scale` → native WebGPU NDC (computed in `f64`).
pub fn chunk_rtc_matrix_webgpu(
    cam: &CameraState,
    origin_nx: f64,
    origin_ny: f64,
    chunk_scale: f64,
) -> [f32; 16] {
    CameraProjection::from_camera(cam).rtc_ndc_matrix(origin_nx, origin_ny, chunk_scale)
}

/// Column-major 4×4 RTC matrix mapping chunk-local `(lx, ly)` where
/// `world_nx = origin_nx + lx * chunk_scale` → WebGL2 NDC (top-down Y flipped to `+1` top).
pub fn chunk_rtc_matrix_webgl2(
    cam: &CameraState,
    origin_nx: f64,
    origin_ny: f64,
    chunk_scale: f64,
) -> [f32; 16] {
    CameraProjection::from_camera(cam).rtc_ndc_matrix(origin_nx, origin_ny, chunk_scale)
}

/// Visible normalized Mercator viewport bounds `[min_nx, min_ny, max_nx, max_ny]` clamped to `[0, 1]`.
pub fn visible_world_bounds_nx_ny(cam: &CameraState) -> [f64; 4] {
    let proj = CameraProjection::from_camera(cam);
    let half_w = (proj.width * 0.5) / proj.wp;
    let half_h = (proj.height * 0.5) / proj.wp;
    [
        (proj.cx - half_w).clamp(0.0, 1.0),
        (proj.cy - half_h).clamp(0.0, 1.0),
        (proj.cx + half_w).clamp(0.0, 1.0),
        (proj.cy + half_h).clamp(0.0, 1.0),
    ]
}
