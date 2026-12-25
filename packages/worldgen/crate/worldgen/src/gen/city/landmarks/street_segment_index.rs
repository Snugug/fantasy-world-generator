//! Spatial street-segment clearance index, quantized landmark ring decoding,
//! transit precinct radius calculation, and institution footprint scaling.

use crate::core::{dequantize_city_meters, CityLandmarkPart, InstitutionKind, InstitutionScale};
use crate::gen::architectural_styles::{select_style_signature_institutions, SignatureInstitutionContext};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, point_in_poly, ring_bbox, segment_intersection, Pt};
use crate::gen::city::site_context::CitySiteContext;
use rustc_hash::FxHashMap;

#[derive(Clone, Debug, PartialEq)]
pub struct PendingInstitution {
    pub id: String,
    pub kind: InstitutionKind,
    pub scale: InstitutionScale,
    pub ward_id: String,
}

/// Ground kept between a landmark's walls and the edge of any street, metres (E: a Victorian
/// footway, about 2 m). A landmark fronts a street; it never stands on one.
pub const LANDMARK_STREET_MARGIN_M: f64 = 2.0;

/// A landmark part's outline in local metres.
pub fn landmark_part_ring(part: &CityLandmarkPart) -> Vec<Pt> {
    let ring = &part.ring;
    let mut out: Vec<Pt> = Vec::with_capacity(ring.len() / 2);
    let mut i = 0;
    while i + 1 < ring.len() {
        out.push([dequantize_city_meters(ring[i] as f64), dequantize_city_meters(ring[i + 1] as f64)]);
        i += 2;
    }
    out
}

/// Distance from a polygon (its area) to a segment: 0 where they touch or overlap.
pub fn polygon_segment_distance(ring: &[Pt], ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    if point_in_poly(ax, ay, ring) || point_in_poly(bx, by, ring) {
        return 0.0;
    }
    let mut best = f64::INFINITY;
    let n = ring.len();
    if n == 0 {
        return best.sqrt();
    }
    let mut j = n - 1;
    for i in 0..n {
        let p = ring[j];
        let q = ring[i];
        if segment_intersection(ax, ay, bx, by, p[0], p[1], q[0], q[1]).is_some() {
            return 0.0;
        }
        best = [
            best,
            dist_point_to_segment_sq(p[0], p[1], ax, ay, bx, by),
            dist_point_to_segment_sq(ax, ay, p[0], p[1], q[0], q[1]),
            dist_point_to_segment_sq(bx, by, p[0], p[1], q[0], q[1]),
        ].iter().copied().fold(f64::INFINITY, f64::min);
        j = i;
    }
    best.sqrt()
}

/// Street segments (with half their width) bucketed for the landmark clearance test. Queries
/// answer a boolean over every candidate, so bucket order is never observed (plain hash map).
#[derive(Clone, Debug, Default)]
pub struct StreetSegmentIndex {
    segs: Vec<[f64; 5]>,
    buckets: FxHashMap<i64, Vec<u32>>,
    max_half: f64,
    stamp: Vec<u32>,
    stamp_now: u32,
}

const CELL: f64 = 48.0;

#[inline]
fn key(gx: f64, gy: f64) -> i64 {
    // `(gx + 4096) * 8192 + (gy + 4096)`: exact in f64 for any grid cell reached here.
    ((gx + 4096.0) * 8192.0 + (gy + 4096.0)) as i64
}

impl StreetSegmentIndex {
    pub fn new() -> Self {
        Self::default()
    }

    /// Filed under the cells its centre line passes through (sampled every quarter cell).
    pub fn add(&mut self, a: Pt, b: Pt, half: f64) {
        let idx = self.segs.len() as u32;
        self.segs.push([a[0], a[1], b[0], b[1], half]);
        if half > self.max_half {
            self.max_half = half;
        }
        let c = CELL;
        let n = f64::max(1.0, (crate::math::len2(b[0] - a[0], b[1] - a[1]) / (c / 4.0)).ceil());
        let mut prev: Option<i64> = None;
        let mut k = 0.0;
        while k <= n {
            let kk = key(
                ((a[0] + ((b[0] - a[0]) * k) / n) / c).floor(),
                ((a[1] + ((b[1] - a[1]) * k) / n) / c).floor(),
            );
            k += 1.0;
            if prev == Some(kk) {
                continue;
            }
            prev = Some(kk);
            let list = self.buckets.entry(kk).or_default();
            if list.last() != Some(&idx) {
                list.push(idx);
            }
        }
    }

    /// Whether any street's edge comes within r of a point.
    pub fn near(&self, x: f64, y: f64, r: f64) -> bool {
        let c = CELL;
        let e = r + self.max_half + c / 3.0;
        let mut gx = ((x - e) / c).floor();
        let gx1 = ((x + e) / c).floor();
        while gx <= gx1 {
            let mut gy = ((y - e) / c).floor();
            let gy1 = ((y + e) / c).floor();
            while gy <= gy1 {
                if let Some(list) = self.buckets.get(&key(gx, gy)) {
                    for &idx in list {
                        let [ax, ay, bx, by, half] = self.segs[idx as usize];
                        if dist_point_to_segment_sq(x, y, ax, ay, bx, by) < (r + half) * (r + half) {
                            return true;
                        }
                    }
                }
                gy += 1.0;
            }
            gx += 1.0;
        }
        false
    }

    /// Whether every ring is at least half a street's width plus `margin` from each street's centre line.
    pub fn clear(&mut self, rings: &[Vec<Pt>], margin: f64) -> bool {
        let c = CELL;
        if self.stamp.len() < self.segs.len() {
            self.stamp = vec![0; self.segs.len()];
        }
        for ring in rings {
            let [x0, y0, x1, y1] = ring_bbox(ring);
            let mx = (x0 + x1) / 2.0;
            let my = (y0 + y1) / 2.0;
            let rr = crate::math::len2(x1 - x0, y1 - y0) / 2.0;
            self.stamp_now = self.stamp_now.wrapping_add(1);
            let now = self.stamp_now;
            let e = margin + self.max_half + c / 3.0;
            let mut gx = ((x0 - e) / c).floor();
            let gx1 = ((x1 + e) / c).floor();
            while gx <= gx1 {
                let mut gy = ((y0 - e) / c).floor();
                let gy1 = ((y1 + e) / c).floor();
                while gy <= gy1 {
                    if let Some(list) = self.buckets.get(&key(gx, gy)) {
                        for &idx in list {
                            let idx = idx as usize;
                            if self.stamp[idx] == now {
                                continue;
                            }
                            self.stamp[idx] = now;
                            let [ax, ay, bx, by, half] = self.segs[idx];
                            let reach = half + margin;
                            if f64::max(ax, bx) < x0 - reach || f64::min(ax, bx) > x1 + reach {
                                continue;
                            }
                            if f64::max(ay, by) < y0 - reach || f64::min(ay, by) > y1 + reach {
                                continue;
                            }
                            if dist_point_to_segment_sq(mx, my, ax, ay, bx, by) >= (rr + reach) * (rr + reach) {
                                continue;
                            }
                            if polygon_segment_distance(ring, ax, ay, bx, by) < reach {
                                return false;
                            }
                        }
                    }
                    gy += 1.0;
                }
                gx += 1.0;
            }
        }
        true
    }
}

/// Radius of a skyport's or teleportation circle's precinct as placeCityLandmarks draws it (its outer
/// ring), from the institution's scale (or the style's signature default), metres; null where the
/// town has none. `kind` is `Skyport` or `TeleportationCircle`.
pub fn transit_precinct_radius_m(ctx: &CitySiteContext, kind: InstitutionKind) -> Option<f64> {
    let settlement = ctx.settlement;
    let inst = settlement.institutions.iter().find(|i| i.kind == kind);
    let ward = match inst.and_then(|i| i.anchored_ward_id.as_deref()) {
        Some(id) if !id.is_empty() => settlement.wards.iter().find(|w| w.id == id),
        _ => None,
    };
    let lm_style = ctx.palimpsest.landmark_style(kind, ward);
    let lm_spec = ctx.palimpsest.landmark_style_spec(kind, ward);
    let mut scale: Option<InstitutionScale> = inst.map(|i| i.scale);
    if scale.is_none() {
        let sig = select_style_signature_institutions(
            lm_style,
            &SignatureInstitutionContext {
                scale_band: ctx.scale_band,
                terrain_features: &settlement.physical_form.terrain_features,
                water_features: &settlement.physical_form.water_features,
                biome: ctx.biome,
                administrative_tier: Some(settlement.administrative_tier),
            },
        );
        scale = sig.iter().find(|r| r.rule.kind == kind).map(|r| r.rule.default_scale);
    }
    let scale = scale?;
    Some(scale_size_meters(scale, lm_spec.tile_anchor.footprint_scale_multiplier) * 0.72)
}

pub fn scale_size_meters(scale: InstitutionScale, mult: f64) -> f64 {
    let base = match scale {
        InstitutionScale::Monumental => 46.0,
        InstitutionScale::Major => 34.0,
        InstitutionScale::Standard => 24.0,
        InstitutionScale::Minor => 16.0,
    };
    base * crate::math::clamp_nan_hi(mult, 0.75, 2.6)
}
