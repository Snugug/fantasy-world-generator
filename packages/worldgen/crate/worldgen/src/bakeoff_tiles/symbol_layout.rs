//! Low-level SDF glyph quad accumulator, 2D AABB collision set, and centered-text emitter
//! shared across `CountryLabels`, `CityLabels`, and `CityMicroLabels`.

use super::types::{GlyphMetricsTable, RawMesh};
use crate::tile_clip::TILE_EXTENT;

pub const PX_TO_TILE: f64 = 8.0;
const REALM_TITLE_SHIFTS: [f64; 4] = [-2.0, 2.0, -3.0, 3.0];
const COLLISION_GRID_DIM: usize = 16;
const COLLISION_MIN: f64 = -1024.0;
const COLLISION_INV_SPAN: f64 = COLLISION_GRID_DIM as f64 / (TILE_EXTENT + 2048.0);

/// Fast 16×16 tile-space grid AABB collision index (eliminating O(N²) linear scans).
pub struct BoxCollisionIndex {
    boxes: Vec<[f64; 4]>,
    cells: [Vec<u32>; COLLISION_GRID_DIM * COLLISION_GRID_DIM],
}

impl Default for BoxCollisionIndex {
    fn default() -> Self {
        Self { boxes: Vec::new(), cells: std::array::from_fn(|_| Vec::new()) }
    }
}

#[inline]
fn collision_cell_range(b: [f64; 4]) -> (usize, usize, usize, usize) {
    let clamp = |v: f64| (((v - COLLISION_MIN) * COLLISION_INV_SPAN).floor() as isize).clamp(0, (COLLISION_GRID_DIM - 1) as isize) as usize;
    (clamp(b[0]), clamp(b[2]), clamp(b[1]), clamp(b[3]))
}

impl BoxCollisionIndex {
    pub fn collides(&self, b: [f64; 4]) -> bool {
        let (x0, x1, y0, y1) = collision_cell_range(b);
        for gy in y0..=y1 {
            let row = gy * COLLISION_GRID_DIM;
            for gx in x0..=x1 {
                for &idx in &self.cells[row + gx] {
                    let o = self.boxes[idx as usize];
                    if b[0] <= o[2] && b[2] >= o[0] && b[1] <= o[3] && b[3] >= o[1] {
                        return true;
                    }
                }
            }
        }
        false
    }

    pub fn insert(&mut self, b: [f64; 4]) {
        let id = self.boxes.len() as u32;
        self.boxes.push(b);
        let (x0, x1, y0, y1) = collision_cell_range(b);
        for gy in y0..=y1 {
            let row = gy * COLLISION_GRID_DIM;
            for gx in x0..=x1 {
                self.cells[row + gx].push(id);
            }
        }
    }
}

/// Accumulates 10-float SDF symbol quads into a `RawMesh`.
#[derive(Default)]
pub struct SymbolAcc {
    verts: Vec<f32>,
    indices: Vec<u32>,
    v_count: u32,
}

impl SymbolAcc {
    #[allow(clippy::too_many_arguments)]
    pub fn push_quad(
        &mut self,
        ax: f32,
        ay: f32,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        uv: [f32; 4],
        params: [f32; 4],
    ) {
        let [u0, v0, u1, v1] = uv;
        let [fs, halo, prio, cat] = params;
        let b = self.v_count;
        self.verts.extend_from_slice(&[
            ax, ay, x0, y0, u0, v0, fs, halo, prio, cat, // TL
            ax, ay, x1, y0, u1, v0, fs, halo, prio, cat, // TR
            ax, ay, x1, y1, u1, v1, fs, halo, prio, cat, // BR
            ax, ay, x0, y1, u0, v1, fs, halo, prio, cat, // BL
        ]);
        self.indices.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
        self.v_count += 4;
    }

    pub fn into_raw(self) -> RawMesh {
        RawMesh { vertices: self.verts, indices: self.indices }
    }
}

#[inline]
pub fn settlement_zoom_scale(z: u32) -> f64 {
    let t = ((z as f64 - 4.0) / 8.0).clamp(0.0, 1.0);
    1.0 + 0.48 * t * t * (3.0 - 2.0 * t)
}

#[inline]
pub fn compute_icon_box(pt: [f64; 2], half_icon: f64, zoom_grow: f64) -> [f64; 4] {
    let pad = (half_icon * 0.88 + 0.5) * zoom_grow * PX_TO_TILE;
    [pt[0] - pad, pt[1] - pad, pt[0] + pad, pt[1] + pad]
}

pub fn measure_text(text: &str, atlas: &GlyphMetricsTable, font_size: f64, tracking: f64) -> f64 {
    let base = f64::from(atlas.base_font_size);
    let scale = font_size / base;
    let fallback = base * 0.5;
    let mut total = 0.0;
    let mut count = 0usize;
    for ch in text.chars() {
        let adv = atlas.get(ch).map(|g| f64::from(g.xadvance)).unwrap_or(fallback);
        total += adv * scale;
        count += 1;
    }
    if count > 1 {
        total += tracking * (count - 1) as f64;
    }
    total
}

#[allow(clippy::too_many_arguments)]
pub fn emit_glyph_run(
    acc: &mut SymbolAcc,
    atlas: &GlyphMetricsTable,
    pt: [f64; 2],
    text: &str,
    start_x: f64,
    baseline_y: f64,
    font_size: f64,
    tracking: f64,
    params: [f32; 4],
) {
    let base = f64::from(atlas.base_font_size);
    let pad = f64::from(atlas.atlas_pad);
    let scale = font_size / base;
    let mut cursor_x = start_x;
    for ch in text.chars() {
        let Some(g) = atlas.get(ch) else {
            cursor_x += (base / 3.0) * scale + tracking;
            continue;
        };
        let x0 = cursor_x + (f64::from(g.xoff) - pad) * scale;
        let y0 = baseline_y - (f64::from(g.yoff) + pad) * scale;
        let x1 = x0 + f64::from(g.width) * scale;
        let y1 = y0 + f64::from(g.height) * scale;
        acc.push_quad(
            pt[0] as f32,
            pt[1] as f32,
            x0 as f32,
            y0 as f32,
            x1 as f32,
            y1 as f32,
            [g.u0, g.v0, g.u1, g.v1],
            params,
        );
        cursor_x += f64::from(g.xadvance) * scale + tracking;
    }
}

pub struct CenteredSpec<'a> {
    pub pt: [f64; 2],
    pub text: &'a str,
    pub font_size: f64,
    pub halo_width: f32,
    pub tracking: f64,
    pub priority: f32,
    pub category: f32,
    pub collision_scale: f64,
}

pub fn try_emit_centered(
    acc: &mut SymbolAcc,
    atlas: &GlyphMetricsTable,
    tree: &mut BoxCollisionIndex,
    avoid: Option<&BoxCollisionIndex>,
    spec: &CenteredSpec<'_>,
) {
    if spec.text.is_empty() {
        return;
    }
    let total_adv = measure_text(spec.text, atlas, spec.font_size, spec.tracking);
    let unit = spec.collision_scale * PX_TO_TILE;
    let half_w = (total_adv * 0.5 + 8.0) * unit;
    let half_h_px = spec.font_size * 0.65 + 5.0;
    let box_at = |dy_px: f64| -> [f64; 4] {
        [
            spec.pt[0] - half_w,
            spec.pt[1] + (dy_px - half_h_px) * unit,
            spec.pt[0] + half_w,
            spec.pt[1] + (dy_px + half_h_px) * unit,
        ]
    };
    let mut dy_px = 0.0;
    if spec.category >= 4.5 && spec.category < 5.5 {
        if let Some(av) = avoid {
            if av.collides(box_at(0.0)) {
                if let Some(&k) = REALM_TITLE_SHIFTS.iter().find(|&&k| !av.collides(box_at(k * half_h_px))) {
                    dy_px = k * half_h_px;
                }
            }
        }
    }
    let bx = box_at(dy_px);
    if tree.collides(bx) {
        return;
    }
    tree.insert(bx);
    if !(spec.pt[0] >= 0.0 && spec.pt[0] < TILE_EXTENT && spec.pt[1] >= 0.0 && spec.pt[1] < TILE_EXTENT) {
        return;
    }
    let baseline_y = spec.font_size * 0.34 + dy_px;
    let params = [spec.font_size as f32, spec.halo_width, spec.priority, spec.category];
    emit_glyph_run(acc, atlas, spec.pt, spec.text, -total_adv * 0.5, baseline_y, spec.font_size, spec.tracking, params);
}
