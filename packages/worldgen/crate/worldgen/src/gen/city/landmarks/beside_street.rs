//! Street-fronting landmark placement: searches street anchors across prioritized passes
//! (freshwater riverbank, functional hub, assigned ward, dry inland, and general city streets).

use super::landmark_placement::LandmarkItem;
use super::place_city_landmarks::{is_core_kind, is_outer_kind, LandmarkPlacer, StreetAnchor};
use super::street_segment_index::{scale_size_meters, LANDMARK_STREET_MARGIN_M};
use crate::core::{CityLandmarkFeature, InstitutionKind as K, InstitutionScale, WardLandUse};
use crate::gen::city::geom_helpers::{point_in_poly, Pt};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Pass {
    River,
    Hub,
    Ward,
    AnyDry,
    Any,
}

/// Search constraints and priority flags for street-side landmark placement.
pub(super) struct BesideStreetLocals {
    pub(super) is_core: bool,
    pub(super) min_r: f64,
    pub(super) max_r: f64,
    preferred_hub_points: Vec<Pt>,
    avoid_ocean_air: bool,
    prefer_river_bank: bool,
    prefer_assigned_ward: bool,
}

impl BesideStreetLocals {
    fn min_dist_to_hub(&self, x: f64, y: f64) -> f64 {
        let mut best = f64::INFINITY;
        for hp in &self.preferred_hub_points {
            let d = crate::math::len2(x - hp[0], y - hp[1]);
            if d < best {
                best = d;
            }
        }
        best
    }

    /// The passes `besideStreet` makes, most preferred first.
    fn passes(&self) -> Vec<Pass> {
        let mut passes: Vec<Pass> = Vec::with_capacity(5);
        if self.prefer_river_bank {
            passes.push(Pass::River);
        }
        if !self.preferred_hub_points.is_empty() {
            passes.push(Pass::Hub);
        }
        if self.prefer_assigned_ward {
            passes.push(Pass::Ward);
        }
        if self.avoid_ocean_air {
            passes.push(Pass::AnyDry);
        }
        passes.push(Pass::Any);
        passes
    }
}

/// Next smaller institution scale step, or `None` at `Minor`.
pub(super) fn smaller(sc: InstitutionScale) -> Option<InstitutionScale> {
    match sc {
        InstitutionScale::Monumental => Some(InstitutionScale::Major),
        InstitutionScale::Major => Some(InstitutionScale::Standard),
        InstitutionScale::Standard => Some(InstitutionScale::Minor),
        InstitutionScale::Minor => None,
    }
}

/// The ring about the centre a landmark of `kind` may stand in: `(minR, maxR)`, core landmarks
/// just off the plaza, outer ones far out, the rest between.
fn landmark_ring(kind: K, radius: f64, plaza_radius_m: f64, base_radius_m: f64) -> (f64, f64) {
    if is_core_kind(kind) {
        let min_r = plaza_radius_m + radius + 10.0;
        (min_r, f64::max(min_r + 80.0, base_radius_m * 0.42))
    } else if is_outer_kind(kind) {
        let min_r = f64::max(plaza_radius_m + 40.0, base_radius_m * 0.34);
        (min_r, f64::max(min_r + 80.0, base_radius_m * 0.65))
    } else {
        let min_r = f64::max(plaza_radius_m + 20.0, base_radius_m * 0.22);
        (min_r, f64::max(min_r + 80.0, base_radius_m * 0.56))
    }
}

/// The centroids of the landmarks that are one of `kinds`.
fn centroids_of(landmarks: &[CityLandmarkFeature], kinds: &[K]) -> Vec<Pt> {
    landmarks.iter().filter(|lm| kinds.contains(&lm.kind)).map(|lm| lm.centroid).collect()
}

/// Functional support landmarks prefer street anchors tightly clustered near their parent hub:
/// - Warehouses & customs-houses -> harbor, rail station, or market
/// - Granaries -> mill first (dry inland grain chain), else market (never damp ocean harbor)
/// - Bakeries -> granary first, else market (forming a dry inland Mill -> Granary -> Bakery cluster)
/// - General stores & jewelers -> market
fn preferred_hub_points(kind: K, landmarks: &[CityLandmarkFeature]) -> Vec<Pt> {
    let (first, fallback): (&[K], &[K]) = match kind {
        K::Warehouse | K::CustomsHouse => (&[K::Harbor, K::RailStation, K::Market], &[]),
        K::Granary => (&[K::Mill], &[K::Market]),
        K::Bakery => (&[K::Granary], &[K::Market, K::Mill]),
        K::GeneralStore | K::Jeweler => (&[K::Market], &[]),
        _ => (&[], &[]),
    };
    let points = centroids_of(landmarks, first);
    if points.is_empty() && !fallback.is_empty() {
        return centroids_of(landmarks, fallback);
    }
    points
}

/// Whether the landmark looks first inside its assigned ward (so Artisans Quarter, Temple
/// Precinct, Collegiate Precinct, and Trades & Market Ward contain their own landmarks).
fn prefers_assigned_ward(it: &LandmarkItem<'_>) -> bool {
    it.ward_ring.len() >= 3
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
        })
}

/// One `besideStreet` pass at one size: its mode, footprint radius and scale.
struct PassScan {
    mode: Pass,
    rad: f64,
    scale: InstitutionScale,
    enforce_ocean_margin: bool,
}

impl<'s, 'a: 's> LandmarkPlacer<'s, 'a> {
    /// Places a landmark beside a street anchor, falling back to ward-anchor sweep, scaled-down
    /// street placement, random town spots, and expanding dry rings. Returns `true` if no site fits.
    pub(super) fn place_beside_street(&mut self, it: &mut LandmarkItem<'s>) -> bool {
        let bs = self.beside_street_locals(it);
        if let Some((p, a)) = self.beside_street(it, &bs, it.item.scale) {
            it.pos = Some(p);
            it.angle = a;
        }
        if it.pos.is_none() {
            it.pos = self.spot_about_anchor(it, &bs);
        }
        self.place_a_size_smaller(it, &bs);
        if it.pos.is_none() {
            it.pos = self.random_town_spot(it);
        }
        if it.pos.is_none() {
            it.pos = self.ring_spot(it);
        }
        // Nowhere in the town clear of its streets: the landmark is not drawn.
        it.pos.is_none()
    }

    fn beside_street_locals(&self, it: &LandmarkItem<'s>) -> BesideStreetLocals {
        let kind = it.item.kind;
        let (min_r, max_r) = landmark_ring(kind, it.radius, self.ward_part.plaza_radius_m, self.ctx.base_radius_m);
        BesideStreetLocals {
            is_core: is_core_kind(kind),
            min_r,
            max_r,
            preferred_hub_points: preferred_hub_points(kind, &self.landmarks),
            // Dry grain- and paper-handling landmarks stay inland away from damp ocean salt air.
            avoid_ocean_air: kind == K::Mill || kind == K::PaperMill || kind == K::Granary || kind == K::Bakery,
            // First try freshwater riverbanks (for watermills), then street segments closest to a
            // parent functional hub, then inside the institution's assigned ward, then city-wide streets.
            prefer_river_bank: (kind == K::Mill || kind == K::PaperMill) && !self.ctx.local_river_runs.is_empty(),
            prefer_assigned_ward: prefers_assigned_ward(it),
        }
    }

    /// Searches street anchor pools across prioritized passes at the given institution `scale`.
    pub(super) fn beside_street(&mut self, it: &LandmarkItem<'s>, bs: &BesideStreetLocals, scale: InstitutionScale) -> Option<(Pt, f64)> {
        let rad = scale_size_meters(scale, it.lm_spec.tile_anchor.footprint_scale_multiplier) * 0.72;
        let use_main = (it.item.scale == InstitutionScale::Monumental || it.item.scale == InstitutionScale::Major)
            && !self.main_street_anchors.is_empty();
        let n_pools = if use_main { 2 } else { 1 };
        for mode in bs.passes() {
            let scan = PassScan { mode, rad, scale, enforce_ocean_margin: bs.avoid_ocean_air && mode != Pass::Any };
            for pool_idx in 0..n_pools {
                let main = use_main && pool_idx == 0;
                if let Some(found) = self.scan_pool(it, bs, &scan, main) {
                    return Some(found);
                }
            }
        }
        None
    }

    fn anchor_pool(&self, main: bool) -> &[StreetAnchor] {
        if main {
            &self.main_street_anchors
        } else {
            &self.street_anchors
        }
    }

    /// `candidates` is the pool itself except in the river and hub passes (filtered, sorted copies).
    fn pass_candidates(&self, mode: Pass, pool: &[StreetAnchor], bs: &BesideStreetLocals) -> Option<Vec<StreetAnchor>> {
        match mode {
            Pass::River => {
                let bank = |a: &StreetAnchor| self.dist_to_freshwater_river_bank(a.pos[0], a.pos[1]);
                let mut c: Vec<StreetAnchor> = pool.iter().copied().filter(|a| bank(a) <= 145.0).collect();
                c.sort_by(|a, b| bank(a).total_cmp(&bank(b)));
                Some(c)
            }
            Pass::Hub => {
                let hub = |a: &StreetAnchor| bs.min_dist_to_hub(a.pos[0], a.pos[1]);
                let mut c: Vec<StreetAnchor> = pool.iter().copied().filter(|a| hub(a) <= 210.0).collect();
                c.sort_by(|a, b| hub(a).total_cmp(&hub(b)));
                Some(c)
            }
            _ => None,
        }
    }

    /// One pass over one anchor pool: the anchors in the pass's ring or ward, each tried on one
    /// side (both sides in the river and hub passes).
    fn scan_pool(&mut self, it: &LandmarkItem<'s>, bs: &BesideStreetLocals, scan: &PassScan, main: bool) -> Option<(Pt, f64)> {
        let mode = scan.mode;
        let filtered = self.pass_candidates(mode, self.anchor_pool(main), bs);
        let n_cand = filtered.as_ref().map_or(self.anchor_pool(main).len(), |c| c.len());
        let mut checked_anchors = 0;
        let scan_limit = if mode == Pass::Any || mode == Pass::AnyDry { 36 } else { n_cand };
        let mut sa = 0;
        while sa < n_cand && checked_anchors < scan_limit {
            let cand = match &filtered {
                Some(c) => c[sa],
                None => self.anchor_pool(main)[(sa + it.i * 3) % n_cand],
            };
            let this_sa = sa;
            sa += 1;
            if (mode == Pass::Any || mode == Pass::AnyDry) && (cand.dist_from_center < bs.min_r || cand.dist_from_center > bs.max_r) {
                continue;
            }
            if mode == Pass::Ward && !point_in_poly(cand.pos[0], cand.pos[1], it.ward_ring) {
                continue;
            }
            checked_anchors += 1;
            if let Some(found) = self.try_anchor_sides(it, scan, cand, this_sa) {
                return Some(found);
            }
        }
        None
    }

    /// The landmark set back from street anchor `cand` on its side(s), where clear.
    fn try_anchor_sides(&mut self, it: &LandmarkItem<'s>, scan: &PassScan, cand: StreetAnchor, this_sa: usize) -> Option<(Pt, f64)> {
        let (ctx, kind, scale, rad, mode) = (self.ctx, it.item.kind, scan.scale, scan.rad, scan.mode);
        let first_side = if this_sa.is_multiple_of(2) { 1.0 } else { -1.0 };
        let n_sides = if mode == Pass::River || mode == Pass::Hub { 2 } else { 1 };
        let off = f64::max(
            rad + 10.0,
            self.reach_of(kind, scale, it.lm_style, it.lm_spec) + cand.half_w + LANDMARK_STREET_MARGIN_M + 0.5,
        );
        for side_idx in 0..n_sides {
            let side = if side_idx == 0 { first_side } else { -first_side };
            let cx = cand.pos[0] - f64::sin(cand.angle_rad) * off * side;
            let cy = cand.pos[1] + f64::cos(cand.angle_rad) * off * side;
            if mode == Pass::Ward && !point_in_poly(cx, cy, it.ward_ring) {
                continue;
            }
            if scan.enforce_ocean_margin && self.is_near_ocean_harbor(cx, cy, 190.0) {
                continue;
            }
            if !self.clear_of_streets(kind, scale, [cx, cy], cand.angle_rad, it.lm_style, it.lm_spec) {
                continue;
            }
            if ctx.is_in_water(cx, cy, rad * 0.45) || !ctx.is_inside_envelope(cx, cy) {
                continue;
            }
            if self.occupancy.overlaps(cx, cy, rad, 6.0) || self.is_blocked_spot(cx, cy, rad) {
                continue;
            }
            return Some(([cx, cy], cand.angle_rad));
        }
        None
    }
}
