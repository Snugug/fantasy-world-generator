//! The river water and gravel-bar layers of a tile: the triangles each river polygon was filled
//! with (`river_triangulate.rs`), cut to the tile and packed as the renderer's polygon buffers.

use super::river_triangulate::PreTriPoly;
use crate::bakeoff_tiles::RawMesh;
use crate::tile_clip::{ClipBox, Placement, TileFrame};

/// What the river polygon layers keep of each tile: the tile and 128 units around it.
const RIVER_POLY_CLIP: ClipBox = ClipBox::with_buffer(128.0);

/// Interleaved vertices `[x, y, fid, 1, blend, mouth]` and triangle indices.
#[derive(Default)]
struct TriAcc {
    verts: Vec<f32>,
    indices: Vec<u32>,
    v_count: u32,
}

impl TriAcc {
    /// Adds the convex polygon `pts` (`[x, y, blend]` corners) as a fan.
    fn push_fan(&mut self, pts: &[[f64; 3]], fid: f32, mouth: f32) {
        let base = self.v_count;
        for pt in pts {
            self.verts.extend_from_slice(&[pt[0] as f32, pt[1] as f32, fid, 1.0, pt[2] as f32, mouth]);
        }
        self.v_count += pts.len() as u32;
        for i in 1..(pts.len() - 1) as u32 {
            self.indices.extend_from_slice(&[base, base + i, base + i + 1]);
        }
    }

    /// Adds the part of `tri` (normalized Mercator `[x, y, blend]` corners) inside the tile.
    fn push_clipped(&mut self, frame: &TileFrame, tri: [[f64; 3]; 3], fid: f32, mouth: f32) {
        let tri = tri.map(|[x, y, b]| {
            let [tx, ty] = frame.to_tile([x, y]);
            [tx, ty, b]
        });
        match RIVER_POLY_CLIP.place(&tri) {
            Placement::Outside => {}
            Placement::Inside => self.push_fan(&tri, fid, mouth),
            Placement::Crossing => {
                let mut clipped = [[0.0; 3]; 8];
                let n = RIVER_POLY_CLIP.triangle(tri, &mut clipped);
                if n >= 3 {
                    self.push_fan(&clipped[..n], fid, mouth);
                }
            }
        }
    }
}

fn clip_poly(pre: &PreTriPoly, frame: &TileFrame, water: &mut TriAcc, bars: &mut TriAcc) {
    let fid = pre.river_id as f32;
    let mouth = pre.mouth_target as f32;
    for t in pre.water_tris.as_chunks::<9>().0 {
        let tri = [[t[0], t[1], t[2]], [t[3], t[4], t[5]], [t[6], t[7], t[8]]];
        water.push_clipped(frame, tri, fid, mouth);
    }
    for t in pre.bar_tris.as_chunks::<6>().0 {
        let tri = [[t[0], t[1], 0.0], [t[2], t[3], 0.0], [t[4], t[5], 0.0]];
        bars.push_clipped(frame, tri, fid, 0.0);
    }
}

/// Zero-copy typed extraction of `(river_water, river_bars)` meshes for tile `(z, x, y)` from
/// all pre-triangulated river polygons touching the tile.
pub fn compile_river_water_tile_meshes(polys: &[PreTriPoly], z: u32, x: u32, y: u32) -> (RawMesh, RawMesh) {
    let frame = TileFrame::new(z, x, y);
    let mut water = TriAcc::default();
    let mut bars = TriAcc::default();
    for pre in polys {
        if frame.touches(RIVER_POLY_CLIP, [pre.min_nx, pre.min_ny], [pre.max_nx, pre.max_ny]) {
            clip_poly(pre, &frame, &mut water, &mut bars);
        }
    }
    (
        RawMesh { vertices: water.verts, indices: water.indices },
        RawMesh { vertices: bars.verts, indices: bars.indices },
    )
}

/// Zero-copy typed extraction of `(river_water, river_bars)` meshes for tile `(z, x, y)` visiting
/// only the pre-filtered polygon `indices` from a spatial index.
pub fn compile_river_water_tile_meshes_subset(
    polys: &[PreTriPoly],
    indices: &[u32],
    z: u32,
    x: u32,
    y: u32,
) -> (RawMesh, RawMesh) {
    let frame = TileFrame::new(z, x, y);
    let mut water = TriAcc::default();
    let mut bars = TriAcc::default();
    for &idx in indices {
        let pre = &polys[idx as usize];
        if frame.touches(RIVER_POLY_CLIP, [pre.min_nx, pre.min_ny], [pre.max_nx, pre.max_ny]) {
            clip_poly(pre, &frame, &mut water, &mut bars);
        }
    }
    (
        RawMesh { vertices: water.verts, indices: water.indices },
        RawMesh { vertices: bars.verts, indices: bars.indices },
    )
}

/// Clips all pre-triangulated river water & gravel-bar triangles intersecting tile `(z, x, y)`
/// and packs `[w_vlen, w_ilen, b_vlen, b_ilen, w_verts, w_indices, b_verts, b_indices]` LE.
pub fn compile_river_water_tile_binary(polys: &[PreTriPoly], z: u32, x: u32, y: u32) -> Vec<u8> {
    let (water, bars) = compile_river_water_tile_meshes(polys, z, x, y);
    let total_words = 4 + water.vertices.len() + water.indices.len() + bars.vertices.len() + bars.indices.len();
    let mut out = Vec::with_capacity(total_words * 4);
    out.extend_from_slice(&(water.vertices.len() as u32).to_le_bytes());
    out.extend_from_slice(&(water.indices.len() as u32).to_le_bytes());
    out.extend_from_slice(&(bars.vertices.len() as u32).to_le_bytes());
    out.extend_from_slice(&(bars.indices.len() as u32).to_le_bytes());
    for &v in &water.vertices {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for &i in &water.indices {
        out.extend_from_slice(&i.to_le_bytes());
    }
    for &v in &bars.vertices {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for &i in &bars.indices {
        out.extend_from_slice(&i.to_le_bytes());
    }
    out
}
