//! Parallel Rust/WASM river water polygon pre-triangulation (`PreTriangulatedRiverPoly`),
//! mirroring `packages/tiles/src/river-water-triangulate.ts` bit-for-bit and running all
//! river polygons in parallel via Rayon.

use super::river_blend::{project_blend_linear, MercPt, OuterEdgeBuckets};
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::{RiverIslandKind, RiverWaterPolygon, WorldState};
use crate::earcut::earcut_2d;
#[cfg(feature = "parallel")]
use rayon::prelude::*;

pub struct PreTriPoly {
    pub river_id: u32,
    pub mouth_target: u8,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    pub water_tris: Vec<f64>,
    pub bar_tris: Vec<f64>,
}

fn signed_ring_area(pts: &[MercPt]) -> f64 {
    let n = pts.len();
    let mut area = 0.0;
    let mut j = n - 1;
    for i in 0..n {
        area += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
        j = i;
    }
    area * 0.5
}

#[inline]
fn tri_cross(a: MercPt, b: MercPt, c: MercPt) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

fn project_flat_to_mercator(flat: &[f32], blends: Option<&[f32]>) -> Vec<MercPt> {
    let raw_n = flat.len() >> 1;
    if raw_n < 3 {
        return Vec::new();
    }
    let mut n = raw_n;
    if n > 3
        && (flat[0] as f64 - flat[(n - 1) * 2] as f64).abs() < 1e-12
        && (flat[1] as f64 - flat[(n - 1) * 2 + 1] as f64).abs() < 1e-12
    {
        n -= 1;
    }
    let mut pts = Vec::with_capacity(n);
    for i in 0..n {
        let [nx, ny] = lon_lat_to_mercator_normalized(flat[i * 2] as f64, flat[i * 2 + 1] as f64);
        let b = blends
            .and_then(|bl| bl.get(i).copied())
            .map_or(0.0, |v| {
                let vf = v as f64;
                if vf.is_finite() { vf.clamp(0.0, 1.0) } else { 0.0 }
            });
        pts.push(MercPt { x: nx, y: ny, b });
    }
    pts
}

fn try_triangulate_station_strip(outer: &[MercPt]) -> Option<Vec<f64>> {
    let n = outer.len();
    if n < 4 || (n & 1) != 0 {
        return None;
    }
    let m = n >> 1;
    let poly_area = signed_ring_area(outer);
    if poly_area.abs() < 1e-20 {
        return None;
    }
    let orient = if poly_area > 0.0 { 1.0 } else { -1.0 };
    let mut max_diff = 0.0_f64;
    for i in 0..m {
        let d = (outer[i].b - outer[n - 1 - i].b).abs();
        if d > max_diff {
            max_diff = d;
        }
    }
    if max_diff > 0.35 {
        return None;
    }
    let mut tris = Vec::with_capacity((m - 1) * 2 * 9);
    let mut sum_tri_area = 0.0;
    let mut push_tri = |a: MercPt, b: MercPt, c: MercPt| {
        tris.extend_from_slice(&[a.x, a.y, a.b, b.x, b.y, b.b, c.x, c.y, c.b]);
    };
    for i in 0..m - 1 {
        let l0 = outer[i];
        let l1 = outer[i + 1];
        let r1 = outer[n - 2 - i];
        let r0 = outer[n - 1 - i];
        let a1 = tri_cross(l0, l1, r1) * orient;
        let a2 = tri_cross(l0, r1, r0) * orient;
        let ok_a = a1 >= -1e-20 && a2 >= -1e-20 && a1 + a2 > 1e-22;
        let b1 = tri_cross(l0, l1, r0) * orient;
        let b2 = tri_cross(l1, r1, r0) * orient;
        let ok_b = b1 >= -1e-20 && b2 >= -1e-20 && b1 + b2 > 1e-22;
        if !ok_a && !ok_b {
            return None;
        }
        let use_a = if ok_a && ok_b {
            let da2 = (l0.x - r1.x) * (l0.x - r1.x) + (l0.y - r1.y) * (l0.y - r1.y);
            let db2 = (l1.x - r0.x) * (l1.x - r0.x) + (l1.y - r0.y) * (l1.y - r0.y);
            da2 <= db2
        } else {
            ok_a
        };
        if use_a {
            push_tri(l0, l1, r1);
            push_tri(l0, r1, r0);
            sum_tri_area += 0.5 * (a1 + a2);
        } else {
            push_tri(l0, l1, r0);
            push_tri(l1, r1, r0);
            sum_tri_area += 0.5 * (b1 + b2);
        }
    }
    if (sum_tri_area - poly_area.abs()).abs() > poly_area.abs() * 0.05 + 1e-14 {
        return None;
    }
    Some(tris)
}

fn triangulate_with_earcut(outer: &[MercPt], holes: &[Vec<MercPt>]) -> Vec<f64> {
    let total_pts: usize = outer.len() + holes.iter().map(|h| h.len()).sum::<usize>();
    let mut flat_xy = Vec::with_capacity(total_pts * 2);
    let mut blends = Vec::with_capacity(total_pts);
    let mut hole_starts: Vec<u32> = Vec::with_capacity(holes.len());
    for p in outer {
        flat_xy.push(p.x);
        flat_xy.push(p.y);
        blends.push(p.b);
    }
    for hole in holes {
        if hole.len() < 3 {
            continue;
        }
        hole_starts.push((flat_xy.len() >> 1) as u32);
        for p in hole {
            flat_xy.push(p.x);
            flat_xy.push(p.y);
            blends.push(p.b);
        }
    }
    let indices = earcut_2d(&flat_xy, &hole_starts);
    if indices.is_empty() {
        return Vec::new();
    }
    let mut tris = Vec::with_capacity((indices.len() / 3) * 9);
    for tri in indices.chunks_exact(3) {
        let (i0, i1, i2) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
        tris.extend_from_slice(&[
            flat_xy[i0 * 2], flat_xy[i0 * 2 + 1], blends[i0],
            flat_xy[i1 * 2], flat_xy[i1 * 2 + 1], blends[i1],
            flat_xy[i2 * 2], flat_xy[i2 * 2 + 1], blends[i2],
        ]);
    }
    tris
}

fn pre_triangulate_single(river_id: u32, poly: &RiverWaterPolygon) -> Option<PreTriPoly> {
    let outer = project_flat_to_mercator(&poly.outer_ring, Some(&poly.outer_mouth_blend));
    if outer.len() < 3 {
        return None;
    }
    let (mut min_nx, mut min_ny, mut max_nx, mut max_ny) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for p in &outer {
        if p.x < min_nx { min_nx = p.x; }
        if p.y < min_ny { min_ny = p.y; }
        if p.x > max_nx { max_nx = p.x; }
        if p.y > max_ny { max_ny = p.y; }
    }
    let mut holes: Vec<Vec<MercPt>> = Vec::with_capacity(poly.islands.len());
    let mut bar_tris: Vec<f64> = Vec::new();
    let buckets = if !poly.islands.is_empty() && outer.len() > 48 {
        Some(OuterEdgeBuckets::build(&outer, min_ny, max_ny))
    } else {
        None
    };
    for (ii, isl) in poly.islands.iter().enumerate() {
        let mut isl_pts = project_flat_to_mercator(isl, None);
        if isl_pts.len() < 3 {
            continue;
        }
        for pt in &mut isl_pts {
            pt.b = buckets
                .as_ref()
                .and_then(|b| b.project_blend(&outer, pt.x, pt.y))
                .unwrap_or_else(|| project_blend_linear(&outer, pt.x, pt.y));
        }
        let kind = poly.island_kinds.get(ii).copied().unwrap_or(RiverIslandKind::Alluvial);
        if kind == RiverIslandKind::GravelBar {
            let mut flat_bar = Vec::with_capacity(isl_pts.len() * 2);
            for p in isl_pts.iter().rev() {
                flat_bar.push(p.x);
                flat_bar.push(p.y);
            }
            let b_idx = earcut_2d(&flat_bar, &[]);
            for tri in b_idx.chunks_exact(3) {
                let (i0, i1, i2) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
                bar_tris.extend_from_slice(&[
                    flat_bar[i0 * 2], flat_bar[i0 * 2 + 1],
                    flat_bar[i1 * 2], flat_bar[i1 * 2 + 1],
                    flat_bar[i2 * 2], flat_bar[i2 * 2 + 1],
                ]);
            }
        }
        holes.push(isl_pts);
    }
    let water_tris = if holes.is_empty() {
        try_triangulate_station_strip(&outer).unwrap_or_else(|| triangulate_with_earcut(&outer, &[]))
    } else {
        triangulate_with_earcut(&outer, &holes)
    };
    if water_tris.is_empty() {
        return None;
    }
    Some(PreTriPoly {
        river_id,
        mouth_target: poly.mouth_target,
        min_nx,
        min_ny,
        max_nx,
        max_ny,
        water_tris,
        bar_tris,
    })
}

/// Pre-triangulates all river water polygons in `state` in parallel.
pub fn pre_triangulate_rivers(state: &WorldState) -> Vec<PreTriPoly> {
    let mut jobs: Vec<(u32, &RiverWaterPolygon)> = Vec::new();
    for river in &state.rivers {
        let Some(ref polys) = river.water_polygons else { continue };
        for poly in polys {
            jobs.push((river.id, poly));
        }
    }
    #[cfg(feature = "parallel")]
    {
        jobs.par_iter()
            .filter_map(|&(river_id, poly)| pre_triangulate_single(river_id, poly))
            .collect()
    }
    #[cfg(not(feature = "parallel"))]
    {
        jobs.iter()
            .filter_map(|&(river_id, poly)| pre_triangulate_single(river_id, poly))
            .collect()
    }
}

/// Pre-triangulates all river water polygons in `state` in parallel and packs them into an
/// 8-byte-aligned little-endian binary buffer for zero-copy JS decoding.
pub fn pre_triangulate_rivers_binary(state: &WorldState) -> Vec<u8> {
    let results = pre_triangulate_rivers(state);

    let total_bytes: usize = 8
        + results
            .iter()
            .map(|p| 48 + (p.water_tris.len() + p.bar_tris.len()) * 8)
            .sum::<usize>();
    let mut out = Vec::with_capacity(total_bytes);
    out.extend_from_slice(&(results.len() as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    for p in &results {
        out.extend_from_slice(&p.river_id.to_le_bytes());
        out.extend_from_slice(&(p.mouth_target as u32).to_le_bytes());
        out.extend_from_slice(&(p.water_tris.len() as u32).to_le_bytes());
        out.extend_from_slice(&(p.bar_tris.len() as u32).to_le_bytes());
        out.extend_from_slice(&p.min_nx.to_le_bytes());
        out.extend_from_slice(&p.min_ny.to_le_bytes());
        out.extend_from_slice(&p.max_nx.to_le_bytes());
        out.extend_from_slice(&p.max_ny.to_le_bytes());
        for &v in &p.water_tris {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &p.bar_tris {
            out.extend_from_slice(&v.to_le_bytes());
        }
    }
    out
}
