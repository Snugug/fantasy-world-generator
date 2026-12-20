//! Shared extractors reusing `LoadedWorld`'s resident `StaticVectorTileCache`, `pre_tri_rivers`,
//! and `pre_river_lines` directly into typed `RawMesh` buffers and `LineSink`s.

use super::line_extrude::{LineSink, DEFAULT_MAX_MITER};
use super::types::RawMesh;
use crate::math::len2;
use crate::terrain_tile::{compile_river_water_tile_binary, PreTriPoly, PreprojectedRiverLine};
use crate::tile_clip::{ClipBox, TileFrame, TILE_EXTENT};
use crate::tile_lines::{cut_runs, LinePt};
use crate::vector_tile::StaticVectorTileCache;

const STATIC_LINE_CLIP: ClipBox = ClipBox::with_buffer(128.0);
const RIVER_LINE_CLIP: ClipBox = ClipBox::with_buffer(1024.0);
const RIVER_MAX_MITER: f64 = 1.8;

fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes(bytes[off..off + 4].try_into().unwrap())
}

fn read_f32_vec(bytes: &[u8], off: &mut usize, count: usize) -> Vec<f32> {
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        out.push(f32::from_bits(read_u32_le(bytes, *off)));
        *off += 4;
    }
    out
}

fn read_u32_vec(bytes: &[u8], off: &mut usize, count: usize) -> Vec<u32> {
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        out.push(read_u32_le(bytes, *off));
        *off += 4;
    }
    out
}

/// Unpacks `(map_ocean, landmass, lakes, polities)` polygon meshes from `StaticVectorTileCache`.
///
/// Header order from `StaticVectorTileCache::compile_tile_binary`:
/// `0: map-ocean, 1: landmass, 2: lakes, 3: biomes, 4: polities, 5: coastlines, 6: borders, 7: map-frame`.
pub fn extract_static_polygons(
    static_cache: &StaticVectorTileCache,
    z: u32,
    x: u32,
    y: u32,
) -> (RawMesh, RawMesh, RawMesh, RawMesh) {
    let bytes = static_cache.compile_tile_binary(z, x, y);
    let mut lens = [(0usize, 0usize); 8];
    for (i, slot) in lens.iter_mut().enumerate() {
        slot.0 = read_u32_le(&bytes, i * 8) as usize;
        slot.1 = read_u32_le(&bytes, i * 8 + 4) as usize;
    }
    let mut off = 64usize;
    let mut read_layer = |idx: usize, keep: bool| -> RawMesh {
        let (vlen, ilen) = lens[idx];
        if !keep {
            off += (vlen + ilen) * 4;
            return RawMesh::default();
        }
        let vertices = read_f32_vec(&bytes, &mut off, vlen);
        let indices = read_u32_vec(&bytes, &mut off, ilen);
        RawMesh { vertices, indices }
    };
    let map_ocean = read_layer(0, true);
    let landmass = read_layer(1, true);
    let lakes = read_layer(2, true);
    let _biomes = read_layer(3, false);
    let polities = read_layer(4, true);
    (map_ocean, landmass, lakes, polities)
}

/// Unpacks `(river_water, river_bars)` polygon meshes from pre-triangulated rivers.
pub fn extract_river_polygons(pre_tri_rivers: &[PreTriPoly], z: u32, x: u32, y: u32) -> (RawMesh, RawMesh) {
    let bytes = compile_river_water_tile_binary(pre_tri_rivers, z, x, y);
    let w_vlen = read_u32_le(&bytes, 0) as usize;
    let w_ilen = read_u32_le(&bytes, 4) as usize;
    let b_vlen = read_u32_le(&bytes, 8) as usize;
    let b_ilen = read_u32_le(&bytes, 12) as usize;
    let mut off = 16usize;
    let water = RawMesh {
        vertices: read_f32_vec(&bytes, &mut off, w_vlen),
        indices: read_u32_vec(&bytes, &mut off, w_ilen),
    };
    let bars = RawMesh {
        vertices: read_f32_vec(&bytes, &mut off, b_vlen),
        indices: read_u32_vec(&bytes, &mut off, b_ilen),
    };
    (water, bars)
}

/// Clips static vector lines (`coastlines`, `borders`, `map_frame`) directly into `sink`.
macro_rules! compile_static_line_vec {
    ($lines:expr, $z:expr, $x:expr, $y:expr, $sink:expr) => {{
        let frame = TileFrame::new($z, $x, $y);
        let (mut run, mut measured) = (Vec::with_capacity(256), Vec::with_capacity(256));
        for line in $lines
            .iter()
            .filter(|l| frame.touches(STATIC_LINE_CLIP, [l.min_nx, l.min_ny], [l.max_nx, l.max_ny]))
        {
            let ends = |i: usize| {
                [frame.to_tile([line.nx[i], line.ny[i]]), frame.to_tile([line.nx[i + 1], line.ny[i + 1]])]
            };
            let (a, b) = (f64::from(line.scalar_a), f64::from(line.scalar_b));
            let point_along = |_, [p, q]: [[f64; 2]; 2], t: f64| LinePt {
                x: p[0] + (q[0] - p[0]) * t,
                y: p[1] + (q[1] - p[1]) * t,
                d: 0.0,
                a,
                b,
            };
            cut_runs(line.nx.len() - 1, STATIC_LINE_CLIP, ends, |_| false, point_along, &mut run, |pts, _| {
                measured.clear();
                let mut d = 0.0;
                for (k, p) in pts.iter().enumerate() {
                    if k > 0 {
                        d += len2(p.x - pts[k - 1].x, p.y - pts[k - 1].y);
                    }
                    measured.push(LinePt { d, ..*p });
                }
                $sink.push_line_pts(&measured, [line.fid, line.cat], DEFAULT_MAX_MITER);
            });
        }
    }};
}

/// Compiles `Coastlines`, `Borders`, and `MapFrame` directly into the provided `LineSink`s.
pub fn extract_static_lines(
    static_cache: &StaticVectorTileCache,
    z: u32,
    x: u32,
    y: u32,
    coast_sink: &mut LineSink<'_>,
    border_sink: &mut LineSink<'_>,
    frame_sink: &mut LineSink<'_>,
) {
    compile_static_line_vec!(&static_cache.coastlines, z, x, y, coast_sink);
    compile_static_line_vec!(&static_cache.borders, z, x, y, border_sink);
    compile_static_line_vec!(&static_cache.map_frame, z, x, y, frame_sink);
}

#[inline]
fn river_line_category(mouth_kind: u8, poly_backed: bool) -> f32 {
    let base = match mouth_kind {
        2 => 5.0,
        1 => 3.0,
        _ => 1.0,
    };
    base + f32::from(u8::from(poly_backed))
}

#[inline]
fn river_point_along(line: &PreprojectedRiverLine, i: usize, [a, b]: [[f64; 2]; 2], t: f64, dist_scale: f64) -> LinePt {
    let lerp = |p: f64, q: f64| p + (q - p) * t;
    LinePt {
        x: lerp(a[0], b[0]),
        y: lerp(a[1], b[1]),
        d: lerp(line.cum_merc[i], line.cum_merc[i + 1]) * dist_scale,
        a: lerp(f64::from(line.widths[i]), f64::from(line.widths[i + 1])),
        b: lerp(f64::from(line.blends[i]), f64::from(line.blends[i + 1])),
    }
}

/// Compiles `Rivers` directly from `pre_river_lines` into `sink` (CPU `LineMesh` or GPU segments).
pub fn extract_river_lines(lines: &[PreprojectedRiverLine], z: u32, x: u32, y: u32, sink: &mut LineSink<'_>) {
    let frame = TileFrame::new(z, x, y);
    let dist_scale = frame.scale * TILE_EXTENT;
    let mut run = Vec::with_capacity(256);
    for line in lines
        .iter()
        .filter(|l| frame.touches(RIVER_LINE_CLIP, [l.min_nx, l.min_ny], [l.max_nx, l.max_ny]))
    {
        let ends = |i: usize| [frame.to_tile([line.nx[i], line.ny[i]]), frame.to_tile([line.nx[i + 1], line.ny[i + 1]])];
        let backed = |i: usize| line.seg_poly_backed[i] != 0;
        let along = |i, seg, t| river_point_along(line, i, seg, t, dist_scale);
        cut_runs(line.nx.len() - 1, RIVER_LINE_CLIP, ends, backed, along, &mut run, |pts, is_backed| {
            sink.push_line_pts(pts, [line.id as f32, river_line_category(line.mouth_kind, is_backed)], RIVER_MAX_MITER);
        });
    }
}
