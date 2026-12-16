//! Parallel Rust/WASM river water polygon pre-triangulation (`PreTriPoly`), running all river
//! polygons in parallel via Rayon.

use super::river_blend::{project_blend_linear, MercPt, OuterEdgeBuckets};
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::{RiverIslandKind, RiverWaterPolygon, WorldState};
use crate::polygon_fill::{fill_triangles, FillScratch};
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

/// Fill triangles of the water between `outer` and the island `holes`, as `[x, y, blend]` per corner.
fn triangulate_water(outer: &[MercPt], holes: &[Vec<MercPt>], scratch: &mut FillScratch) -> Vec<f64> {
    let rings = std::iter::once(outer).chain(holes.iter().map(Vec::as_slice).filter(|h| h.len() >= 3));
    let mut pts: Vec<MercPt> = Vec::with_capacity(outer.len() + holes.iter().map(Vec::len).sum::<usize>());
    let mut ring_starts = Vec::with_capacity(holes.len());
    for ring in rings {
        if !pts.is_empty() {
            ring_starts.push(pts.len());
        }
        pts.extend_from_slice(ring);
    }
    let xy: Vec<[f64; 2]> = pts.iter().map(|p| [p.x, p.y]).collect();
    fill_triangles(&xy, &ring_starts, scratch)
        .iter()
        .flat_map(|t| t.map(|i| pts[i as usize]))
        .flat_map(|p| [p.x, p.y, p.b])
        .collect()
}

/// Fill triangles of a gravel bar's ring, as `[x, y]` per corner.
fn triangulate_bar(ring: &[MercPt], scratch: &mut FillScratch) -> Vec<f64> {
    let xy: Vec<[f64; 2]> = ring.iter().map(|p| [p.x, p.y]).collect();
    fill_triangles(&xy, &[], scratch).iter().flat_map(|t| t.map(|i| xy[i as usize])).flatten().collect()
}

fn pre_triangulate_single(river_id: u32, poly: &RiverWaterPolygon, scratch: &mut FillScratch) -> Option<PreTriPoly> {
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
            bar_tris.extend(triangulate_bar(&isl_pts, scratch));
        }
        holes.push(isl_pts);
    }
    let water_tris = if holes.is_empty() {
        try_triangulate_station_strip(&outer).unwrap_or_else(|| triangulate_water(&outer, &[], scratch))
    } else {
        triangulate_water(&outer, &holes, scratch)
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
    jobs.par_iter()
        .map_init(FillScratch::default, |scratch, &(river_id, poly)| pre_triangulate_single(river_id, poly, scratch))
        .flatten()
        .collect()
}
