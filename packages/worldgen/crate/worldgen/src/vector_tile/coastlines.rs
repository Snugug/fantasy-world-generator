//! Interior coastline arc extraction (no coast drawn along the map edge) and analytical
//! river/estuary/delta mouth opening clipping.

use super::coastline_mouths::clip_coastline_mouths;
use super::voronoi_topo::Pt;
use crate::core::{GeoBounds, WaterbodyKind, WorldState};

pub struct StaticLineRaw {
    pub fid: f32,
    pub cat: f32,
    pub scalar_a: f32,
    pub scalar_b: f32,
    pub pts: Vec<Pt>,
}

#[inline]
fn on_same_bound_edge(p0: Pt, p1: Pt, b: &GeoBounds, eps_lon: f64, eps_lat: f64) -> bool {
    ((p0[0] - b.min_lon).abs() <= eps_lon && (p1[0] - b.min_lon).abs() <= eps_lon)
        || ((p0[0] - b.max_lon).abs() <= eps_lon && (p1[0] - b.max_lon).abs() <= eps_lon)
        || ((p0[1] - b.min_lat).abs() <= eps_lat && (p1[1] - b.min_lat).abs() <= eps_lat)
        || ((p0[1] - b.max_lat).abs() <= eps_lat && (p1[1] - b.max_lat).abs() <= eps_lat)
}

pub fn append_interior_coastline_arcs(
    ring: &[Pt],
    bounds: &GeoBounds,
    eps_lon: f64,
    eps_lat: f64,
    category: f32,
    scalar_b: f32,
    out: &mut Vec<StaticLineRaw>,
) {
    let mut m = ring.len();
    if m < 2 {
        return;
    }
    if (ring[0][0] - ring[m - 1][0]).abs() <= 1e-12 && (ring[0][1] - ring[m - 1][1]).abs() <= 1e-12 {
        m -= 1;
    }
    if m < 2 {
        return;
    }
    let mut is_bound = vec![0u8; m];
    let mut has_bound = false;
    let mut has_interior = false;
    for i in 0..m {
        if on_same_bound_edge(ring[i], ring[(i + 1) % m], bounds, eps_lon, eps_lat) {
            is_bound[i] = 1;
            has_bound = true;
        } else {
            has_interior = true;
        }
    }
    if !has_interior {
        return;
    }
    if !has_bound {
        let mut closed = Vec::with_capacity(m + 1);
        closed.extend_from_slice(&ring[..m]);
        closed.push(ring[0]);
        out.push(StaticLineRaw { fid: (out.len() + 1) as f32, cat: category, scalar_a: 1.0, scalar_b, pts: closed });
        return;
    }
    let start_idx = is_bound.iter().position(|&b| b == 1).unwrap_or(0);
    let mut offset = 0usize;
    while offset < m {
        let idx = (start_idx + offset) % m;
        if is_bound[idx] == 1 {
            offset += 1;
            continue;
        }
        let mut arc = vec![ring[idx]];
        while offset < m && is_bound[(start_idx + offset) % m] == 0 {
            arc.push(ring[(start_idx + offset + 1) % m]);
            offset += 1;
        }
        if arc.len() >= 2 {
            out.push(StaticLineRaw { fid: (out.len() + 1) as f32, cat: category, scalar_a: 1.0, scalar_b, pts: arc });
        }
    }
}

pub fn build_clipped_coastlines(state: &WorldState) -> Vec<StaticLineRaw> {
    let bounds = &state.meta.bounds;
    let eps_lon = ((bounds.max_lon - bounds.min_lon) * 1e-4).max(1e-5);
    let eps_lat = ((bounds.max_lat - bounds.min_lat) * 1e-4).max(1e-5);
    let mut raw: Vec<StaticLineRaw> = Vec::new();
    for ring in &state.landmass_polygons {
        append_interior_coastline_arcs(ring, bounds, eps_lon, eps_lat, 1.0, 0.0, &mut raw);
    }
    for w in &state.waterbodies {
        if w.kind == WaterbodyKind::Ocean {
            continue;
        }
        let is_salt = w.kind == WaterbodyKind::SaltwaterLake;
        let (cat, sal) = if is_salt { (3.0, 1.0) } else { (2.0, 0.0) };
        for ring in &w.polygon_rings {
            append_interior_coastline_arcs(ring, bounds, eps_lon, eps_lat, cat, sal, &mut raw);
        }
    }
    clip_coastline_mouths(raw, &state.rivers, state.meta.planet_radius_meters)
}
