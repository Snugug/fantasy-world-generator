//! Port of packages/generator/src/city/landmarks/beside-street.ts.

use super::base_radius_m::LandmarkItem;
use super::core_kinds::{is_core_kind, is_outer_kind};
use super::place_city_landmarks_args::{PlaceCityLandmarks, StreetAnchor};
use super::street_segment_index::{scale_size_meters, LANDMARK_STREET_MARGIN_M};
use crate::core::{InstitutionKind as K, InstitutionScale, WardLandUse};
use crate::gen::city::geom_helpers::{point_in_poly, Pt};
use fmg_js::math;
use std::f64::consts::PI;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Pass {
    River,
    Hub,
    Ward,
    AnyDry,
    Any,
}

/// The `besideStreet` closure's captured locals.
struct BesideStreetLocals {
    is_core: bool,
    min_r: f64,
    max_r: f64,
    preferred_hub_points: Vec<Pt>,
    avoid_ocean_air: bool,
    prefer_river_bank: bool,
    prefer_assigned_ward: bool,
}

impl BesideStreetLocals {
    fn min_dist_to_hub(&self, x: f64, y: f64) -> f64 {
        let mut best = f64::INFINITY;
        for hp in &self.preferred_hub_points {
            let d = math::hypot2(x - hp[0], y - hp[1]);
            if d < best {
                best = d;
            }
        }
        best
    }
}

/// `SMALLER[scale]`.
fn smaller(sc: InstitutionScale) -> Option<InstitutionScale> {
    match sc {
        InstitutionScale::Monumental => Some(InstitutionScale::Major),
        InstitutionScale::Major => Some(InstitutionScale::Standard),
        InstitutionScale::Standard => Some(InstitutionScale::Minor),
        InstitutionScale::Minor => None,
    }
}

impl<'s, 'a: 's> PlaceCityLandmarks<'s, 'a> {
    /// Part of `placeCityLandmarksParts`: the block at `isCore`, `isOuter`, `minR`, `maxR`,
    /// `preferredHubPoints`, `avoidOceanAir` and what goes with them. Returns `true` for `'return'`.
    pub fn place_city_landmarks_parts_beside_street(&mut self, it: &mut LandmarkItem<'s>) -> bool {
        let i = it.i;
        let ctx = self.ctx;
        let ward_part = self.ward_part;
        let base_radius_m = ctx.base_radius_m;
        let center = ctx.center;
        let primary_axis_rad = ctx.primary_axis_rad;
        let radius = it.radius;
        let kind = it.item.kind;
        let is_core = is_core_kind(kind);
        let is_outer = is_outer_kind(kind);
        let min_r = if is_core {
            ward_part.plaza_radius_m + radius + 10.0
        } else if is_outer {
            fmg_js::max(ward_part.plaza_radius_m + 40.0, base_radius_m * 0.34)
        } else {
            fmg_js::max(ward_part.plaza_radius_m + 20.0, base_radius_m * 0.22)
        };
        let max_r = if is_core {
            fmg_js::max(min_r + 80.0, base_radius_m * 0.42)
        } else if is_outer {
            fmg_js::max(min_r + 80.0, base_radius_m * 0.65)
        } else {
            fmg_js::max(min_r + 80.0, base_radius_m * 0.56)
        };
        // Functional support landmarks prefer street anchors tightly clustered near their parent hub:
        // - Warehouses & customs-houses -> harbor, rail station, or market
        // - Granaries -> mill first (dry inland grain chain), else market (never damp ocean harbor)
        // - Bakeries -> granary first, else market (forming a dry inland Mill -> Granary -> Bakery cluster)
        // - General stores & jewelers -> market
        let mut preferred_hub_points: Vec<Pt> = Vec::new();
        let landmarks = &self.landmarks;
        if kind == K::Warehouse || kind == K::CustomsHouse {
            for lm in landmarks {
                if lm.kind == K::Harbor || lm.kind == K::RailStation || lm.kind == K::Market {
                    preferred_hub_points.push(lm.centroid);
                }
            }
        } else if kind == K::Granary {
            for lm in landmarks {
                if lm.kind == K::Mill {
                    preferred_hub_points.push(lm.centroid);
                }
            }
            if preferred_hub_points.is_empty() {
                for lm in landmarks {
                    if lm.kind == K::Market {
                        preferred_hub_points.push(lm.centroid);
                    }
                }
            }
        } else if kind == K::Bakery {
            for lm in landmarks {
                if lm.kind == K::Granary {
                    preferred_hub_points.push(lm.centroid);
                }
            }
            if preferred_hub_points.is_empty() {
                for lm in landmarks {
                    if lm.kind == K::Market || lm.kind == K::Mill {
                        preferred_hub_points.push(lm.centroid);
                    }
                }
            }
        } else if kind == K::GeneralStore || kind == K::Jeweler {
            for lm in landmarks {
                if lm.kind == K::Market {
                    preferred_hub_points.push(lm.centroid);
                }
            }
        }
        // Dry grain- and paper-handling landmarks stay inland away from damp ocean salt air.
        let avoid_ocean_air = kind == K::Mill || kind == K::PaperMill || kind == K::Granary || kind == K::Bakery;
        let prefer_river_bank = (kind == K::Mill || kind == K::PaperMill) && !ctx.local_river_runs.is_empty();
        // First try freshwater riverbanks (for watermills), then street segments closest to a parent
        // functional hub, then inside the institution's assigned ward (so Artisans Quarter, Temple Precinct,
        // Collegiate Precinct, and Trades & Market Ward contain their own landmarks), then city-wide streets.
        let prefer_assigned_ward = it.ward_ring.len() >= 3
            && it.item_ward.is_some_and(|w| {
                matches!(
                    w.land_use,
                    WardLandUse::Artisanal
                        | WardLandUse::Industrial
                        | WardLandUse::Academic
                        | WardLandUse::Sacred
                        | WardLandUse::Commercial
                        | WardLandUse::Maritime
                )
            });
        let bs = BesideStreetLocals {
            is_core,
            min_r,
            max_r,
            preferred_hub_points,
            avoid_ocean_air,
            prefer_river_bank,
            prefer_assigned_ward,
        };
        let first = self.beside_street(it, &bs, it.item.scale);
        if let Some((p, a)) = first {
            it.pos = Some(p);
            it.angle = a;
        }
        if it.pos.is_none() {
            let anchor: Pt = if bs.is_core { center } else { it.ward_center };
            for attempt in 0..28 {
                let attempt_f = attempt as f64;
                let a = primary_axis_rad
                    + ((attempt_f + (i * 5) as f64) / 28.0) * PI * 2.0
                    + self.rng.range(-0.12, 0.12);
                let r = bs.min_r * (if bs.is_core { 1.0 } else { 0.45 }) + (attempt_f / 28.0) * (bs.max_r - bs.min_r) * 0.75;
                let cx = anchor[0] + math::cos(a) * r;
                let cy = anchor[1] + math::sin(a) * r;
                if !self.clear_of_streets(it.item.kind, it.item.scale, cx, cy, it.angle, it.lm_style, it.lm_spec) {
                    continue;
                }
                if ctx.is_in_water(cx, cy, radius * 0.45) {
                    continue;
                }
                if !ctx.is_inside_envelope(cx, cy) {
                    continue;
                }
                if attempt < 14 && !point_in_poly(cx, cy, it.ward_ring) {
                    continue;
                }
                if self.occupancy.overlaps(cx, cy, radius, 6.0) {
                    continue;
                }
                if self.is_blocked_spot(cx, cy, radius) {
                    continue;
                }
                it.pos = Some([cx, cy]);
                break;
            }
        }
        // A landmark too large for the blocks there is built a size smaller (a Victorian institution
        // fitted the block it was given) before it is sent further out.
        let mut sc_opt = smaller(it.item.scale);
        while let Some(sc) = sc_opt {
            if it.pos.is_some() {
                break;
            }
            if let Some((p, a)) = self.beside_street(it, &bs, sc) {
                it.pos = Some(p);
                it.angle = a;
                it.item.scale = sc;
                self.pending[i].scale = sc;
            }
            sc_opt = smaller(sc);
        }
        if it.pos.is_none() {
            for _attempt in 0..20 {
                let a = self.rng.range(0.0, PI * 2.0);
                let r = self.rng.range(ward_part.plaza_radius_m + 18.0, base_radius_m * 0.58);
                let cx = center[0] + math::cos(a) * r;
                let cy = center[1] + math::sin(a) * r;
                if !self.clear_of_streets(it.item.kind, it.item.scale, cx, cy, it.angle, it.lm_style, it.lm_spec) {
                    continue;
                }
                if ctx.is_in_water(cx, cy, radius * 0.4) {
                    continue;
                }
                if self.occupancy.overlaps(cx, cy, radius * 0.75, 2.0) {
                    continue;
                }
                if self.is_blocked_spot(cx, cy, radius * 0.8) {
                    continue;
                }
                it.pos = Some([cx, cy]);
                break;
            }
        }
        if it.pos.is_none() {
            // Last: rings out from the town's centre to its edge, any dry spot clear of the rail and of
            // every street (a landmark never stands on a street).
            let ring_step = fmg_js::max(12.0, radius);
            let mut r = ring_step;
            'search: while r <= base_radius_m {
                let n = fmg_js::max(8.0, ((2.0 * PI * r) / ring_step).ceil());
                let mut k = 0.0;
                while k < n {
                    let a = primary_axis_rad + (k / n) * PI * 2.0;
                    k += 1.0;
                    let cx = center[0] + math::cos(a) * r;
                    let cy = center[1] + math::sin(a) * r;
                    if !self.clear_of_streets(it.item.kind, it.item.scale, cx, cy, it.angle, it.lm_style, it.lm_spec) {
                        continue;
                    }
                    if ctx.is_in_water(cx, cy, radius * 0.45) {
                        continue;
                    }
                    if !ctx.is_inside_envelope(cx, cy) {
                        continue;
                    }
                    if self.is_blocked_spot(cx, cy, radius * 0.6) {
                        continue;
                    }
                    it.pos = Some([cx, cy]);
                    break 'search;
                }
                r += ring_step;
            }
        }
        // Nowhere in the town clear of its streets: the landmark is not drawn.
        it.pos.is_none()
    }

    /// `besideStreet(scale)`.
    fn beside_street(&mut self, it: &LandmarkItem<'s>, bs: &BesideStreetLocals, scale: InstitutionScale) -> Option<(Pt, f64)> {
        let i = it.i;
        let ctx = self.ctx;
        let kind = it.item.kind;
        let rad = scale_size_meters(scale, it.lm_spec.tile_anchor.footprint_scale_multiplier) * 0.72;
        let use_main = (it.item.scale == InstitutionScale::Monumental || it.item.scale == InstitutionScale::Major)
            && !self.main_street_anchors.is_empty();
        let n_pools = if use_main { 2 } else { 1 };
        let mut passes: Vec<Pass> = Vec::with_capacity(5);
        if bs.prefer_river_bank {
            passes.push(Pass::River);
        }
        if !bs.preferred_hub_points.is_empty() {
            passes.push(Pass::Hub);
        }
        if bs.prefer_assigned_ward {
            passes.push(Pass::Ward);
        }
        if bs.avoid_ocean_air {
            passes.push(Pass::AnyDry);
        }
        passes.push(Pass::Any);
        for mode in passes {
            let enforce_ocean_margin = bs.avoid_ocean_air && mode != Pass::Any;
            for pool_idx in 0..n_pools {
                let pool: &[StreetAnchor] =
                    if use_main && pool_idx == 0 { &self.main_street_anchors } else { &self.street_anchors };
                // `candidates` is the pool itself except in the river and hub passes (filtered, sorted copies).
                let filtered: Option<Vec<StreetAnchor>> = match mode {
                    Pass::River => {
                        let mut c: Vec<StreetAnchor> = pool
                            .iter()
                            .copied()
                            .filter(|a| self.dist_to_freshwater_river_bank(a.pos[0], a.pos[1]) <= 145.0)
                            .collect();
                        fmg_js::sort::v8_sort_copy(&mut c, |a, b| {
                            self.dist_to_freshwater_river_bank(a.pos[0], a.pos[1])
                                - self.dist_to_freshwater_river_bank(b.pos[0], b.pos[1])
                        });
                        Some(c)
                    }
                    Pass::Hub => {
                        let mut c: Vec<StreetAnchor> =
                            pool.iter().copied().filter(|a| bs.min_dist_to_hub(a.pos[0], a.pos[1]) <= 210.0).collect();
                        fmg_js::sort::v8_sort_copy(&mut c, |a, b| {
                            bs.min_dist_to_hub(a.pos[0], a.pos[1]) - bs.min_dist_to_hub(b.pos[0], b.pos[1])
                        });
                        Some(c)
                    }
                    _ => None,
                };
                let n_cand = filtered.as_ref().map_or(pool.len(), |c| c.len());
                let mut checked_anchors = 0;
                let scan_limit = if mode == Pass::Any || mode == Pass::AnyDry { 36 } else { n_cand };
                let try_both_sides = mode == Pass::River || mode == Pass::Hub;
                let mut sa = 0;
                while sa < n_cand && checked_anchors < scan_limit {
                    let cand = match &filtered {
                        Some(c) => c[sa],
                        None => {
                            let pool: &[StreetAnchor] =
                                if use_main && pool_idx == 0 { &self.main_street_anchors } else { &self.street_anchors };
                            pool[(sa + i * 3) % n_cand]
                        }
                    };
                    let this_sa = sa;
                    sa += 1;
                    if (mode == Pass::Any || mode == Pass::AnyDry)
                        && (cand.dist_from_center < bs.min_r || cand.dist_from_center > bs.max_r)
                    {
                        continue;
                    }
                    if mode == Pass::Ward && !point_in_poly(cand.pos[0], cand.pos[1], it.ward_ring) {
                        continue;
                    }
                    checked_anchors += 1;
                    let first_side = if this_sa % 2 == 0 { 1.0 } else { -1.0 };
                    let n_sides = if try_both_sides { 2 } else { 1 };
                    let off = fmg_js::max(
                        rad + 10.0,
                        self.reach_of(kind, scale, it.lm_style, it.lm_spec) + cand.half_w + LANDMARK_STREET_MARGIN_M + 0.5,
                    );
                    for side_idx in 0..n_sides {
                        let side = if side_idx == 0 { first_side } else { -first_side };
                        let cx = cand.pos[0] - math::sin(cand.angle_rad) * off * side;
                        let cy = cand.pos[1] + math::cos(cand.angle_rad) * off * side;
                        if mode == Pass::Ward && !point_in_poly(cx, cy, it.ward_ring) {
                            continue;
                        }
                        if enforce_ocean_margin && self.is_near_ocean_harbor(cx, cy, 190.0) {
                            continue;
                        }
                        if !self.clear_of_streets(kind, scale, cx, cy, cand.angle_rad, it.lm_style, it.lm_spec) {
                            continue;
                        }
                        if ctx.is_in_water(cx, cy, rad * 0.45) {
                            continue;
                        }
                        if !ctx.is_inside_envelope(cx, cy) {
                            continue;
                        }
                        if self.occupancy.overlaps(cx, cy, rad, 6.0) {
                            continue;
                        }
                        if self.is_blocked_spot(cx, cy, rad) {
                            continue;
                        }
                        return Some(([cx, cy], cand.angle_rad));
                    }
                }
            }
        }
        None
    }
}
