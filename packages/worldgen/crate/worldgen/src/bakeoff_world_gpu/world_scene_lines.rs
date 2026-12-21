//! World-chunk line partitioning and compact 64 B/seg (`16 f32`) RTC `WorldLineSegment` packing
//! for `coastlines`, `borders`, `map_frame`, `rivers`, `routes`, and `rails`.

use super::world_scene::{ChunkDrawRange, ChunkedLineLayer, WorldChunkGrid, WORLD_CHUNK_COUNT, WORLD_CHUNK_SCALE};
use crate::bakeoff_tiles::line_extrude::{DEFAULT_MAX_MITER, SEG_FLAG_HAS_NEXT, SEG_FLAG_HAS_PREV};
use crate::bakeoff_tiles::macro_prep::PreprojectedMacroLine;
use crate::math::len2;
use crate::terrain_tile::PreprojectedRiverLine;
use crate::vector_tile::StaticVectorTileCache;

const RIVER_MAX_MITER: f32 = 1.8;

#[inline]
fn to_rtc(p: [f64; 2], origin: [f64; 2]) -> [f32; 2] {
    [((p[0] - origin[0]) * WORLD_CHUNK_SCALE) as f32, ((p[1] - origin[1]) * WORLD_CHUNK_SCALE) as f32]
}

#[allow(clippy::too_many_arguments)]
pub(super) fn push_segment(
    grid: &mut WorldChunkGrid,
    buckets: &mut [Vec<f32>],
    p0: [f64; 2],
    p1: [f64; 2],
    prev: Option<[f64; 2]>,
    next: Option<[f64; 2]>,
    dist0_merc: f64,
    dist1_merc: f64,
    attrs: [f32; 4],
    max_miter: f32,
) {
    let dx = p1[0] - p0[0];
    let dy = p1[1] - p0[1];
    if dx * dx + dy * dy <= 1e-22 {
        return;
    }
    let ci = grid.chunk_of((p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5);
    grid.expand_chunk_bounds(ci, p0[0].min(p1[0]), p0[1].min(p1[1]), p0[0].max(p1[0]), p0[1].max(p1[1]));
    let origin = grid.chunk_origin(ci);
    let r0 = to_rtc(p0, origin);
    let r1 = to_rtc(p1, origin);
    let mut flags = 0u32;
    let rp = match prev {
        Some(q) => {
            flags |= SEG_FLAG_HAS_PREV;
            to_rtc(q, origin)
        }
        None => r0,
    };
    let rn = match next {
        Some(q) => {
            flags |= SEG_FLAG_HAS_NEXT;
            to_rtc(q, origin)
        }
        None => r1,
    };
    let d0 = (dist0_merc * WORLD_CHUNK_SCALE) as f32;
    let d1 = (dist1_merc * WORLD_CHUNK_SCALE) as f32;
    buckets[ci].extend_from_slice(&[
        r0[0], r0[1], r1[0], r1[1], d0, d1, attrs[0], attrs[1], attrs[2], attrs[3],
        rp[0], rp[1], rn[0], rn[1], flags as f32, max_miter,
    ]);
}

pub(super) fn finalize_buckets(buckets: Vec<Vec<f32>>) -> ChunkedLineLayer {
    let total_floats: usize = buckets.iter().map(Vec::len).sum();
    let mut segments = Vec::with_capacity(total_floats);
    let mut ranges = Vec::new();
    let mut seg_cursor = 0u32;
    for (ci, buf) in buckets.into_iter().enumerate() {
        let count = (buf.len() / 16) as u32;
        if count == 0 {
            continue;
        }
        segments.extend_from_slice(&buf);
        ranges.push(ChunkDrawRange { chunk_index: ci as u32, first: seg_cursor, count });
        seg_cursor += count;
    }
    ChunkedLineLayer { segments, ranges }
}

pub(super) fn pack_polyline_uniform(
    grid: &mut WorldChunkGrid,
    buckets: &mut [Vec<f32>],
    nx: &[f64],
    ny: &[f64],
    attrs: [f32; 4],
    max_miter: f32,
) {
    if nx.len() < 2 {
        return;
    }
    let last = nx.len() - 2;
    let mut cum = 0.0;
    for i in 0..=last {
        let p0 = [nx[i], ny[i]];
        let p1 = [nx[i + 1], ny[i + 1]];
        let seg_len = len2(p1[0] - p0[0], p1[1] - p0[1]);
        let prev = (i > 0).then(|| [nx[i - 1], ny[i - 1]]);
        let next = (i < last).then(|| [nx[i + 2], ny[i + 2]]);
        push_segment(grid, buckets, p0, p1, prev, next, cum, cum + seg_len, attrs, max_miter);
        cum += seg_len;
    }
}

pub(super) fn build_static_line_layers(
    grid: &mut WorldChunkGrid,
    sc: &StaticVectorTileCache,
) -> (ChunkedLineLayer, ChunkedLineLayer, ChunkedLineLayer) {
    let miter = DEFAULT_MAX_MITER as f32;
    let mut b_coasts = vec![Vec::new(); WORLD_CHUNK_COUNT];
    for l in &sc.coastlines {
        pack_polyline_uniform(grid, &mut b_coasts, &l.nx, &l.ny, [l.fid, l.cat, l.scalar_a, l.scalar_b], miter);
    }
    let mut b_borders = vec![Vec::new(); WORLD_CHUNK_COUNT];
    for l in &sc.borders {
        pack_polyline_uniform(grid, &mut b_borders, &l.nx, &l.ny, [l.fid, l.cat, l.scalar_a, l.scalar_b], miter);
    }
    let mut b_frame = vec![Vec::new(); WORLD_CHUNK_COUNT];
    for l in &sc.map_frame {
        pack_polyline_uniform(grid, &mut b_frame, &l.nx, &l.ny, [l.fid, l.cat, l.scalar_a, l.scalar_b], miter);
    }
    (finalize_buckets(b_coasts), finalize_buckets(b_borders), finalize_buckets(b_frame))
}

#[inline]
pub(super) fn river_line_cat(mouth_kind: u8, poly_backed: bool) -> f32 {
    let base = match mouth_kind {
        2 => 5.0,
        1 => 3.0,
        _ => 1.0,
    };
    base + f32::from(u8::from(poly_backed))
}

pub(super) fn build_river_line_layer(grid: &mut WorldChunkGrid, lines: &[PreprojectedRiverLine]) -> ChunkedLineLayer {
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];
    for line in lines {
        if line.nx.len() < 2 {
            continue;
        }
        let n_seg = line.nx.len() - 1;
        for i in 0..n_seg {
            let backed = line.seg_poly_backed[i] != 0;
            let prev = (i > 0 && (line.seg_poly_backed[i - 1] != 0) == backed).then(|| [line.nx[i - 1], line.ny[i - 1]]);
            let next = (i + 1 < n_seg && (line.seg_poly_backed[i + 1] != 0) == backed).then(|| [line.nx[i + 2], line.ny[i + 2]]);
            let sa = (line.widths[i] + line.widths[i + 1]) * 0.5;
            let sb = (line.blends[i] + line.blends[i + 1]) * 0.5;
            let attrs = [line.id as f32, river_line_cat(line.mouth_kind, backed), sa, sb];
            push_segment(
                grid,
                &mut buckets,
                [line.nx[i], line.ny[i]],
                [line.nx[i + 1], line.ny[i + 1]],
                prev,
                next,
                line.cum_merc[i],
                line.cum_merc[i + 1],
                attrs,
                RIVER_MAX_MITER,
            );
        }
    }
    finalize_buckets(buckets)
}

fn pack_polyline_rail_special(
    grid: &mut WorldChunkGrid,
    buckets: &mut [Vec<f32>],
    l: &PreprojectedMacroLine,
    max_miter: f32,
) {
    if l.nx.len() < 2 { return; }
    let last = l.nx.len() - 2;
    let mut total_merc = 0.0;
    for i in 0..=last {
        total_merc += len2(l.nx[i + 1] - l.nx[i], l.ny[i + 1] - l.ny[i]);
    }
    let mut cum = 0.0;
    for i in 0..=last {
        let (p0, p1) = ([l.nx[i], l.ny[i]], [l.nx[i + 1], l.ny[i + 1]]);
        let seg_len = len2(p1[0] - p0[0], p1[1] - p0[1]);
        let mid = cum + seg_len * 0.5;
        let sa_merc = if l.is_tunnel { (total_merc - mid).max(0.0) } else { mid.min((total_merc - mid).max(0.0)) };
        let sa = (sa_merc * WORLD_CHUNK_SCALE) as f32;
        let prev = (i > 0).then(|| [l.nx[i - 1], l.ny[i - 1]]);
        let next = (i < last).then(|| [l.nx[i + 2], l.ny[i + 2]]);
        push_segment(grid, buckets, p0, p1, prev, next, cum, cum + seg_len, [l.fid, l.cat, sa, l.scalar_b], max_miter);
        cum += seg_len;
    }
}

pub(super) fn build_macro_line_layer(grid: &mut WorldChunkGrid, lines: &[PreprojectedMacroLine]) -> ChunkedLineLayer {
    let miter = DEFAULT_MAX_MITER as f32;
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];
    for l in lines {
        if l.is_tunnel || l.is_passing_loop {
            pack_polyline_rail_special(grid, &mut buckets, l, miter);
        } else {
            pack_polyline_uniform(grid, &mut buckets, &l.nx, &l.ny, [l.fid, l.cat, l.scalar_a, l.scalar_b], miter);
        }
    }
    finalize_buckets(buckets)
}
