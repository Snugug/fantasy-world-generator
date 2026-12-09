//! Port of packages/generator/src/city/wards-and-blocks/build-realized-urban-pad.ts.

use super::seeds::plain_ground_area;
use crate::core::{
    dequantize_city_meters, encode_meter_ring, ArchitecturalStyle, CityBuildingFootprint, CityBuildingKind, CityGroundArea,
    CityGroundKind, CityLandmarkFeature, CityStreetTier, Prng,
};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, inset_poly, regular_poly, Pt};
use crate::gen::city::palimpsest::style_index_of;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use fmg_js::math;
use std::f64::consts::PI;

const N: usize = 48;

/// The state `recordSample` closes over.
struct PadSamples {
    cx: f64,
    cy: f64,
    two_pi: f64,
    raw_r: [f64; N],
    bldg_floor_r: [f64; N],
}

impl PadSamples {
    fn record_sample(&mut self, x: f64, y: f64, pad_m: f64, spread_neighbors: bool, is_floor: bool) {
        let dx = x - self.cx;
        let dy = y - self.cy;
        let r = math::hypot2(dx, dy);
        if r < 1.0 {
            return;
        }
        let mut a = math::atan2(dy, dx);
        if a < 0.0 {
            a += self.two_pi;
        }
        let f = (a / self.two_pi) * N as f64;
        // A NaN sector index reads and writes a non-index property in JS: no effect at all.
        if f.is_nan() {
            return;
        }
        let k = (f.floor() as usize) % N;
        let target = r + pad_m;
        if target > self.raw_r[k] {
            self.raw_r[k] = target;
        }
        if is_floor {
            let fl = r + 14.0;
            if fl > self.bldg_floor_r[k] {
                self.bldg_floor_r[k] = fl;
            }
            // Also guard the nearest neighboring sector center so chord interpolation never clips a building
            let frac = f - f.floor();
            let adj = if frac < 0.5 { (k + N - 1) % N } else { (k + 1) % N };
            if fl > self.bldg_floor_r[adj] {
                self.bldg_floor_r[adj] = fl;
            }
        }
        if spread_neighbors {
            let side_target = r + pad_m * 0.72;
            let prev = (k + N - 1) % N;
            let next = (k + 1) % N;
            if side_target > self.raw_r[prev] {
                self.raw_r[prev] = side_target;
            }
            if side_target > self.raw_r[next] {
                self.raw_r[next] = side_target;
            }
        }
    }
}

/// Builds a smooth, dry-land-clamped `urban-pad` polygon tightly wrapping the city's actual
/// realized built-up footprint (placed buildings — including outer-ring cottages — plus core
/// streets, walls, and in-town landmarks). Avoids both concave harbor-lobe "belt pinches" inside
/// the outer ring and giant empty countryside blobs along distant harbor or highway approaches.
pub fn build_realized_urban_pad(
    ctx: &CitySiteContext,
    streets: &StreetNetworkResult,
    walls_water: &WallsAndWaterResult,
    landmarks: &[CityLandmarkFeature],
    buildings: &[CityBuildingFootprint],
) -> Option<Vec<Pt>> {
    let [cx, cy] = ctx.center;
    let two_pi = PI * 2.0;
    let mut s = PadSamples { cx, cy, two_pi, raw_r: [0.0; N], bldg_floor_r: [0.0; N] };

    // 1. All placed buildings (covers interior blocks AND buildings just outside the outer ring)
    let mut bldg_radii: Vec<f64> = Vec::with_capacity(buildings.len());
    for b in buildings {
        let ring = &b.ring;
        let vc = ring.len() >> 1;
        if vc == 0 {
            continue;
        }
        let mut sx = 0.0;
        let mut sy = 0.0;
        let mut j = 0;
        while j < ring.len() {
            let vx = dequantize_city_meters(ring[j] as f64);
            // `ring[j + 1]` of an odd-length ring is undefined: NaN.
            let vy = ring.get(j + 1).map_or(f64::NAN, |&v| dequantize_city_meters(v as f64));
            sx += vx;
            sy += vy;
            s.record_sample(vx, vy, 26.0, true, true);
            j += 2;
        }
        bldg_radii.push(math::hypot2(sx / vc as f64 - cx, sy / vc as f64 - cy));
    }

    fmg_js::sort::v8_sort_copy(&mut bldg_radii, |a, b| a - b);
    let p90_bldg_r = if !bldg_radii.is_empty() {
        bldg_radii[(bldg_radii.len() - 1).min((bldg_radii.len() as f64 * 0.9).floor() as usize)]
    } else {
        0.0
    };
    let max_bldg_r = if !bldg_radii.is_empty() { bldg_radii[bldg_radii.len() - 1] } else { 0.0 };
    let core_arterial_cap = fmg_js::max(p90_bldg_r + 28.0, fmg_js::min(ctx.base_radius_m * 0.72, max_bldg_r + 12.0));

    // 2. City walls (always part of the core urban perimeter)
    for wall in &walls_water.walls {
        let coords = &wall.coords;
        let mut j = 0;
        while j + 1 < coords.len() {
            s.record_sample(
                dequantize_city_meters(coords[j] as f64),
                dequantize_city_meters(coords[j + 1] as f64),
                20.0,
                true,
                true,
            );
            j += 2;
        }
    }

    // 3. Urban core streets (secondary, alley, canopy-walk, plus arterial/causeway strictly inside the
    //    urban core — excluding long external regional gate highways & distant harbor approach roads!)
    for line in &streets.raw_lines {
        if line.tier == CityStreetTier::Subterranean || line.tier == CityStreetTier::RailSpur || line.tier == CityStreetTier::Bridge
        {
            continue;
        }
        let is_interior_grid =
            line.tier == CityStreetTier::Secondary || line.tier == CityStreetTier::Alley || line.tier == CityStreetTier::CanopyWalk;
        for pt in &line.pts {
            let r = math::hypot2(pt[0] - cx, pt[1] - cy);
            if is_interior_grid || r <= core_arterial_cap {
                s.record_sample(pt[0], pt[1], 18.0, false, true);
            }
        }
    }

    // 4. In-town landmarks (skip distant isolated waterfront harbors far out in empty countryside)
    let landmark_cap = fmg_js::max(max_bldg_r + 36.0, core_arterial_cap + 30.0);
    for lm in landmarks {
        let dist = math::hypot2(lm.centroid[0] - cx, lm.centroid[1] - cy);
        if dist > landmark_cap {
            continue;
        }
        let [min_x, min_y, max_x, max_y] = lm.bounds_meters;
        s.record_sample(min_x, min_y, 22.0, true, true);
        s.record_sample(max_x, min_y, 22.0, true, true);
        s.record_sample(max_x, max_y, 22.0, true, true);
        s.record_sample(min_x, max_y, 22.0, true, true);
    }

    let PadSamples { mut raw_r, bldg_floor_r, .. } = s;

    // Fill any empty angular sector by interpolating across neighboring populated sectors
    let mut populated_count = 0;
    for k in 0..N {
        if raw_r[k] > 0.0 {
            populated_count += 1;
        }
    }
    if populated_count < 4 {
        return ensure_closed_unique_ring(&inset_poly(&ctx.dry_envelope, 0.84, Some(ctx.center)), 40.0);
    }
    if populated_count < N {
        let mut filled = raw_r;
        for k in 0..N {
            if filled[k] > 0.0 {
                continue;
            }
            let mut prev_step = 1;
            while prev_step < N && raw_r[(k + N - prev_step) % N] <= 0.0 {
                prev_step += 1;
            }
            let mut next_step = 1;
            while next_step < N && raw_r[(k + next_step) % N] <= 0.0 {
                next_step += 1;
            }
            let r_prev = raw_r[(k + N - prev_step) % N];
            let r_next = raw_r[(k + next_step) % N];
            let t = prev_step as f64 / (prev_step + next_step) as f64;
            filled[k] = r_prev * (1.0 - t) + r_next * t;
        }
        raw_r = filled;
    }

    // 3 circular Gaussian smoothing passes while preserving the outward building/street floor
    let mut cur = raw_r;
    let mut next_arr = [0.0f64; N];
    for _pass in 0..3 {
        for k in 0..N {
            let sm = cur[(k + N - 1) % N] * 0.25 + cur[k] * 0.5 + cur[(k + 1) % N] * 0.25;
            next_arr[k] = fmg_js::max(sm, bldg_floor_r[k]);
        }
        std::mem::swap(&mut cur, &mut next_arr);
    }

    // Build final polygon vertices and clamp strictly onto dry land (never bleeding into ocean/lakes)
    let mut poly: Vec<Pt> = Vec::with_capacity(N);
    for k in 0..N {
        let a = ((k as f64 + 0.5) / N as f64) * two_pi;
        let ux = math::cos(a);
        let uy = math::sin(a);
        let mut r = cur[k];
        if ctx.has_ocean_or_lake_water && ctx.is_in_ocean_or_lake(cx + ux * r, cy + uy * r) {
            let mut lo = 0.0;
            let mut hi = r;
            for _step in 0..10 {
                let mid = (lo + hi) * 0.5;
                if ctx.is_in_ocean_or_lake(cx + ux * mid, cy + uy * mid) {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            r = fmg_js::max(12.0, lo - 4.0);
        }
        poly.push([cx + ux * r, cy + uy * r]);
    }

    ensure_closed_unique_ring(&poly, 40.0)
}

fn sylvan_canopy_style_index() -> u32 {
    style_index_of(ArchitecturalStyle::SylvanCanopy)
}

fn living_flora_style_index() -> u32 {
    style_index_of(ArchitecturalStyle::LivingFlora)
}

fn is_covered(existing_centers: &[[f64; 3]], x: f64, y: f64, min_gap_m: f64) -> bool {
    for e in existing_centers {
        let dx = x - e[0];
        let dy = y - e[1];
        let thresh = fmg_js::max(min_gap_m, e[2] * 0.72);
        if dx * dx + dy * dy <= thresh * thresh {
            return true;
        }
    }
    false
}

/// Anchors organic `canopy-zone` tree crowns directly underneath placed `canopy-deck` / `flora-pod`
/// buildings and sylvan/flora landmarks when no canopy crown already covers that cluster.
/// Ensures syncretic, foreign-quarter, and outer-ward arboreal architecture visibly sits within
/// lush canopy crowns instead of floating bare on a rectilinear street grid.
pub fn append_arboreal_canopy_crowns(
    ctx: &CitySiteContext,
    ground_areas: &mut Vec<CityGroundArea>,
    buildings: &[CityBuildingFootprint],
    landmarks: &[CityLandmarkFeature],
    rng: &mut Prng,
) {
    let sylvan_idx = sylvan_canopy_style_index();
    let flora_idx = living_flora_style_index();
    let mut existing_centers: Vec<[f64; 3]> = Vec::new();
    let mut max_id = 1;
    for g in ground_areas.iter() {
        if g.id > max_id {
            max_id = g.id;
        }
        if g.kind != CityGroundKind::CanopyZone {
            continue;
        }
        let ring = &g.ring;
        let vc = ring.len() >> 1;
        if vc < 3 {
            continue;
        }
        let mut sx = 0.0;
        let mut sy = 0.0;
        let mut max_r2 = 0.0;
        let mut j = 0;
        while j < ring.len() {
            sx += dequantize_city_meters(ring[j] as f64);
            sy += ring.get(j + 1).map_or(f64::NAN, |&v| dequantize_city_meters(v as f64));
            j += 2;
        }
        let cx = sx / vc as f64;
        let cy = sy / vc as f64;
        let mut j = 0;
        while j < ring.len() {
            let dx = dequantize_city_meters(ring[j] as f64) - cx;
            let dy = ring.get(j + 1).map_or(f64::NAN, |&v| dequantize_city_meters(v as f64)) - cy;
            if dx * dx + dy * dy > max_r2 {
                max_r2 = dx * dx + dy * dy;
            }
            j += 2;
        }
        existing_centers.push([cx, cy, f64::sqrt(max_r2)]);
    }

    let mut next_id = max_id + 1;

    for lm in landmarks {
        let s_idx = lm.style_index.unwrap_or(ctx.style_index);
        if s_idx != sylvan_idx && s_idx != flora_idx {
            continue;
        }
        let [cx, cy] = lm.centroid;
        if !ctx.is_dry(cx, cy, 0.0) || is_covered(&existing_centers, cx, cy, 24.0) {
            continue;
        }
        let [x0, y0, x1, y1] = lm.bounds_meters;
        let crown_r = fmg_js::max(24.0, fmg_js::min(48.0, math::hypot2(x1 - x0, y1 - y0) * 0.58 + rng.range(4.0, 10.0)));
        let rot = rng.range(0.0, 1.0);
        ground_areas.push(plain_ground_area(
            next_id,
            CityGroundKind::CanopyZone,
            lm.ward_id.clone(),
            encode_meter_ring(&regular_poly(12.0, crown_r, rot, cx, cy)),
            3,
            10,
            Some(s_idx),
        ));
        next_id += 1;
        existing_centers.push([cx, cy, crown_r]);
    }

    for b in buildings {
        if b.kind != CityBuildingKind::CanopyDeck && b.kind != CityBuildingKind::FloraPod {
            continue;
        }
        let vc = b.ring.len() >> 1;
        if vc < 3 {
            continue;
        }
        let mut sx = 0.0;
        let mut sy = 0.0;
        let mut j = 0;
        while j < b.ring.len() {
            sx += dequantize_city_meters(b.ring[j] as f64);
            sy += b.ring.get(j + 1).map_or(f64::NAN, |&v| dequantize_city_meters(v as f64));
            j += 2;
        }
        let cx = sx / vc as f64;
        let cy = sy / vc as f64;
        if !ctx.is_dry(cx, cy, 0.0) || is_covered(&existing_centers, cx, cy, 26.0) {
            continue;
        }
        let crown_r = rng.range(22.0, 36.0);
        let s_idx = b.style_index.unwrap_or(if b.kind == CityBuildingKind::FloraPod { flora_idx } else { sylvan_idx });
        let rot = rng.range(0.0, 1.0);
        ground_areas.push(plain_ground_area(
            next_id,
            CityGroundKind::CanopyZone,
            b.ward_id.clone(),
            encode_meter_ring(&regular_poly(12.0, crown_r, rot, cx, cy)),
            3,
            10,
            Some(s_idx),
        ));
        next_id += 1;
        existing_centers.push([cx, cy, crown_r]);
    }
}
