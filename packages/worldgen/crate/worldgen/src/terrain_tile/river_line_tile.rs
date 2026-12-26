//! The river line layer: each river's centreline projected once to normalized Mercator with its
//! width and blend per point, then per tile cut to the tile and extruded into tapered strips.

use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::{compute_river_width_meters, RiverChannelKind, WaterbodyKind, WorldState};
use crate::gen::hydrology::ring_spatial::YStripRing;
use crate::tile_clip::{ClipBox, TileFrame, TILE_EXTENT};
use crate::tile_lines::{cut_runs, LineMesh, LinePt};
use rayon::prelude::*;
use rustc_hash::FxHashSet;

/// What the river line layer keeps of each tile: the tile and 1024 units around it, so wide
/// rivers' strokes run on past the edge.
const RIVER_LINE_CLIP: ClipBox = ClipBox::with_buffer(1024.0);

pub struct PreprojectedRiverLine {
    pub id: u32,
    pub mouth_kind: u8,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    pub nx: Vec<f64>,
    pub ny: Vec<f64>,
    pub widths: Vec<f32>,
    pub blends: Vec<f32>,
    pub cum_merc: Vec<f64>,
    pub seg_poly_backed: Vec<u8>,
}

/// The river's width at point `i`: the traced one when it is a positive number, else from the discharge there.
fn point_width_meters(raw_widths: Option<&[f32]>, discharges: &[f32], i: usize, map_width_km: f64) -> f32 {
    let w = raw_widths.and_then(|rw| rw.get(i).copied());
    match w {
        Some(v) if v.is_finite() && v > 0.0 => v,
        _ => compute_river_width_meters(discharges.get(i).copied().unwrap_or(0.6) as f64, map_width_km) as f32,
    }
}

/// The mouth blend at point `i`, clamped to 0..1; 0 when there is none.
fn point_blend(raw_blends: Option<&[f32]>, i: usize) -> f32 {
    let b = raw_blends.and_then(|rb| rb.get(i).copied());
    match b {
        Some(v) if v.is_finite() => v.clamp(0.0, 1.0),
        _ => 0.0,
    }
}

/// Flags each segment whose midpoint lies inside one of the river's water polygons.
fn mark_polygon_backed_segments(coords: &[f32], poly_rings: &[YStripRing], seg_poly_backed: &mut [u8]) {
    for i in 0..seg_poly_backed.len() {
        let mid_lon = (coords[i * 2] as f64 + coords[(i + 1) * 2] as f64) * 0.5;
        let mid_lat = (coords[i * 2 + 1] as f64 + coords[(i + 1) * 2 + 1] as f64) * 0.5;
        if poly_rings.iter().any(|r| r.contains(mid_lon, mid_lat)) {
            seg_poly_backed[i] = 1;
        }
    }
}

/// A river's per-vertex attributes: discharge, and width and mouth blend where it has them.
#[derive(Clone, Copy)]
struct RiverVertexAttrs<'p> {
    discharges: &'p [f32],
    raw_widths: Option<&'p [f32]>,
    raw_blends: Option<&'p [f32]>,
}

fn preproject_polyline(
    id: u32,
    coords: &[f32],
    attrs: RiverVertexAttrs<'_>,
    mouth_kind: u8,
    poly_rings: &[YStripRing],
    map_width_km: f64,
) -> Option<PreprojectedRiverLine> {
    let RiverVertexAttrs { discharges, raw_widths, raw_blends } = attrs;
    let n = coords.len() >> 1;
    if n < 2 {
        return None;
    }
    let mut nx = vec![0.0_f64; n];
    let mut ny = vec![0.0_f64; n];
    let mut widths = vec![0.0_f32; n];
    let mut blends = vec![0.0_f32; n];
    let mut cum_merc = vec![0.0_f64; n];
    let mut seg_poly_backed = vec![0u8; n - 1];

    let mut min_nx = f64::INFINITY;
    let mut min_ny = f64::INFINITY;
    let mut max_nx = f64::NEG_INFINITY;
    let mut max_ny = f64::NEG_INFINITY;

    for i in 0..n {
        let lon = coords[i * 2] as f64;
        let lat = coords[i * 2 + 1] as f64;
        let [mx, my] = lon_lat_to_mercator_normalized(lon, lat);
        nx[i] = mx;
        ny[i] = my;
        if mx < min_nx {
            min_nx = mx;
        }
        if my < min_ny {
            min_ny = my;
        }
        if mx > max_nx {
            max_nx = mx;
        }
        if my > max_ny {
            max_ny = my;
        }
        if i > 0 {
            cum_merc[i] = cum_merc[i - 1] + crate::math::len2(mx - nx[i - 1], my - ny[i - 1]);
        }
        widths[i] = point_width_meters(raw_widths, discharges, i, map_width_km);
        blends[i] = point_blend(raw_blends, i);
    }

    if !poly_rings.is_empty() {
        mark_polygon_backed_segments(coords, poly_rings, &mut seg_poly_backed);
    }

    Some(PreprojectedRiverLine {
        id,
        mouth_kind,
        min_nx,
        min_ny,
        max_nx,
        max_ny,
        nx,
        ny,
        widths,
        blends,
        cum_merc,
        seg_poly_backed,
    })
}

/// Preprojects all river main stems and secondary channels in parallel via Rayon.
pub fn preproject_river_lines(state: &WorldState) -> Vec<PreprojectedRiverLine> {
    let map_width_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let mut salt_lake_ids: FxHashSet<u32> = FxHashSet::default();
    for w in &state.waterbodies {
        if w.kind == WaterbodyKind::SaltwaterLake {
            salt_lake_ids.insert(w.id);
        }
    }
    let mouth_kind_for = |wid: i32| -> u8 {
        if wid < 1 { 0 } else if salt_lake_ids.contains(&(wid as u32)) { 2 } else { 1 }
    };

    let build_one = |r: &crate::core::River| -> Vec<PreprojectedRiverLine> {
        let poly_rings: Vec<YStripRing> = r
            .water_polygons
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .map(|p| YStripRing::from_f32_flat(&p.outer_ring[..]))
            .filter(|ys| !ys.is_empty())
            .collect();
        let mut items = Vec::with_capacity(1 + r.channels.as_deref().map_or(0, |c| c.len()));
        if let Some(main) = preproject_polyline(
            r.id, &r.coordinates[..],
            RiverVertexAttrs {
                discharges: &r.discharge_at_vertex[..],
                raw_widths: r.width_meters_at_vertex.as_deref().map(|a| &a[..]),
                raw_blends: r.mouth_blend_at_vertex.as_deref().map(|a| &a[..]),
            },
            mouth_kind_for(r.mouth_waterbody_id), &poly_rings, map_width_km,
        ) {
            items.push(main);
        }
        for (ci, ch) in r.channels.as_deref().unwrap_or(&[]).iter().enumerate() {
            if ch.kind == RiverChannelKind::Braid && !poly_rings.is_empty() {
                continue;
            }
            if let Some(sub) = preproject_polyline(
                r.id * 1000 + ci as u32 + 1, &ch.coordinates[..],
                RiverVertexAttrs {
                    discharges: &ch.discharge_at_vertex[..], raw_widths: Some(&ch.width_meters_at_vertex[..]),
                    raw_blends: ch.mouth_blend_at_vertex.as_deref().map(|a| &a[..]),
                },
                mouth_kind_for(ch.mouth_waterbody_id), &poly_rings, map_width_km,
            ) {
                items.push(sub);
            }
        }
        items
    };

    let per_river: Vec<Vec<PreprojectedRiverLine>> = state.rivers.par_iter().map(build_one).collect();

    let total: usize = per_river.iter().map(Vec::len).sum();
    let mut out = Vec::with_capacity(total);
    for v in per_river {
        out.extend(v);
    }
    out
}

/// The line style: by where the river ends (`mouth_kind` 0 land or sea, 1 lake, 2 salt lake) and
/// whether the run lies along the river's water polygon.
fn line_category(mouth_kind: u8, poly_backed: bool) -> f32 {
    let base = match mouth_kind {
        2 => 5.0,
        1 => 3.0,
        _ => 1.0,
    };
    base + f32::from(u8::from(poly_backed))
}

/// The point `t` of the way along segment `i` of `line` (which runs from `a` to `b` in tile units),
/// with its width and blend.
fn point_along(line: &PreprojectedRiverLine, i: usize, [a, b]: [[f64; 2]; 2], t: f64, dist_scale: f64) -> LinePt {
    let lerp = |p: f64, q: f64| p + (q - p) * t;
    LinePt {
        x: lerp(a[0], b[0]),
        y: lerp(a[1], b[1]),
        d: lerp(line.cum_merc[i], line.cum_merc[i + 1]) * dist_scale,
        a: lerp(line.widths[i] as f64, line.widths[i + 1] as f64),
        b: lerp(line.blends[i] as f64, line.blends[i + 1] as f64),
    }
}

/// The river line layer of tile `(z, x, y)`, packed for the renderer. A run ends where its river
/// leaves the tile or starts or stops running along the river's water polygon.
pub fn compile_river_lines_tile_binary(lines: &[PreprojectedRiverLine], z: u32, x: u32, y: u32) -> Vec<u8> {
    let mut mesh = LineMesh::with_capacity(4096 * 10, 8192);
    let frame = TileFrame::new(z, x, y);
    let dist_scale = frame.scale * TILE_EXTENT;
    let mut run = Vec::with_capacity(256);
    for line in lines.iter().filter(|l| frame.touches(RIVER_LINE_CLIP, [l.min_nx, l.min_ny], [l.max_nx, l.max_ny])) {
        let ends = |i: usize| [frame.to_tile([line.nx[i], line.ny[i]]), frame.to_tile([line.nx[i + 1], line.ny[i + 1]])];
        let backed = |i: usize| line.seg_poly_backed[i] != 0;
        let along = |i, seg, t| point_along(line, i, seg, t, dist_scale);
        cut_runs(line.nx.len() - 1, RIVER_LINE_CLIP, ends, backed, along, &mut run, |pts, backed| {
            mesh.push_run(pts, [line.id as f32, line_category(line.mouth_kind, backed)], 1.8);
        });
    }
    mesh.pack_binary()
}
