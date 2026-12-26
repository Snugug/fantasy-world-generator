//! Shared zero-copy extractors reusing `LoadedWorld`'s resident `StaticVectorTileCache`,
//! `pre_tri_rivers`, and `pre_river_lines` directly into typed `RawMesh` buffers and `LineSink`s,
//! accelerated by 32×32 CSR spatial grids.

use super::cache::SliceSpatialGrids;
use super::line_extrude::{LineSink, DEFAULT_MAX_MITER};
use super::spatial_grid::MercatorCsrGrid;
use super::types::RawMesh;
use crate::math::len2;
use crate::terrain_tile::river_tile_clip::compile_river_water_tile_meshes_subset;
use crate::terrain_tile::{PreTriPoly, PreprojectedRiverLine};
use crate::tile_clip::{ClipBox, TileFrame, TILE_EXTENT};
use crate::tile_lines::{cut_runs, LinePt};
use crate::vector_tile::StaticVectorTileCache;

const STATIC_LINE_CLIP: ClipBox = ClipBox::with_buffer(128.0);
const RIVER_LINE_CLIP: ClipBox = ClipBox::with_buffer(1024.0);
const RIVER_MAX_MITER: f64 = 1.8;

/// Zero-copy extraction of `(map_ocean, landmass, lakes, polities)` polygon meshes from
/// `StaticVectorTileCache` (no `biomes`, no static lines, no `Vec<u8>` serialization).
pub fn extract_static_polygons(
    static_cache: &StaticVectorTileCache,
    z: u32,
    x: u32,
    y: u32,
) -> (RawMesh, RawMesh, RawMesh, RawMesh) {
    static_cache.clip_slice_polygons(z, x, y)
}

/// CSR-grid accelerated zero-copy extraction of `(river_water, river_bars)` polygon meshes.
pub fn extract_river_polygons_indexed(
    pre_tri_rivers: &[PreTriPoly],
    grid: &MercatorCsrGrid,
    z: u32,
    x: u32,
    y: u32,
) -> (RawMesh, RawMesh) {
    let frame = TileFrame::new(z, x, y);
    let [lo, hi] = frame.normalized(ClipBox::with_buffer(128.0));
    let mut cands = Vec::new();
    grid.collect_sorted(lo, hi, &mut cands);
    compile_river_water_tile_meshes_subset(pre_tri_rivers, &cands, z, x, y)
}

/// Clips static vector lines (`coastlines`, `borders`, `map_frame`) directly into `sink`, using a
/// CSR spatial grid when provided.
macro_rules! compile_static_line_vec {
    ($lines:expr, $grid:expr, $z:expr, $x:expr, $y:expr, $sink:expr) => {{
        let frame = TileFrame::new($z, $x, $y);
        let [lo, hi] = frame.normalized(STATIC_LINE_CLIP);
        let mut cands = Vec::new();
        $grid.collect_sorted(lo, hi, &mut cands);
        let (mut run, mut measured) = (Vec::with_capacity(256), Vec::with_capacity(256));
        for &idx in &cands {
            let line = &$lines[idx as usize];
            if !frame.touches(STATIC_LINE_CLIP, [line.min_nx, line.min_ny], [line.max_nx, line.max_ny]) {
                continue;
            }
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

/// Compiles `Coastlines`, `Borders`, and `MapFrame` directly into the provided `LineSink`s
/// using the pre-built CSR spatial grids.
pub fn extract_static_lines_indexed(
    static_cache: &StaticVectorTileCache,
    grids: &SliceSpatialGrids,
    z: u32,
    x: u32,
    y: u32,
    sinks: StaticLineSinks<'_, '_>,
) {
    compile_static_line_vec!(&static_cache.coastlines, &grids.coastlines, z, x, y, sinks.coast);
    compile_static_line_vec!(&static_cache.borders, &grids.borders, z, x, y, sinks.border);
    compile_static_line_vec!(&static_cache.map_frame, &grids.map_frame, z, x, y, sinks.frame);
}

/// Where a tile's coastlines, borders and map frame are written.
pub struct StaticLineSinks<'a, 'm> {
    pub coast: &'a mut LineSink<'m>,
    pub border: &'a mut LineSink<'m>,
    pub frame: &'a mut LineSink<'m>,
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

/// Compiles `Rivers` directly from `pre_river_lines` into `sink` using the 32×32 CSR grid.
pub fn extract_river_lines_indexed(
    lines: &[PreprojectedRiverLine],
    grid: &MercatorCsrGrid,
    z: u32,
    x: u32,
    y: u32,
    sink: &mut LineSink<'_>,
) {
    let frame = TileFrame::new(z, x, y);
    let [lo, hi] = frame.normalized(RIVER_LINE_CLIP);
    let mut cands = Vec::new();
    grid.collect_sorted(lo, hi, &mut cands);
    let dist_scale = frame.scale * TILE_EXTENT;
    let mut run = Vec::with_capacity(256);
    for &idx in &cands {
        let line = &lines[idx as usize];
        if !frame.touches(RIVER_LINE_CLIP, [line.min_nx, line.min_ny], [line.max_nx, line.max_ny]) {
            continue;
        }
        let ends = |i: usize| [frame.to_tile([line.nx[i], line.ny[i]]), frame.to_tile([line.nx[i + 1], line.ny[i + 1]])];
        let backed = |i: usize| line.seg_poly_backed[i] != 0;
        let along = |i, seg, t| river_point_along(line, i, seg, t, dist_scale);
        cut_runs(line.nx.len() - 1, RIVER_LINE_CLIP, ends, backed, along, &mut run, |pts, is_backed| {
            sink.push_line_pts(pts, [line.id as f32, river_line_category(line.mouth_kind, is_backed)], RIVER_MAX_MITER);
        });
    }
}
