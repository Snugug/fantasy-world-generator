//! The static polygon layers (`map-ocean`, `landmass`, `lakes`, `biomes`, `polities`): each polygon
//! is triangulated once in normalized Mercator, and each tile clips those triangles to its box.

use super::voronoi_topo::Pt;
use crate::core::geo::lon_lat_to_mercator_normalized;
use super::tri_grid::TriangleGrid;
use crate::polygon_fill::{fill_triangles, FillScratch};
use crate::tile_clip::{ClipBox, Placement, TileFrame};
use rayon::prelude::*;

/// What the static layers keep of each tile: the tile and 128 units around it.
pub const VECTOR_CLIP: ClipBox = ClipBox::with_buffer(128.0);

pub struct StaticPolyRaw {
    pub fid: f32,
    pub cat: f32,
    pub scalar_a: f32,
    pub scalar_b: f32,
    pub rings: Vec<Vec<Pt>>,
}

/// The attributes every vertex of a polygon carries: `[fid, cat, scalar_a, scalar_b]`.
type PolyAttrs = [f32; 4];

/// One static polygon layer, triangulated once in normalized Mercator: every triangle, the polygon
/// it belongs to, and a grid over them so a tile visits only the triangles near it.
pub struct StaticPolyLayer {
    tris: Vec<[[f64; 2]; 3]>,
    /// Per triangle, its polygon's index in `attrs`.
    owner: Vec<u32>,
    attrs: Vec<PolyAttrs>,
    grid: TriangleGrid,
}

impl StaticPolyLayer {
    /// Iterates every un-clipped normalized-Mercator world triangle paired with its `[fid, cat, scalar_a, scalar_b]`.
    #[inline]
    pub fn iter_world_triangles(&self) -> impl ExactSizeIterator<Item = ([[f64; 2]; 3], PolyAttrs)> + '_ {
        self.tris
            .iter()
            .zip(self.owner.iter())
            .map(|(&tri, &owner)| (tri, self.attrs[owner as usize]))
    }
}

/// `raw`'s rings in normalized Mercator and where each ring after the first starts; `None` without
/// a ring of three points.
fn project_rings(raw: &StaticPolyRaw) -> Option<(Vec<[f64; 2]>, Vec<usize>)> {
    let total_pts: usize = raw.rings.iter().map(Vec::len).sum();
    let mut pts: Vec<[f64; 2]> = Vec::with_capacity(total_pts);
    let mut ring_starts = Vec::with_capacity(raw.rings.len().saturating_sub(1));
    for ring in raw.rings.iter().filter(|r| r.len() >= 3) {
        if !pts.is_empty() {
            ring_starts.push(pts.len());
        }
        pts.extend(ring.iter().map(|pt| lon_lat_to_mercator_normalized(pt[0], pt[1])));
    }
    (pts.len() >= 3).then_some((pts, ring_starts))
}

/// `raw`'s attributes and fill triangles; `None` when it has no area.
fn pre_triangulate_one(raw: &StaticPolyRaw, scratch: &mut FillScratch) -> Option<(PolyAttrs, Vec<[[f64; 2]; 3]>)> {
    let (pts, ring_starts) = project_rings(raw)?;
    let tris: Vec<[[f64; 2]; 3]> = fill_triangles(&pts, &ring_starts, scratch).iter().map(|t| t.map(|i| pts[i as usize])).collect();
    (!tris.is_empty()).then_some(([raw.fid, raw.cat, raw.scalar_a, raw.scalar_b], tris))
}

pub fn pre_triangulate_static_polys(raws: &[StaticPolyRaw]) -> StaticPolyLayer {
    let polys: Vec<(PolyAttrs, Vec<[[f64; 2]; 3]>)> = if raws.len() >= 4 {
        raws.par_iter().map_init(FillScratch::default, |scratch, raw| pre_triangulate_one(raw, scratch)).flatten().collect()
    } else {
        let mut scratch = FillScratch::default();
        raws.iter().filter_map(|raw| pre_triangulate_one(raw, &mut scratch)).collect()
    };
    let total = polys.iter().map(|p| p.1.len()).sum();
    let (mut tris, mut owner, mut attrs) = (Vec::with_capacity(total), Vec::with_capacity(total), Vec::with_capacity(polys.len()));
    for (k, (poly_attrs, poly_tris)) in polys.into_iter().enumerate() {
        owner.extend(std::iter::repeat_n(k as u32, poly_tris.len()));
        tris.extend(poly_tris);
        attrs.push(poly_attrs);
    }
    let grid = TriangleGrid::build(&tris);
    StaticPolyLayer { tris, owner, attrs, grid }
}

#[derive(Default)]
pub struct PolyGpuAcc {
    pub verts: Vec<f32>,
    pub indices: Vec<u32>,
    v_count: u32,
}

impl PolyGpuAcc {
    #[inline]
    fn push_tri(&mut self, tri: [[f64; 2]; 3], [fid, cat, sa, sb]: PolyAttrs) {
        let [a, b, c] = tri.map(|p| p.map(|v| v as f32));
        let area2 = (b[0] - a[0]) as f64 * (c[1] - a[1]) as f64 - (c[0] - a[0]) as f64 * (b[1] - a[1]) as f64;
        if area2.abs() <= 1e-5 {
            return;
        }
        let base = self.v_count;
        for p in [a, b, c] {
            self.verts.extend_from_slice(&[p[0], p[1], fid, cat, sa, sb]);
        }
        self.v_count += 3;
        self.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }

    #[inline]
    fn push_fan(&mut self, pts: &[[f64; 2]; 8], n: usize, [fid, cat, sa, sb]: PolyAttrs) {
        let base = self.v_count;
        let v_start = self.verts.len();
        for pt in &pts[..n] {
            self.verts.extend_from_slice(&[pt[0] as f32, pt[1] as f32, fid, cat, sa, sb]);
        }
        let mut kept = 0u32;
        let ax = self.verts[v_start] as f64;
        let ay = self.verts[v_start + 1] as f64;
        for i in 1..(n - 1) {
            let bx = self.verts[v_start + i * 6] as f64;
            let by = self.verts[v_start + i * 6 + 1] as f64;
            let cx = self.verts[v_start + (i + 1) * 6] as f64;
            let cy = self.verts[v_start + (i + 1) * 6 + 1] as f64;
            if ((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)).abs() <= 1e-5 {
                continue;
            }
            self.indices.extend_from_slice(&[base, base + i as u32, base + i as u32 + 1]);
            kept += 1;
        }
        if kept == 0 {
            self.verts.truncate(v_start);
        } else {
            self.v_count += n as u32;
        }
    }
}

/// The triangles of `layer` inside tile `(z, x, y)` (with its buffer), in tile units, clipped to it.
pub fn clip_static_polys_for_tile(layer: &StaticPolyLayer, z: u32, x: u32, y: u32) -> PolyGpuAcc {
    let frame = TileFrame::new(z, x, y);
    let [lo, hi] = frame.normalized(VECTOR_CLIP);
    let mut acc = PolyGpuAcc::default();
    let mut clipped = [[0.0_f64; 2]; 8];
    layer.grid.for_each_near(lo, hi, |t| {
        let tri = layer.tris[t].map(|p| frame.to_tile(p));
        let attrs = layer.attrs[layer.owner[t] as usize];
        match VECTOR_CLIP.place(&tri) {
            Placement::Outside => {}
            Placement::Inside => acc.push_tri(tri, attrs),
            Placement::Crossing => {
                let n = VECTOR_CLIP.triangle(tri, &mut clipped);
                if n >= 3 {
                    acc.push_fan(&clipped, n, attrs);
                }
            }
        }
    });
    acc
}
