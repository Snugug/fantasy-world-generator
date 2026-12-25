//! Realized urban-pad ground polygon wrapping placed buildings, walls, core streets, and in-town landmarks.

use crate::core::{
    dequantize_city_meters, CityBuildingFootprint, CityLandmarkFeature, CityStreetTier,
};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, inset_poly, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use std::f64::consts::PI;

const N: usize = 48;

/// Angular radial envelope accumulator around the city center.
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
        let r = crate::math::len2(dx, dy);
        if r < 1.0 {
            return;
        }
        let mut a = f64::atan2(dy, dx);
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

    /// 1. All placed buildings (covers interior blocks AND buildings just outside the outer ring).
    ///    Returns each building's distance from the center, sorted.
    fn sample_buildings(&mut self, buildings: &[CityBuildingFootprint]) -> Vec<f64> {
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
                self.record_sample(vx, vy, 26.0, true, true);
                j += 2;
            }
            bldg_radii.push(crate::math::len2(sx / vc as f64 - self.cx, sy / vc as f64 - self.cy));
        }

        bldg_radii.sort_by(f64::total_cmp);
        bldg_radii
    }

    /// 2. City walls (always part of the core urban perimeter)
    fn sample_walls(&mut self, walls_water: &WallsAndWaterResult) {
        for wall in &walls_water.walls {
            let coords = &wall.coords;
            let mut j = 0;
            while j + 1 < coords.len() {
                self.record_sample(
                    dequantize_city_meters(coords[j] as f64),
                    dequantize_city_meters(coords[j + 1] as f64),
                    20.0,
                    true,
                    true,
                );
                j += 2;
            }
        }
    }

    /// 3. Urban core streets (secondary, alley, canopy-walk, plus arterial/causeway strictly inside the
    ///    urban core — excluding long external regional gate highways & distant harbor approach roads!)
    fn sample_core_streets(&mut self, streets: &StreetNetworkResult, core_arterial_cap: f64) {
        for line in &streets.raw_lines {
            if line.tier == CityStreetTier::Subterranean || line.tier == CityStreetTier::RailSpur || line.tier == CityStreetTier::Bridge
            {
                continue;
            }
            let is_interior_grid =
                line.tier == CityStreetTier::Secondary || line.tier == CityStreetTier::Alley || line.tier == CityStreetTier::CanopyWalk;
            for pt in &line.pts {
                let r = crate::math::len2(pt[0] - self.cx, pt[1] - self.cy);
                if is_interior_grid || r <= core_arterial_cap {
                    self.record_sample(pt[0], pt[1], 18.0, false, true);
                }
            }
        }
    }

    /// 4. In-town landmarks (skip distant isolated waterfront harbors far out in empty countryside)
    fn sample_landmarks(&mut self, landmarks: &[CityLandmarkFeature], landmark_cap: f64) {
        for lm in landmarks {
            let dist = crate::math::len2(lm.centroid[0] - self.cx, lm.centroid[1] - self.cy);
            if dist > landmark_cap {
                continue;
            }
            let [min_x, min_y, max_x, max_y] = lm.bounds_meters;
            self.record_sample(min_x, min_y, 22.0, true, true);
            self.record_sample(max_x, min_y, 22.0, true, true);
            self.record_sample(max_x, max_y, 22.0, true, true);
            self.record_sample(min_x, max_y, 22.0, true, true);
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
    let bldg_radii = s.sample_buildings(buildings);

    let p90_bldg_r = if !bldg_radii.is_empty() {
        bldg_radii[(bldg_radii.len() - 1).min((bldg_radii.len() as f64 * 0.9).floor() as usize)]
    } else {
        0.0
    };
    let max_bldg_r = if !bldg_radii.is_empty() { bldg_radii[bldg_radii.len() - 1] } else { 0.0 };
    let core_arterial_cap = f64::max(p90_bldg_r + 28.0, f64::min(ctx.base_radius_m * 0.72, max_bldg_r + 12.0));

    s.sample_walls(walls_water);
    s.sample_core_streets(streets, core_arterial_cap);
    s.sample_landmarks(landmarks, f64::max(max_bldg_r + 36.0, core_arterial_cap + 30.0));

    let PadSamples { mut raw_r, bldg_floor_r, .. } = s;

    // Fill any empty angular sector by interpolating across neighboring populated sectors
    let mut populated_count = 0;
    for &r in raw_r.iter().take(N) {
        if r > 0.0 {
            populated_count += 1;
        }
    }
    if populated_count < 4 {
        return ensure_closed_unique_ring(&inset_poly(&ctx.dry_envelope, 0.84, Some(ctx.center)), 40.0);
    }
    if populated_count < N {
        raw_r = fill_empty_sectors(raw_r);
    }
    let cur = smooth_above_floor(raw_r, &bldg_floor_r);
    ensure_closed_unique_ring(&clamp_to_dry_bank(ctx, &cur), 40.0)
}

/// Fill any empty angular sector by interpolating across neighboring populated sectors
fn fill_empty_sectors(raw_r: [f64; N]) -> [f64; N] {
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
    filled
}

/// 3 circular Gaussian smoothing passes while preserving the outward building/street floor
fn smooth_above_floor(raw_r: [f64; N], bldg_floor_r: &[f64; N]) -> [f64; N] {
    let mut cur = raw_r;
    let mut next_arr = [0.0f64; N];
    for _pass in 0..3 {
        for k in 0..N {
            let sm = cur[(k + N - 1) % N] * 0.25 + cur[k] * 0.5 + cur[(k + 1) % N] * 0.25;
            next_arr[k] = f64::max(sm, bldg_floor_r[k]);
        }
        std::mem::swap(&mut cur, &mut next_arr);
    }
    cur
}

/// Build final polygon vertices and clamp strictly onto dry allowed bank (never bleeding into
/// ocean/lakes or across unbridgeable wide estuaries!).
fn clamp_to_dry_bank(ctx: &CitySiteContext, cur: &[f64; N]) -> Vec<Pt> {
    let [cx, cy] = ctx.center;
    let two_pi = PI * 2.0;
    let single_bank = ctx.is_single_bank_estuary();
    let mut poly: Vec<Pt> = Vec::with_capacity(N);
    for (k, &cur_r) in cur.iter().enumerate() {
        let a = ((k as f64 + 0.5) / N as f64) * two_pi;
        let ux = f64::cos(a);
        let uy = f64::sin(a);
        let mut r = cur_r;
        let blocked = |x: f64, y: f64| -> bool {
            (ctx.has_ocean_or_lake_water && ctx.is_in_ocean_or_lake(x, y))
                || (single_bank && (ctx.is_in_river(x, y, 4.0) || !ctx.is_on_allowed_bank(x, y)))
        };
        if blocked(cx + ux * r, cy + uy * r) {
            let mut lo = 0.0;
            let mut hi = r;
            for _step in 0..10 {
                let mid = (lo + hi) * 0.5;
                if blocked(cx + ux * mid, cy + uy * mid) {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            r = f64::max(12.0, lo - 4.0);
        }
        poly.push([cx + ux * r, cy + uy * r]);
    }
    poly
}
