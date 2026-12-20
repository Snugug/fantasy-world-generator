//! Non-overlapping visible tile / ancestor coverage resolution (`RenderSlot`, `resolve_slots_into`).

use super::camera::{CameraProjection, CameraState, TileKey};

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

#[inline]
fn push_slot(proj: &CameraProjection, view: TileKey, data: TileKey, out: &mut Vec<RenderSlot>) {
    let (scissor_gl, scissor_wgpu) = proj.tile_scissors(view);
    if scissor_gl[2] <= 0 || scissor_gl[3] <= 0 || scissor_wgpu[2] == 0 || scissor_wgpu[3] == 0 {
        return;
    }
    let mat = proj.tile_ndc_matrix(data);
    out.push(RenderSlot {
        view,
        data,
        scissor_gl,
        scissor_wgpu,
        matrix_gl: mat,
        matrix_wgpu: mat,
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

/// Zero-allocation slot & missing-tile resolver populating caller-owned reusable `Vec`s.
/// Precomputes camera `(cx, cy, world_px)` ONCE for the entire frame.
pub fn resolve_slots_into(
    cam: &CameraState,
    cached: &dyn Fn(TileKey) -> bool,
    max_ancestor: u32,
    out_slots: &mut Vec<RenderSlot>,
    out_missing: &mut Vec<TileKey>,
) {
    out_slots.clear();
    out_missing.clear();
    let proj = CameraProjection::from_camera(cam);
    let (z, min_x, max_x, min_y, max_y) = proj.visible_tile_range(cam.zoom, 20);
    for y in min_y..=max_y {
        for x in min_x..=max_x {
            let view = TileKey { z, x, y };
            if cached(view) {
                push_slot(&proj, view, view, out_slots);
                continue;
            }
            out_missing.push(view);
            let ancestor = find_cached_ancestor(view, cached, max_ancestor);
            let children = view.children();
            let has_child = view.z < 20 && children.iter().any(|&c| cached(c));
            if has_child {
                for child in children {
                    if cached(child) {
                        push_slot(&proj, child, child, out_slots);
                    } else if let Some(anc) = ancestor {
                        push_slot(&proj, child, anc, out_slots);
                    }
                }
            } else if let Some(anc) = ancestor {
                push_slot(&proj, view, anc, out_slots);
            }
        }
    }
}

/// Resolves non-overlapping render slots for every visible tile and returns `(slots, missing)`.
pub fn resolve_slots(
    cam: &CameraState,
    cached: &dyn Fn(TileKey) -> bool,
    max_ancestor: u32,
) -> (Vec<RenderSlot>, Vec<TileKey>) {
    let mut slots = Vec::with_capacity(16);
    let mut missing = Vec::new();
    resolve_slots_into(cam, cached, max_ancestor, &mut slots, &mut missing);
    (slots, missing)
}
