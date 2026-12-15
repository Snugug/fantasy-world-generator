//! Port of packages/generator/src/city/walls-and-water/build-wall-circuit-ring.ts.
//!
//! INTERFACE SETTLED BY THE CITY LEAD: `WaterAreaMask` and `WallsAndWaterResult`.

use crate::core::{
    encode_meter_polyline, ArchitecturalStyle, CityFortNode, CityWallSegment, CityWaterArea, CityWaterKind, CityWaterLine, Prng,
};
use crate::gen::city::geom_helpers::{inset_poly, rect_poly, regular_poly, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::{CityStyleProfile, WallShape};
use fmg_js::math;
use std::f64::consts::PI;

#[derive(Clone, Debug, PartialEq)]
pub struct WaterAreaMask {
    pub ring: Vec<Pt>,
    pub hole: Option<Vec<Pt>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WallsAndWaterResult {
    pub walls: Vec<CityWallSegment>,
    pub fort_nodes: Vec<CityFortNode>,
    pub water_areas: Vec<CityWaterArea>,
    pub water_lines: Vec<CityWaterLine>,
    pub wall_radii: Vec<f64>,
    pub water_area_rings: Vec<WaterAreaMask>,
}

/// `ALWAYS_UNWALLED_STYLES.has(style)`.
pub fn always_unwalled_styles_has(style: ArchitecturalStyle) -> bool {
    matches!(
        style,
        ArchitecturalStyle::Maya
            | ArchitecturalStyle::Polynesian
            | ArchitecturalStyle::HillsideBurrow
            | ArchitecturalStyle::SylvanCanopy
            | ArchitecturalStyle::NagaAmphibious
    )
}

fn subdivide_ring_edges(ring: &[Pt], segs_per_edge: usize) -> Vec<Pt> {
    let n = ring.len();
    if n < 3 || segs_per_edge <= 1 {
        return ring.to_vec();
    }
    let mut out = Vec::with_capacity(n * segs_per_edge);
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        for s in 0..segs_per_edge {
            let t = s as f64 / segs_per_edge as f64;
            out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
    }
    out
}

/// Pulls wall ring vertices that fall into ocean/lake/river water or onto a forbidden bank cleanly
/// radially inward toward `ctx.center` onto dry `is_on_allowed_bank` land so walled peninsula and
/// coastal capitals (`Valentia` class) ALWAYS realize continuous landward wall circuits!
fn clamp_wall_ring_to_dry_bank(ctx: &CitySiteContext, pts: Vec<Pt>) -> Vec<Pt> {
    if ctx.all_dry && !ctx.is_single_bank_estuary() {
        return pts;
    }
    let [cx, cy] = ctx.center;
    let blocked = |x: f64, y: f64| -> bool {
        ctx.is_in_ocean_or_lake(x, y) || ctx.is_in_river(x, y, 10.0) || !ctx.is_on_allowed_bank(x, y)
    };
    pts.into_iter()
        .map(|[vx, vy]| {
            if !blocked(vx, vy) {
                return [vx, vy];
            }
            let mut lo = 0.06;
            let mut hi = 1.0;
            for _ in 0..10 {
                let mid = (lo + hi) * 0.5;
                let px = cx + (vx - cx) * mid;
                let py = cy + (vy - cy) * mid;
                if blocked(px, py) {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            let pull = lo * 0.94;
            let cand = [cx + (vx - cx) * pull, cy + (vy - cy) * pull];
            if !blocked(cand[0], cand[1]) {
                cand
            } else {
                [cx + (vx - cx) * lo, cy + (vy - cy) * lo]
            }
        })
        .collect()
}

pub fn build_wall_circuit_ring(ctx: &CitySiteContext, profile: &CityStyleProfile, radius_scale: f64, rng: &mut Prng) -> Vec<Pt> {
    let center = ctx.center;
    let base_radius_m = ctx.base_radius_m;
    let primary_axis_rad = ctx.primary_axis_rad;
    let dry_envelope = &ctx.dry_envelope;
    let [cx, cy] = center;
    let r = base_radius_m * radius_scale;

    if profile.wall_shape == WallShape::Rect {
        // Place outer rectangular walls cleanly outside the `EastAsian` / `CardinalWardGrid`
        // perimeter boulevard (`0.72 * base_r` x `0.64 * base_r`) so road clearance never erases them!
        let (w, h) = if radius_scale >= 0.70 {
            let hw = fmg_js::max(r * 0.94, base_radius_m * 0.72 + 26.0);
            let hh = fmg_js::max(r * 0.84, base_radius_m * 0.64 + 26.0);
            (hw * 2.0, hh * 2.0)
        } else {
            (r * 1.82, r * 1.62)
        };
        let base = rect_poly(w, h, primary_axis_rad, cx, cy);
        let ring = if ctx.all_dry && !ctx.is_single_bank_estuary() { base } else { subdivide_ring_edges(&base, 4) };
        return clamp_wall_ring_to_dry_bank(ctx, ring);
    }
    if profile.wall_shape == WallShape::Octagon {
        let base = regular_poly(8.0, r * 0.96, primary_axis_rad + PI / 8.0, cx, cy);
        let ring = if ctx.all_dry && !ctx.is_single_bank_estuary() { base } else { subdivide_ring_edges(&base, 2) };
        return clamp_wall_ring_to_dry_bank(ctx, ring);
    }
    if profile.wall_shape == WallShape::ConcentricCircle {
        let ring = regular_poly(20.0, r * 0.94, primary_axis_rad, cx, cy);
        return clamp_wall_ring_to_dry_bank(ctx, ring);
    }
    if profile.wall_shape == WallShape::Semicircle {
        // Trelleborg semicircular earthwork facing landward from the waterfront
        let shore_ang = ctx.water_bearing_rad.unwrap_or(primary_axis_rad - PI * 0.5);
        let mut pts: Vec<Pt> = Vec::with_capacity(15);
        let steps = 14;
        for i in 0..=steps {
            let a = shore_ang + PI * 0.45 + (i as f64 / steps as f64) * PI * 1.1;
            pts.push([cx + math::cos(a) * r * 0.92, cy + math::sin(a) * r * 0.92]);
        }
        return clamp_wall_ring_to_dry_bank(ctx, pts);
    }

    // Organic / polygon circuit hugging dryEnvelope scaled inward cleanly
    if dry_envelope.len() >= 6 {
        let scaled = inset_poly(dry_envelope, radius_scale, Some(center));
        let mut sampled: Vec<Pt> = Vec::with_capacity(17);
        let stride = 1.max(scaled.len() / 16);
        let mut i = 0;
        while i < scaled.len() {
            let p = scaled[i];
            let dx = p[0] - cx;
            let dy = p[1] - cy;
            let jit = 1.0 + rng.range(-0.04, 0.04);
            sampled.push([cx + dx * jit, cy + dy * jit]);
            i += stride;
        }
        if sampled.len() >= 6 {
            return clamp_wall_ring_to_dry_bank(ctx, sampled);
        }
    }
    clamp_wall_ring_to_dry_bank(ctx, regular_poly(12.0, r * 0.92, primary_axis_rad, cx, cy))
}

/// Smooths a closed circuit ring (Chaikin-style relaxation) and offsets it uniformly outward by
/// `dist_m` along averaged outward vertex normals so city moats have crisp, parallel masonry banks
/// instead of independently jittered jagged edges!
pub fn build_parallel_moat_rings(base_ring: &[Pt], dist_m: f64) -> Option<(Vec<Pt>, Vec<Pt>)> {
    let n = base_ring.len();
    if n < 4 {
        return None;
    }
    let mut inner = base_ring.to_vec();
    for _ in 0..2 {
        let prev = inner.clone();
        for i in 0..n {
            let a = prev[(i + n - 1) % n];
            let b = prev[i];
            let c = prev[(i + 1) % n];
            inner[i] = [0.20 * a[0] + 0.60 * b[0] + 0.20 * c[0], 0.20 * a[1] + 0.60 * b[1] + 0.20 * c[1]];
        }
    }
    let mut cx = 0.0;
    let mut cy = 0.0;
    for p in &inner {
        cx += p[0];
        cy += p[1];
    }
    cx /= n as f64;
    cy /= n as f64;

    let mut outer = Vec::with_capacity(n);
    for i in 0..n {
        let p_prev = inner[(i + n - 1) % n];
        let p_cur = inner[i];
        let p_next = inner[(i + 1) % n];
        let e1x = p_cur[0] - p_prev[0];
        let e1y = p_cur[1] - p_prev[1];
        let l1 = math::hypot2(e1x, e1y).max(1.0);
        let e2x = p_next[0] - p_cur[0];
        let e2y = p_next[1] - p_cur[1];
        let l2 = math::hypot2(e2x, e2y).max(1.0);
        let mut nx = -(e1y / l1 + e2y / l2);
        let mut ny = e1x / l1 + e2x / l2;
        let nl = math::hypot2(nx, ny);
        if nl < 1e-4 {
            let rx = p_cur[0] - cx;
            let ry = p_cur[1] - cy;
            let rl = math::hypot2(rx, ry).max(1.0);
            nx = rx / rl;
            ny = ry / rl;
        } else {
            nx /= nl;
            ny /= nl;
            if nx * (p_cur[0] - cx) + ny * (p_cur[1] - cy) < 0.0 {
                nx = -nx;
                ny = -ny;
            }
        }
        outer.push([p_cur[0] + nx * dist_m, p_cur[1] + ny * dist_m]);
    }
    Some((outer, inner))
}

/// Emits a Civic Spring Sanctuary (paved stone terrace, stone-curbed spring pool, and stone-lined
/// headwater canal carrying the emerging stream cleanly out through the city) whenever a river
/// source (`pts[0]`) lies inside the city footprint.
pub fn emit_city_spring_sanctuary(
    part: &mut super::is_near_road_or_rail_corridor::WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>,
    ctx: &CitySiteContext,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
) {
    let settlement = part.settlement;
    let cx = part.cx;
    let cy = part.cy;
    let base_radius_m = part.base_radius_m;
    let primary_axis_rad = part.primary_axis_rad;
    for rv in &ctx.state.rivers {
        if rv.coordinates.len() < 4 {
            continue;
        }
        let sx = (rv.coordinates[0] as f64 - settlement.lon) * m_per_deg_lon;
        let sy = (rv.coordinates[1] as f64 - settlement.lat) * m_per_deg_lat;
        if math::hypot2(sx - cx, sy - cy) <= base_radius_m * 1.05 && !ctx.is_in_ocean_or_lake(sx, sy) {
            let basin_r = fmg_js::min(32.0, fmg_js::max(20.0, base_radius_m * 0.052));
            let apron = regular_poly(12.0, basin_r + 16.0, primary_axis_rad, sx, sy);
            let pool = regular_poly(12.0, basin_r, primary_axis_rad, sx, sy);
            part.push_water_area(CityWaterKind::Quay, &apron, 9, Some(&pool));
            part.push_water_area(CityWaterKind::Pond, &pool, 8, None);
            let canal_pts = extract_city_spring_canal(
                &rv.coordinates,
                settlement.lon,
                settlement.lat,
                m_per_deg_lon,
                m_per_deg_lat,
                cx,
                cy,
                base_radius_m,
            );
            if canal_pts.len() >= 2 {
                part.water_lines.push(CityWaterLine {
                    id: part.water_line_id,
                    kind: CityWaterKind::Canal,
                    coords: encode_meter_polyline(&canal_pts),
                    width_meters: 14.0,
                    min_zoom: 9,
                });
                part.water_line_id += 1;
            }
            break;
        }
    }
}

/// Extracts the headwater stream polyline inside a city footprint starting at an in-city river
/// spring (`pts[0]`) so the city frames the emerging stream in a stone-lined civic canal channel
/// rather than letting a hairline stream slice unannounced through housing blocks!
pub fn extract_city_spring_canal(
    coords: &[f32],
    sett_lon: f64,
    sett_lat: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
    cx: f64,
    cy: f64,
    max_r: f64,
) -> Vec<Pt> {
    let vc = coords.len() >> 1;
    let mut out = Vec::new();
    for vi in 0..vc.min(16) {
        let px = (coords[vi * 2] as f64 - sett_lon) * m_per_deg_lon;
        let py = (coords[vi * 2 + 1] as f64 - sett_lat) * m_per_deg_lat;
        out.push([px, py]);
        if vi >= 1 && math::hypot2(px - cx, py - cy) > max_r * 1.15 {
            break;
        }
    }
    out
}
