//! Interior coastline arc extraction and analytical river/estuary/delta mouth opening clipping,
//! mirroring `appendInteriorCoastlineArcs` (`group-rings-into-polygons.ts`) and `clipCoastlineMouths`.

use super::flat_clip_ring::FlatClipRing;
use super::voronoi_topo::Pt;
use crate::core::{GeoBounds, River, WaterbodyKind, WorldState};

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

struct MouthOpening {
    mid_lon: f64,
    mid_lat: f64,
    radius_m: f64,
    m_per_deg_lon: f64,
    min_lon: f64,
    max_lon: f64,
    min_lat: f64,
    max_lat: f64,
    coast_cat: u8,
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

fn clip_coastline_mouths(raw: Vec<StaticLineRaw>, rivers: &[River], planet_radius_m: f64) -> Vec<StaticLineRaw> {
    let m_per_deg_lat = (planet_radius_m * std::f64::consts::PI) / 180.0;
    let mut openings: Vec<MouthOpening> = Vec::new();
    let mut poly_masks: Vec<FlatClipRing<'_>> = Vec::new();

    let mut add_opening = |span: Option<[[f64; 2]; 2]>, mouth_wid: i32| {
        let Some([[lx, ly], [rx, ry]]) = span else { return };
        if mouth_wid < 0 {
            return;
        }
        let mid_lon = (lx + rx) * 0.5;
        let mid_lat = (ly + ry) * 0.5;
        let m_per_deg_lon = m_per_deg_lat * (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
        let half_span = ((rx - lx) * m_per_deg_lon).hypot((ry - ly) * m_per_deg_lat) * 0.5;
        let is_lake = mouth_wid >= 1;
        if half_span < if is_lake { 1.0 } else { 8.0 } {
            return;
        }
        let radius_m = (half_span * 1.06).max(if is_lake { 18.0 } else { 36.0 });
        let r_lat = radius_m / m_per_deg_lat;
        let r_lon = radius_m / m_per_deg_lon;
        openings.push(MouthOpening {
            mid_lon,
            mid_lat,
            radius_m,
            m_per_deg_lon,
            min_lon: mid_lon - r_lon,
            max_lon: mid_lon + r_lon,
            min_lat: mid_lat - r_lat,
            max_lat: mid_lat + r_lat,
            coast_cat: if is_lake { 2 } else { 1 },
        });
    };

    for r in rivers {
        add_opening(r.mouth_opening_span, r.mouth_waterbody_id);
        if let Some(src_wid) = r.source_lake_waterbody_id {
            if src_wid >= 1 {
                add_opening(r.source_opening_span, src_wid as i32);
            }
        }
        for ch in r.channels.as_deref().unwrap_or(&[]) {
            add_opening(ch.mouth_opening_span, ch.mouth_waterbody_id);
        }
        for poly in r.water_polygons.as_deref().unwrap_or(&[]) {
            if poly.outer_ring.len() < 6 {
                continue;
            }
            let coast_cat = if poly.mouth_target == 0 { 1 } else { 2 };
            if coast_cat == 1 {
                let max_b = poly.outer_mouth_blend.iter().copied().fold(0.0_f32, f32::max);
                if max_b < 0.25 {
                    continue;
                }
            }
            if let Some(idx) = FlatClipRing::new(&poly.outer_ring[..], coast_cat) {
                poly_masks.push(idx);
            }
        }
    }

    if openings.is_empty() && poly_masks.is_empty() {
        return raw;
    }

    let mut out = Vec::with_capacity(raw.len());
    let mut next_id = 1u32;
    let mut excluded: Vec<(f64, f64)> = Vec::new();
    for feat in raw {
        let coast_group = if feat.cat == 2.0 || feat.cat == 3.0 { 2u8 } else { 1u8 };
        if feat.pts.len() < 2 {
            continue;
        }
        let (mut min_lon, mut min_lat, mut max_lon, mut max_lat) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &[x, y] in &feat.pts {
            min_lon = min_lon.min(x);
            min_lat = min_lat.min(y);
            max_lon = max_lon.max(x);
            max_lat = max_lat.max(y);
        }
        let local_o: Vec<&MouthOpening> = openings
            .iter()
            .filter(|o| o.coast_cat == coast_group && !(o.max_lon < min_lon || o.min_lon > max_lon || o.max_lat < min_lat || o.min_lat > max_lat))
            .collect();
        let local_p: Vec<&FlatClipRing<'_>> = poly_masks
            .iter()
            .filter(|pm| pm.coast_cat == coast_group && !(pm.max_x < min_lon || pm.min_x > max_lon || pm.max_y < min_lat || pm.min_y > max_lat))
            .collect();
        if local_o.is_empty() && local_p.is_empty() {
            out.push(StaticLineRaw { fid: next_id as f32, ..feat });
            next_id += 1;
            continue;
        }
        let mut run: Vec<Pt> = Vec::new();
        let flush = |out: &mut Vec<StaticLineRaw>, run: &mut Vec<Pt>, next_id: &mut u32| {
            if run.len() >= 2 {
                out.push(StaticLineRaw {
                    fid: *next_id as f32,
                    cat: feat.cat,
                    scalar_a: feat.scalar_a,
                    scalar_b: feat.scalar_b,
                    pts: std::mem::take(run),
                });
                *next_id += 1;
            } else {
                run.clear();
            }
        };
        for w in feat.pts.windows(2) {
            let (a, b) = (w[0], w[1]);
            excluded.clear();
            let (s_min_x, s_max_x) = (a[0].min(b[0]), a[0].max(b[0]));
            let (s_min_y, s_max_y) = (a[1].min(b[1]), a[1].max(b[1]));
            for o in &local_o {
                if s_max_x < o.min_lon || s_min_x > o.max_lon || s_max_y < o.min_lat || s_min_y > o.max_lat {
                    continue;
                }
                let ax = (a[0] - o.mid_lon) * o.m_per_deg_lon;
                let ay = (a[1] - o.mid_lat) * m_per_deg_lat;
                let dx = (b[0] - a[0]) * o.m_per_deg_lon;
                let dy = (b[1] - a[1]) * m_per_deg_lat;
                let r2 = o.radius_m * o.radius_m;
                let qa = dx * dx + dy * dy;
                if qa < 1e-6 {
                    if ax * ax + ay * ay <= r2 {
                        excluded.push((0.0, 1.0));
                    }
                    continue;
                }
                let qb = 2.0 * (ax * dx + ay * dy);
                let qc = ax * ax + ay * ay - r2;
                let disc = qb * qb - 4.0 * qa * qc;
                if disc <= 0.0 {
                    continue;
                }
                let sq = disc.sqrt();
                let t0 = ((-qb - sq) / (2.0 * qa)).clamp(0.0, 1.0);
                let t1 = ((-qb + sq) / (2.0 * qa)).clamp(0.0, 1.0);
                if t1 - t0 > 1e-6 {
                    excluded.push((t0, t1));
                }
            }
            for pm in &local_p {
                if s_max_x < pm.min_x || s_min_x > pm.max_x || s_max_y < pm.min_y || s_min_y > pm.max_y {
                    continue;
                }
                pm.clip_segment(a[0], a[1], b[0], b[1], &mut excluded);
            }
            if excluded.is_empty() {
                if run.is_empty() {
                    run.push(a);
                }
                run.push(b);
                continue;
            }
            excluded.sort_unstable_by(|u, v| u.0.total_cmp(&v.0));
            let mut cursor = 0.0_f64;
            for &(e0, e1) in &excluded {
                if e0 > cursor + 1e-6 {
                    let p0 = [a[0] + (b[0] - a[0]) * cursor, a[1] + (b[1] - a[1]) * cursor];
                    let p1 = [a[0] + (b[0] - a[0]) * e0, a[1] + (b[1] - a[1]) * e0];
                    if run.is_empty() {
                        run.push(p0);
                    }
                    run.push(p1);
                }
                if e1 > cursor {
                    flush(&mut out, &mut run, &mut next_id);
                    cursor = e1;
                }
            }
            if cursor < 1.0 - 1e-6 {
                let p0 = [a[0] + (b[0] - a[0]) * cursor, a[1] + (b[1] - a[1]) * cursor];
                if run.is_empty() {
                    run.push(p0);
                }
                run.push(b);
            } else {
                flush(&mut out, &mut run, &mut next_id);
            }
        }
        flush(&mut out, &mut run, &mut next_id);
    }
    out
}
