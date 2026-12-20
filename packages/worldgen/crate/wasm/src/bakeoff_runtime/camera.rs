//! Camera projection, tile coordinate math, WebGL2/WebGPU matrices, scissor rectangles, and
//! non-overlapping visible tile / ancestor coverage resolution shared by Candidates B & C.

use fmg_worldgen::core::geo::{
    clamp_lat as core_clamp_lat, lon_lat_to_mercator_normalized, mercator_normalized_to_lon_lat,
};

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

/// One non-overlapping scissored render slot pairing a viewport tile region (`view`) with the
/// cached tile payload (`data`) supplying its geometry and terrain.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RenderSlot {
    pub view: TileKey,
    pub data: TileKey,
    pub scissor_gl: [i32; 4],
    pub scissor_wgpu: [u32; 4],
    pub matrix_gl: [f32; 16],
    pub matrix_wgpu: [f32; 16],
}

impl RenderSlot {
    #[inline]
    pub const fn is_exact(&self) -> bool {
        self.view.z == self.data.z && self.view.x == self.data.x && self.view.y == self.data.y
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
        let z = (self.zoom.floor().max(0.0) as u32).min(max_zoom);
        let scale = (1u64 << z.min(30)) as f64;
        let wp = self.world_pixels();
        let [cx, cy] = lon_lat_to_mercator(self.center_lon, self.center_lat);
        let half_w = (self.width_px.max(1.0) * 0.5) / wp;
        let half_h = (self.height_px.max(1.0) * 0.5) / wp;
        let max_idx = (scale as i64 - 1).max(0);

        let min_x = (((cx - half_w) * scale).floor() as i64).clamp(0, max_idx) as u32;
        let max_x = (((cx + half_w) * scale).floor() as i64).clamp(0, max_idx) as u32;
        let min_y = (((cy - half_h) * scale).floor() as i64).clamp(0, max_idx) as u32;
        let max_y = (((cy + half_h) * scale).floor() as i64).clamp(0, max_idx) as u32;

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
        self.compute_ndc_tile_matrix(coord)
    }

    /// Column-major 4×4 matrix mapping tile `[0..4096]` → native WebGPU clip space
    /// (`x ∈ [-1, 1]`, `y ∈ [-1, 1]` with `+1` top / `-1` bottom, `z = 0.0 ∈ [0, 1]`).
    pub fn tile_matrix_webgpu(&self, coord: TileKey) -> [f32; 16] {
        self.compute_ndc_tile_matrix(coord)
    }

    fn compute_ndc_tile_matrix(&self, coord: TileKey) -> [f32; 16] {
        let wp = self.world_pixels();
        let tile_scale = (1u64 << coord.z.min(30)) as f64;
        let tile_screen_px = wp / tile_scale;
        let width = self.width_px.max(1.0);
        let height = self.height_px.max(1.0);
        let [cx, cy] = lon_lat_to_mercator(self.center_lon, self.center_lat);
        let origin_x = (coord.x as f64 / tile_scale - cx) * wp + width * 0.5;
        let origin_y = (coord.y as f64 / tile_scale - cy) * wp + height * 0.5;

        let sx = ((tile_screen_px / TILE_EXTENT) * (2.0 / width)) as f32;
        let sy = (-(tile_screen_px / TILE_EXTENT) * (2.0 / height)) as f32;
        let tx = ((origin_x / width) * 2.0 - 1.0) as f32;
        let ty = (1.0 - (origin_y / height) * 2.0) as f32;
        [
            sx, 0.0, 0.0, 0.0,
            0.0, sy, 0.0, 0.0,
            0.0, 0.0, 1.0, 0.0,
            tx, ty, 0.0, 1.0,
        ]
    }

    /// Bottom-up WebGL2 scissor `[x, y, width, height]` matching `camera.ts:computeTileScissorRect`.
    pub fn scissor_gl(&self, coord: TileKey) -> [i32; 4] {
        let (x0, x1, y_top, y_bot, fb_h) = self.tile_fb_edges(coord);
        let gl_y0 = (fb_h - y_bot).clamp(0, fb_h);
        let gl_y1 = (fb_h - y_top).clamp(0, fb_h);
        [x0, gl_y0, (x1 - x0).max(0), (gl_y1 - gl_y0).max(0)]
    }

    /// Top-down WebGPU scissor `[x, y, width, height]` (`y = 0` at framebuffer top).
    pub fn scissor_wgpu(&self, coord: TileKey) -> [u32; 4] {
        let (x0, x1, y_top, y_bot, _fb_h) = self.tile_fb_edges(coord);
        [x0 as u32, y_top as u32, (x1 - x0).max(0) as u32, (y_bot - y_top).max(0) as u32]
    }

    fn tile_fb_edges(&self, coord: TileKey) -> (i32, i32, i32, i32, i32) {
        let fb_w = self.fb_width() as i32;
        let fb_h = self.fb_height() as i32;
        let wp = self.world_pixels();
        let tile_scale = (1u64 << coord.z.min(30)) as f64;
        let width = self.width_px.max(1.0);
        let height = self.height_px.max(1.0);
        let [cx, cy] = lon_lat_to_mercator(self.center_lon, self.center_lat);

        let edge_x = |gx: u32| -> i32 {
            let sx = (gx as f64 / tile_scale - cx) * wp + width * 0.5;
            ((sx / width) * fb_w as f64).round() as i32
        };
        let edge_y = |gy: u32| -> i32 {
            let sy = (gy as f64 / tile_scale - cy) * wp + height * 0.5;
            ((sy / height) * fb_h as f64).round() as i32
        };
        let x0 = edge_x(coord.x).clamp(0, fb_w);
        let x1 = edge_x(coord.x + 1).clamp(0, fb_w);
        let y_top = edge_y(coord.y).clamp(0, fb_h);
        let y_bot = edge_y(coord.y + 1).clamp(0, fb_h);
        (x0, x1, y_top, y_bot, fb_h)
    }

    /// Screen CSS pixels per physical meter at the viewport center latitude.
    pub fn px_per_meter(&self) -> f32 {
        let cos_lat = (clamp_lat(self.center_lat) * std::f64::consts::PI / 180.0).cos().max(0.15);
        let radius = self.planet_radius_m.max(1.0);
        (self.world_pixels() / (2.0 * std::f64::consts::PI * radius * cos_lat)) as f32
    }
}

fn push_slot(cam: &CameraState, view: TileKey, data: TileKey, out: &mut Vec<RenderSlot>) {
    let scissor_gl = cam.scissor_gl(view);
    let scissor_wgpu = cam.scissor_wgpu(view);
    if scissor_gl[2] <= 0 || scissor_gl[3] <= 0 || scissor_wgpu[2] == 0 || scissor_wgpu[3] == 0 {
        return;
    }
    out.push(RenderSlot {
        view,
        data,
        scissor_gl,
        scissor_wgpu,
        matrix_gl: cam.tile_matrix_webgl2(data),
        matrix_wgpu: cam.tile_matrix_webgpu(data),
    });
}

fn find_cached_ancestor(
    key: TileKey,
    cached: &dyn Fn(TileKey) -> bool,
    max_ancestor: u32,
) -> Option<TileKey> {
    let mut cur = key;
    for _ in 0..max_ancestor {
        let parent = cur.parent()?;
        if cached(parent) {
            return Some(parent);
        }
        cur = parent;
    }
    None
}

/// Resolves non-overlapping render slots for every visible tile and returns `(slots, missing)`.
///
/// Missing visible tiles fall back to any cached direct children (avoiding black pops on zoom-out)
/// and/or the nearest cached ancestor up to `max_ancestor` zoom levels up.
pub fn resolve_slots(
    cam: &CameraState,
    cached: &dyn Fn(TileKey) -> bool,
    max_ancestor: u32,
) -> (Vec<RenderSlot>, Vec<TileKey>) {
    let visible = cam.visible_tiles(20);
    let mut slots = Vec::with_capacity(visible.len());
    let mut missing = Vec::new();

    for view in visible {
        if cached(view) {
            push_slot(cam, view, view, &mut slots);
            continue;
        }
        missing.push(view);
        let ancestor = find_cached_ancestor(view, cached, max_ancestor);
        let children = view.children();
        let has_child = view.z < 20 && children.iter().any(|&c| cached(c));
        if has_child {
            for child in children {
                if cached(child) {
                    push_slot(cam, child, child, &mut slots);
                } else if let Some(anc) = ancestor {
                    push_slot(cam, child, anc, &mut slots);
                }
            }
        } else if let Some(anc) = ancestor {
            push_slot(cam, view, anc, &mut slots);
        }
    }
    (slots, missing)
}
