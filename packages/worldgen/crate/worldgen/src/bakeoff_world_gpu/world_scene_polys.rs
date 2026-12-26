//! World-chunk polygon partitioning into chunk-local RTC `f32` buffers for `WorldGpuScene`
//! (`map_ocean`, `landmass`, `lakes`, `polities`, `river_water`, `river_bars`).
//!
//! Static polygon layers are partitioned directly from `StaticVectorTileCache`'s un-clipped
//! normalized-Mercator `f64` triangles with zero subtile re-clipping, eliminating diagonal
//! synthetic seam cuts and dropped slivers across continents.

use super::world_scene::{
    ChunkDrawRange, ChunkedPolyLayer, WorldChunkGrid, WORLD_CHUNK_COUNT, WORLD_CHUNK_SCALE,
};
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::polygon_fill::{fill_triangles, FillScratch};
use crate::terrain_tile::PreTriPoly;
use crate::vector_tile::StaticVectorTileCache;
use rayon::prelude::*;

struct ChunkPolyAcc {
    verts: Vec<f32>,
    indices: Vec<u32>,
    v_count: u32,
    min_rx: f32,
    min_ry: f32,
    max_rx: f32,
    max_ry: f32,
}

impl Default for ChunkPolyAcc {
    fn default() -> Self {
        Self {
            verts: Vec::new(),
            indices: Vec::new(),
            v_count: 0,
            min_rx: f32::INFINITY,
            min_ry: f32::INFINITY,
            max_rx: f32::NEG_INFINITY,
            max_ry: f32::NEG_INFINITY,
        }
    }
}

impl ChunkPolyAcc {
    #[inline]
    fn expand(&mut self, rx: f32, ry: f32) {
        self.min_rx = self.min_rx.min(rx);
        self.min_ry = self.min_ry.min(ry);
        self.max_rx = self.max_rx.max(rx);
        self.max_ry = self.max_ry.max(ry);
    }

    fn push_tri(&mut self, pts: [[f32; 2]; 3], attrs: [f32; 4]) {
        let base = self.v_count;
        for [rx, ry] in pts {
            self.expand(rx, ry);
            self.verts.extend_from_slice(&[rx, ry, attrs[0], attrs[1], attrs[2], attrs[3]]);
        }
        self.indices.extend_from_slice(&[base, base + 1, base + 2]);
        self.v_count += 3;
    }

    fn push_tri_blended(&mut self, pts: [[f32; 3]; 3], fid: f32, mouth: f32) {
        let base = self.v_count;
        for [rx, ry, b] in pts {
            self.expand(rx, ry);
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
        let rtc_bounds = [b.min_rx, b.min_ry, b.max_rx, b.max_ry];
        vertices.extend_from_slice(&b.verts);
        for idx in b.indices {
            indices.push(v_base + idx);
        }
        v_base += b.v_count;
        ranges.push(ChunkDrawRange { chunk_index: ci as u32, first, count, rtc_bounds });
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

fn partition_static_poly_layer(
    grid: &mut WorldChunkGrid,
    tris: impl ExactSizeIterator<Item = ([[f64; 2]; 3], [f32; 4])>,
) -> ChunkedPolyLayer {
    let mut buckets = (0..WORLD_CHUNK_COUNT).map(|_| ChunkPolyAcc::default()).collect::<Vec<_>>();
    for (tri, attrs) in tris {
        emit_norm_tri(grid, &mut buckets, tri, attrs);
    }
    finalize_poly_buckets(buckets)
}

pub(super) fn build_static_poly_layers(
    grid: &mut WorldChunkGrid,
    sc: &StaticVectorTileCache,
) -> (ChunkedPolyLayer, ChunkedPolyLayer, ChunkedPolyLayer, ChunkedPolyLayer) {
    let map_ocean = partition_static_poly_layer(grid, sc.map_ocean.iter_world_triangles());
    let landmass = partition_static_poly_layer(grid, sc.landmass.iter_world_triangles());
    let lakes = partition_static_poly_layer(grid, sc.lakes.iter_world_triangles());
    let polities = partition_static_poly_layer(grid, sc.polities.iter_world_triangles());
    (map_ocean, landmass, lakes, polities)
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

/// A polygon's packed attributes with its lon/lat rings (outer first, then holes).
pub(super) type RawPoly = ([f32; 4], Vec<Vec<[f64; 2]>>);
/// A polygon's packed attributes with the triangles that fill it.
type TriangulatedPoly = ([f32; 4], Vec<[[f64; 2]; 3]>);

/// Triangulates raw lon/lat outer+hole polygons (in parallel via Rayon) and partitions them into
/// the 8×8 RTC `WorldChunkGrid` for lazy world polygon overlays.
pub(super) fn build_raw_poly_layer(
    grid: &mut WorldChunkGrid,
    raw_polys: &[RawPoly],
) -> ChunkedPolyLayer {
    if raw_polys.is_empty() {
        return ChunkedPolyLayer::default();
    }
    let triangulated: Vec<TriangulatedPoly> = raw_polys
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
