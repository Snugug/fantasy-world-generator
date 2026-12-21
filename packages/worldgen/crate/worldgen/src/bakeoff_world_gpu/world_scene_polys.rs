//! World-chunk polygon partitioning into chunk-local RTC `f32` buffers for `WorldGpuScene`
//! (`map_ocean`, `landmass`, `lakes`, `polities`, `river_water`, `river_bars`).

use super::world_scene::{
    ChunkDrawRange, ChunkedPolyLayer, WorldChunkGrid, WORLD_CHUNK_COUNT, WORLD_CHUNK_SCALE,
};
use crate::bakeoff_tiles::RawMesh;
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::polygon_fill::{fill_triangles, FillScratch};
use crate::terrain_tile::PreTriPoly;
use crate::tile_clip::{ClipBox, Placement, TILE_EXTENT};
use crate::vector_tile::StaticVectorTileCache;
use rayon::prelude::*;

const EXACT_SUBTILE_CLIP: ClipBox = ClipBox::with_buffer(0.0);

#[derive(Default)]
struct ChunkPolyAcc {
    verts: Vec<f32>,
    indices: Vec<u32>,
    v_count: u32,
}

impl ChunkPolyAcc {
    fn push_tri(&mut self, pts: [[f32; 2]; 3], attrs: [f32; 4]) {
        let base = self.v_count;
        for [rx, ry] in pts {
            self.verts.extend_from_slice(&[rx, ry, attrs[0], attrs[1], attrs[2], attrs[3]]);
        }
        self.indices.extend_from_slice(&[base, base + 1, base + 2]);
        self.v_count += 3;
    }

    fn push_tri_blended(&mut self, pts: [[f32; 3]; 3], fid: f32, mouth: f32) {
        let base = self.v_count;
        for [rx, ry, b] in pts {
            self.verts.extend_from_slice(&[rx, ry, fid, 1.0, b, mouth]);
        }
        self.indices.extend_from_slice(&[base, base + 1, base + 2]);
        self.v_count += 3;
    }
}

fn finalize_poly_buckets(buckets: Vec<ChunkPolyAcc>) -> ChunkedPolyLayer {
    let total_v: usize = buckets.iter().map(|b| b.verts.len()).sum();
    let total_i: usize = buckets.iter().map(|b| b.indices.len()).sum();
    let mut vertices = Vec::with_capacity(total_v);
    let mut indices = Vec::with_capacity(total_i);
    let mut ranges = Vec::new();
    let mut v_base = 0u32;
    for (ci, b) in buckets.into_iter().enumerate() {
        if b.indices.is_empty() {
            continue;
        }
        let first = indices.len() as u32;
        let count = b.indices.len() as u32;
        vertices.extend_from_slice(&b.verts);
        for idx in b.indices {
            indices.push(v_base + idx);
        }
        v_base += b.v_count;
        ranges.push(ChunkDrawRange { chunk_index: ci as u32, first, count });
    }
    ChunkedPolyLayer { vertices, indices, ranges }
}

fn emit_norm_tri(grid: &mut WorldChunkGrid, buckets: &mut [ChunkPolyAcc], n: [[f64; 2]; 3], attrs: [f32; 4]) {
    let cx = (n[0][0] + n[1][0] + n[2][0]) / 3.0;
    let cy = (n[0][1] + n[1][1] + n[2][1]) / 3.0;
    let ci = grid.chunk_of(cx, cy);
    grid.expand_chunk_bounds(
        ci,
        n[0][0].min(n[1][0]).min(n[2][0]),
        n[0][1].min(n[1][1]).min(n[2][1]),
        n[0][0].max(n[1][0]).max(n[2][0]),
        n[0][1].max(n[1][1]).max(n[2][1]),
    );
    let o = grid.chunk_origin(ci);
    let rtc = n.map(|p| [((p[0] - o[0]) * WORLD_CHUNK_SCALE) as f32, ((p[1] - o[1]) * WORLD_CHUNK_SCALE) as f32]);
    buckets[ci].push_tri(rtc, attrs);
}

fn append_subtile_mesh(
    grid: &mut WorldChunkGrid,
    buckets: &mut [ChunkPolyAcc],
    mesh: &RawMesh,
    tx: u32,
    ty: u32,
    inv_scale: f64,
) {
    let mut clipped = [[0.0_f64; 2]; 8];
    let to_norm = |p: [f64; 2]| [(tx as f64 + p[0] / TILE_EXTENT) * inv_scale, (ty as f64 + p[1] / TILE_EXTENT) * inv_scale];
    for tri_idx in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (tri_idx[0] as usize * 6, tri_idx[1] as usize * 6, tri_idx[2] as usize * 6);
        let tri = [
            [f64::from(mesh.vertices[a]), f64::from(mesh.vertices[a + 1])],
            [f64::from(mesh.vertices[b]), f64::from(mesh.vertices[b + 1])],
            [f64::from(mesh.vertices[c]), f64::from(mesh.vertices[c + 1])],
        ];
        let attrs = [mesh.vertices[a + 2], mesh.vertices[a + 3], mesh.vertices[a + 4], mesh.vertices[a + 5]];
        match EXACT_SUBTILE_CLIP.place(&tri) {
            Placement::Outside => {}
            Placement::Inside => emit_norm_tri(grid, buckets, tri.map(to_norm), attrs),
            Placement::Crossing => {
                let n = EXACT_SUBTILE_CLIP.triangle(tri, &mut clipped);
                if n >= 3 {
                    let n0 = to_norm(clipped[0]);
                    for k in 1..n - 1 {
                        emit_norm_tri(grid, buckets, [n0, to_norm(clipped[k]), to_norm(clipped[k + 1])], attrs);
                    }
                }
            }
        }
    }
}

pub(super) fn build_static_poly_layers(
    grid: &mut WorldChunkGrid,
    sc: &StaticVectorTileCache,
    wb: [f64; 4],
) -> (ChunkedPolyLayer, ChunkedPolyLayer, ChunkedPolyLayer, ChunkedPolyLayer) {
    let span = (wb[2] - wb[0]).max(wb[3] - wb[1]);
    let z_sub: u32 = if span > 0.25 { 5 } else { 6 };
    let dim = 1u32 << z_sub;
    let scale = f64::from(dim);
    let inv_scale = 1.0 / scale;
    let x0 = ((wb[0] * scale).floor().max(0.0) as u32).min(dim - 1);
    let x1 = ((wb[2] * scale).floor().max(0.0) as u32).min(dim - 1);
    let y0 = ((wb[1] * scale).floor().max(0.0) as u32).min(dim - 1);
    let y1 = ((wb[3] * scale).floor().max(0.0) as u32).min(dim - 1);

    let coords: Vec<(u32, u32)> = (y0..=y1).flat_map(|ty| (x0..=x1).map(move |tx| (tx, ty))).collect();
    let extracted: Vec<(u32, u32, RawMesh, RawMesh, RawMesh, RawMesh)> = coords
        .par_iter()
        .map(|&(tx, ty)| {
            let (m0, m1, m2, m3) = sc.clip_slice_polygons(z_sub, tx, ty);
            (tx, ty, m0, m1, m2, m3)
        })
        .collect();

    let mut b_ocean = (0..WORLD_CHUNK_COUNT).map(|_| ChunkPolyAcc::default()).collect::<Vec<_>>();
    let mut b_land = (0..WORLD_CHUNK_COUNT).map(|_| ChunkPolyAcc::default()).collect::<Vec<_>>();
    let mut b_lakes = (0..WORLD_CHUNK_COUNT).map(|_| ChunkPolyAcc::default()).collect::<Vec<_>>();
    let mut b_pol = (0..WORLD_CHUNK_COUNT).map(|_| ChunkPolyAcc::default()).collect::<Vec<_>>();
    for (tx, ty, m0, m1, m2, m3) in &extracted {
        append_subtile_mesh(grid, &mut b_ocean, m0, *tx, *ty, inv_scale);
        append_subtile_mesh(grid, &mut b_land, m1, *tx, *ty, inv_scale);
        append_subtile_mesh(grid, &mut b_lakes, m2, *tx, *ty, inv_scale);
        append_subtile_mesh(grid, &mut b_pol, m3, *tx, *ty, inv_scale);
    }
    (
        finalize_poly_buckets(b_ocean),
        finalize_poly_buckets(b_land),
        finalize_poly_buckets(b_lakes),
        finalize_poly_buckets(b_pol),
    )
}

pub(super) fn build_river_poly_layers(grid: &mut WorldChunkGrid, polys: &[PreTriPoly]) -> (ChunkedPolyLayer, ChunkedPolyLayer) {
    let mut b_water = (0..WORLD_CHUNK_COUNT).map(|_| ChunkPolyAcc::default()).collect::<Vec<_>>();
    let mut b_bars = (0..WORLD_CHUNK_COUNT).map(|_| ChunkPolyAcc::default()).collect::<Vec<_>>();
    for pre in polys {
        let fid = pre.river_id as f32;
        let mouth = f32::from(pre.mouth_target);
        for t in pre.water_tris.as_chunks::<9>().0 {
            let ci = grid.chunk_of((t[0] + t[3] + t[6]) / 3.0, (t[1] + t[4] + t[7]) / 3.0);
            grid.expand_chunk_bounds(ci, t[0].min(t[3]).min(t[6]), t[1].min(t[4]).min(t[7]), t[0].max(t[3]).max(t[6]), t[1].max(t[4]).max(t[7]));
            let o = grid.chunk_origin(ci);
            let pts = [
                [((t[0] - o[0]) * WORLD_CHUNK_SCALE) as f32, ((t[1] - o[1]) * WORLD_CHUNK_SCALE) as f32, t[2] as f32],
                [((t[3] - o[0]) * WORLD_CHUNK_SCALE) as f32, ((t[4] - o[1]) * WORLD_CHUNK_SCALE) as f32, t[5] as f32],
                [((t[6] - o[0]) * WORLD_CHUNK_SCALE) as f32, ((t[7] - o[1]) * WORLD_CHUNK_SCALE) as f32, t[8] as f32],
            ];
            b_water[ci].push_tri_blended(pts, fid, mouth);
        }
        for t in pre.bar_tris.as_chunks::<6>().0 {
            let ci = grid.chunk_of((t[0] + t[2] + t[4]) / 3.0, (t[1] + t[3] + t[5]) / 3.0);
            grid.expand_chunk_bounds(ci, t[0].min(t[2]).min(t[4]), t[1].min(t[3]).min(t[5]), t[0].max(t[2]).max(t[4]), t[1].max(t[3]).max(t[5]));
            let o = grid.chunk_origin(ci);
            let pts = [
                [((t[0] - o[0]) * WORLD_CHUNK_SCALE) as f32, ((t[1] - o[1]) * WORLD_CHUNK_SCALE) as f32, 0.0],
                [((t[2] - o[0]) * WORLD_CHUNK_SCALE) as f32, ((t[3] - o[1]) * WORLD_CHUNK_SCALE) as f32, 0.0],
                [((t[4] - o[0]) * WORLD_CHUNK_SCALE) as f32, ((t[5] - o[1]) * WORLD_CHUNK_SCALE) as f32, 0.0],
            ];
            b_bars[ci].push_tri_blended(pts, fid, 0.0);
        }
    }
    (finalize_poly_buckets(b_water), finalize_poly_buckets(b_bars))
}

/// Triangulates raw lon/lat outer+hole polygons (in parallel via Rayon) and partitions them into
/// the 16×16 RTC `WorldChunkGrid` for lazy world polygon overlays.
pub(super) fn build_raw_poly_layer(
    grid: &mut WorldChunkGrid,
    raw_polys: &[([f32; 4], Vec<Vec<[f64; 2]>>)],
) -> ChunkedPolyLayer {
    if raw_polys.is_empty() {
        return ChunkedPolyLayer::default();
    }
    let triangulated: Vec<([f32; 4], Vec<[[f64; 2]; 3]>)> = raw_polys
        .par_iter()
        .map_init(FillScratch::default, |scratch, (attrs, rings)| {
            let mut pts = Vec::new();
            let mut ring_starts = Vec::new();
            for ring in rings.iter().filter(|r| r.len() >= 3) {
                if !pts.is_empty() {
                    ring_starts.push(pts.len());
                }
                pts.extend(ring.iter().map(|&[lon, lat]| lon_lat_to_mercator_normalized(lon, lat)));
            }
            if pts.len() < 3 {
                return None;
            }
            let tris: Vec<[[f64; 2]; 3]> = fill_triangles(&pts, &ring_starts, scratch)
                .iter()
                .map(|t| t.map(|i| pts[i as usize]))
                .collect();
            (!tris.is_empty()).then_some((*attrs, tris))
        })
        .flatten()
        .collect();

    let mut buckets = (0..WORLD_CHUNK_COUNT).map(|_| ChunkPolyAcc::default()).collect::<Vec<_>>();
    for (attrs, tris) in triangulated {
        for tri in tris {
            emit_norm_tri(grid, &mut buckets, tri, attrs);
        }
    }
    finalize_poly_buckets(buckets)
}
