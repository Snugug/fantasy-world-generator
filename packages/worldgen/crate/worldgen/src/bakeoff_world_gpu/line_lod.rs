//! Overview-zoom Ramer–Douglas–Peucker line LOD simplification (`OverviewLineLayers`).
//!
//! Eliminates 10–30× sub-pixel micro-segment overdraw on `coastlines`, `borders`, `rivers`,
//! `routes`, and `rails` at overview zoom levels (`z < 5.5`, and `z < 4.1` for `routes`),
//! switching seamlessly to full resolution as soon as the user zooms into regional/city scales.

use super::world_scene::{ChunkedLineLayer, WorldChunkGrid, WORLD_CHUNK_COUNT};
use super::world_scene_lines::{
    finalize_buckets, pack_interp_unit, pack_interp_widths, push_segment, push_segment_with_flags, river_line_cat,
    SEG_FLAG_INTERP_SCALARS, LineSegment,
};
use crate::bakeoff_tiles::line_extrude::DEFAULT_MAX_MITER;
use crate::bakeoff_tiles::macro_prep::PreprojectedMacroLine;
use crate::math::len2;
use crate::terrain_tile::PreprojectedRiverLine;
use crate::vector_tile::StaticVectorTileCache;

/// Upper zoom threshold for overview line LOD (`coastlines`, `borders`, `rivers`, `rails`).
pub const OVERVIEW_LINE_LOD_MAX_ZOOM: f64 = 5.5;
/// Upper zoom threshold for overview `routes` LOD (switches to full resolution at regional zooms).
pub const OVERVIEW_ROUTES_LOD_MAX_ZOOM: f64 = 4.1;

/// Sub-pixel Mercator RDP tolerance for `z < 5.5` (`~0.3 px` at `z = 3.25`, `~1.0 px` at `z = 5.0`).
const OVERVIEW_LINE_EPS_MERC: f64 = 6.0e-5;
/// Sub-pixel Mercator RDP tolerance for `routes` at `z < 4.1` (`~0.4 px` at `z = 3.25`).
const OVERVIEW_ROUTES_EPS_MERC: f64 = 8.0e-5;
const RIVER_MAX_MITER: f32 = 1.8;

/// Upload-once simplified overview line buffers corresponding to `WorldGpuScene`'s dense line layers.
#[derive(Clone, Debug, Default)]
pub struct OverviewLineLayers {
    pub coastlines: ChunkedLineLayer,
    pub borders: ChunkedLineLayer,
    pub rivers: ChunkedLineLayer,
    pub routes: ChunkedLineLayer,
    pub rails: ChunkedLineLayer,
}

#[inline]
fn point_to_seg_dist_sq(px: f64, py: f64, ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let dx = bx - ax;
    let dy = by - ay;
    let l2 = dx * dx + dy * dy;
    if l2 <= 1e-24 {
        let rx = px - ax;
        let ry = py - ay;
        return rx * rx + ry * ry;
    }
    let t = (((px - ax) * dx + (py - ay) * dy) / l2).clamp(0.0, 1.0);
    let rx = px - (ax + t * dx);
    let ry = py - (ay + t * dy);
    rx * rx + ry * ry
}

/// Iterative Ramer–Douglas–Peucker returning sorted kept vertex indices of `(nx, ny)`.
pub(crate) fn simplify_polyline_indices(nx: &[f64], ny: &[f64], eps: f64) -> Vec<usize> {
    let n = nx.len().min(ny.len());
    if n <= 2 {
        return (0..n).collect();
    }
    let eps_sq = eps * eps;
    let mut keep = vec![false; n];
    keep[0] = true;
    keep[n - 1] = true;
    let mut stack = vec![(0usize, n - 1)];
    while let Some((lo, hi)) = stack.pop() {
        if hi <= lo + 1 {
            continue;
        }
        let (ax, ay, bx, by) = (nx[lo], ny[lo], nx[hi], ny[hi]);
        let mut best_idx = lo;
        let mut best_d2 = -1.0;
        for i in (lo + 1)..hi {
            let d2 = point_to_seg_dist_sq(nx[i], ny[i], ax, ay, bx, by);
            if d2 > best_d2 {
                best_d2 = d2;
                best_idx = i;
            }
        }
        if best_d2 > eps_sq {
            keep[best_idx] = true;
            stack.push((lo, best_idx));
            stack.push((best_idx, hi));
        }
    }
    (0..n).filter(|&i| keep[i]).collect()
}

fn pack_simplified_uniform(
    grid: &mut WorldChunkGrid,
    buckets: &mut [Vec<f32>],
    nx: &[f64],
    ny: &[f64],
    attrs: [f32; 4],
    eps: f64,
) {
    let idx = simplify_polyline_indices(nx, ny, eps);
    if idx.len() < 2 {
        return;
    }
    // Preserve full-resolution cumulative Mercator arc-length at every kept vertex so
    // overview-to-full LOD switches never jump dash/tie phase along simplified polylines.
    let n = nx.len().min(ny.len());
    let mut cum_merc = Vec::with_capacity(n);
    cum_merc.push(0.0);
    let mut acc = 0.0;
    for i in 1..n {
        acc += len2(nx[i] - nx[i - 1], ny[i] - ny[i - 1]);
        cum_merc.push(acc);
    }
    let miter = DEFAULT_MAX_MITER as f32;
    let last = idx.len() - 2;
    for k in 0..=last {
        let (i0, i1) = (idx[k], idx[k + 1]);
        let p0 = [nx[i0], ny[i0]];
        let p1 = [nx[i1], ny[i1]];
        let prev = (k > 0).then(|| [nx[idx[k - 1]], ny[idx[k - 1]]]);
        let next = (k < last).then(|| [nx[idx[k + 2]], ny[idx[k + 2]]]);
        push_segment(
            grid, buckets,
            LineSegment { p0, p1, prev, next, dist0_merc: cum_merc[i0], dist1_merc: cum_merc[i1] },
            attrs, miter,
        );
    }
}

fn build_overview_rivers(grid: &mut WorldChunkGrid, lines: &[PreprojectedRiverLine]) -> ChunkedLineLayer {
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];
    for line in lines {
        let idx = simplify_polyline_indices(&line.nx, &line.ny, OVERVIEW_LINE_EPS_MERC);
        if idx.len() < 2 {
            continue;
        }
        let last = idx.len() - 2;
        for k in 0..=last {
            let (i0, i1) = (idx[k], idx[k + 1]);
            let backed = line.seg_poly_backed[i0] != 0;
            let prev = (k > 0).then(|| [line.nx[idx[k - 1]], line.ny[idx[k - 1]]]);
            let next = (k < last).then(|| [line.nx[idx[k + 2]], line.ny[idx[k + 2]]]);
            let sa = pack_interp_widths(line.widths[i0], line.widths[i1]);
            let sb = pack_interp_unit(line.blends[i0], line.blends[i1]);
            let attrs = [line.id as f32, river_line_cat(line.mouth_kind, backed), sa, sb];
            push_segment_with_flags(
                grid, &mut buckets,
                LineSegment {
                    p0: [line.nx[i0], line.ny[i0]], p1: [line.nx[i1], line.ny[i1]], prev, next,
                    dist0_merc: line.cum_merc[i0], dist1_merc: line.cum_merc[i1],
                },
                attrs, SEG_FLAG_INTERP_SCALARS, RIVER_MAX_MITER,
            );
        }
    }
    finalize_buckets(buckets)
}

/// Builds simplified overview line buffers for `coastlines`, `borders`, `rivers`, `routes`, and `rails`.
pub(super) fn build_overview_line_layers(
    grid: &mut WorldChunkGrid,
    sc: &StaticVectorTileCache,
    pre_river_lines: &[PreprojectedRiverLine],
    routes: &[PreprojectedMacroLine],
    rails: &[PreprojectedMacroLine],
) -> OverviewLineLayers {
    let mut b_coasts = vec![Vec::new(); WORLD_CHUNK_COUNT];
    for l in &sc.coastlines {
        pack_simplified_uniform(grid, &mut b_coasts, &l.nx, &l.ny, [l.fid, l.cat, l.scalar_a, l.scalar_b], OVERVIEW_LINE_EPS_MERC);
    }
    let mut b_borders = vec![Vec::new(); WORLD_CHUNK_COUNT];
    for l in &sc.borders {
        pack_simplified_uniform(grid, &mut b_borders, &l.nx, &l.ny, [l.fid, l.cat, l.scalar_a, l.scalar_b], OVERVIEW_LINE_EPS_MERC);
    }
    let mut b_routes = vec![Vec::new(); WORLD_CHUNK_COUNT];
    for l in routes {
        pack_simplified_uniform(grid, &mut b_routes, &l.nx, &l.ny, [l.fid, l.cat, l.scalar_a, l.scalar_b], OVERVIEW_ROUTES_EPS_MERC);
    }
    let mut b_rails = vec![Vec::new(); WORLD_CHUNK_COUNT];
    for l in rails {
        pack_simplified_uniform(grid, &mut b_rails, &l.nx, &l.ny, [l.fid, l.cat, l.scalar_a, l.scalar_b], OVERVIEW_LINE_EPS_MERC);
    }
    OverviewLineLayers {
        coastlines: finalize_buckets(b_coasts),
        borders: finalize_buckets(b_borders),
        rivers: build_overview_rivers(grid, pre_river_lines),
        routes: finalize_buckets(b_routes),
        rails: finalize_buckets(b_rails),
    }
}
