//! Port of packages/generator/src/polities/settlements-and-polities-part3.ts: promotes inland
//! towns to provincial seats, then stores the settlements and polities and subdivides them.

use super::place_candidate_burg::SettlementsAndPolitiesPlaceCandidateBurg;
use super::resolve_settlement_anchor::is_coastal_land_cell;
use super::try_place_capital::{max_neighbor_elev, SettlementsAndPolitiesTryPlaceCapital};
use crate::core::{haversine_meters, AdministrativeTier, Settlement, WorldState};
use crate::gen::subdivisions::generate_subdivisions;

/// What promoting a polity's inland towns reads.
struct SeatPromotion<'a> {
    state: &'a WorldState,
    scores: &'a [f32],
    base_town_spacing: f64,
    max_provincials_per_polity: f64,
}

/// Where a polity's settlements lie: their centroid and the span of their bounding box.
struct PolityExtent {
    cent_lon: f64,
    cent_lat: f64,
    span_meters: f64,
}

/// The centroid and bounding-box span of the settlements `p_setts`.
fn polity_extent(settlements: &[Settlement], p_setts: &[usize], planet_radius: f64) -> PolityExtent {
    let mut min_lon = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    let mut sum_lon = 0.0;
    let mut sum_lat = 0.0;
    for &i in p_setts {
        let s = &settlements[i];
        if s.lon < min_lon {
            min_lon = s.lon;
        }
        if s.lon > max_lon {
            max_lon = s.lon;
        }
        if s.lat < min_lat {
            min_lat = s.lat;
        }
        if s.lat > max_lat {
            max_lat = s.lat;
        }
        sum_lon += s.lon;
        sum_lat += s.lat;
    }
    let cent_lon = sum_lon / p_setts.len() as f64;
    let cent_lat = sum_lat / p_setts.len() as f64;
    let polity_span_meters = haversine_meters(min_lon, min_lat, max_lon, max_lat, planet_radius);
    PolityExtent { cent_lon, cent_lat, span_meters: polity_span_meters }
}

/// A polity's capital and provincial seats while its inland towns are promoted.
struct SeatTally {
    prov_count: f64,
    existing_major: Vec<usize>,
    /// The promotions, collected and applied once the pools are done.
    promoted: Vec<usize>,
}

impl SeatPromotion<'_> {
    /// `heartlandBonus`: favours towns near the centre of the polity.
    fn heartland_bonus(&self, settlements: &[Settlement], ext: &PolityExtent, i: usize) -> f64 {
        let planet_radius = self.state.meta.planet_radius_meters;
        let polity_span_meters = ext.span_meters;
        if polity_span_meters < 1000.0 {
            return 0.0;
        }
        let s = &settlements[i];
        let d_cent = haversine_meters(s.lon, s.lat, ext.cent_lon, ext.cent_lat, planet_radius);
        f64::max(0.0, 1.0 - d_cent / (polity_span_meters * 0.45)) * 0.32
    }

    /// `settleScore`: how good a provincial seat the settlement `i` makes.
    fn settle_score(&self, settlements: &[Settlement], ext: &PolityExtent, i: usize) -> f64 {
        let cells = &self.state.cells;
        let scores = self.scores;
        let cid = settlements[i].cell_id as usize;
        scores[cid] as f64 + f64::min(0.35, cells.runoff_flux[cid] as f64 / 24.0)
            - (if cells.elevation_meters[cid] as f64 > 500.0 { 0.25 } else { 0.0 })
            + self.heartland_bonus(settlements, ext, i)
    }

    /// `isLowland`: whether the settlement `i` and its surroundings lie low.
    fn is_lowland(&self, settlements: &[Settlement], i: usize) -> bool {
        let state = self.state;
        let cells = &state.cells;
        let cid = settlements[i].cell_id as usize;
        cells.elevation_meters[cid] as f64 <= 380.0 && max_neighbor_elev(state, cid) <= 560.0
    }

    /// The polity's unpinned inland towns that are not yet seats, best seat first.
    fn inland_towns(&self, settlements: &[Settlement], ext: &PolityExtent, p_setts: &[usize]) -> Vec<usize> {
        let state = self.state;
        let settle_score = |i: usize| -> f64 { self.settle_score(settlements, ext, i) };
        let mut inland_all: Vec<usize> = p_setts
            .iter()
            .copied()
            .filter(|&i| {
                let s = &settlements[i];
                !s.pinned
                    && s.administrative_tier != AdministrativeTier::Capital
                    && s.administrative_tier != AdministrativeTier::Provincial
                    && !is_coastal_land_cell(state, s.cell_id as usize)
            })
            .collect();
        inland_all.sort_by(|&x, &y| settle_score(y).total_cmp(&settle_score(x)).then(settlements[x].id.cmp(&settlements[y].id)));
        inland_all
    }

    /// `promoteFromPool`: promotes towns of `pool`, in order, that keep `target_sep` (relaxed
    /// in three passes) from every seat, until the polity has `limit` provincial seats.
    fn promote_from_pool(&self, settlements: &[Settlement], pool: &[usize], limit: f64, target_sep: f64, tally: &mut SeatTally) {
        let planet_radius = self.state.meta.planet_radius_meters;
        for spacing_mult in [1.0, 0.68, 0.42] {
            let min_sep = target_sep * spacing_mult;
            for &cand in pool {
                if tally.prov_count >= limit {
                    break;
                }
                if settlements[cand].administrative_tier == AdministrativeTier::Provincial
                    || tally.promoted.contains(&cand)
                {
                    continue;
                }
                let cs = &settlements[cand];
                let too_close = tally.existing_major.iter().any(|&m| {
                    let ms = &settlements[m];
                    haversine_meters(cs.lon, cs.lat, ms.lon, ms.lat, planet_radius) < min_sep
                });
                if too_close {
                    continue;
                }
                tally.promoted.push(cand);
                tally.existing_major.push(cand);
                tally.prov_count += 1.0;
            }
        }
    }

    /// Guarantee major interior river/savanna/agricultural towns achieve `'provincial'` status
    /// so kingdoms aren't governed exclusively from coastal ports: promotes inland towns of the
    /// polity whose settlements are `p_setts`, lowland ones first.
    fn promote_polity(&self, settlements: &mut [Settlement], p_setts: &[usize]) {
        if p_setts.len() < 3 {
            return;
        }
        let existing_major: Vec<usize> = p_setts
            .iter()
            .copied()
            .filter(|&i| {
                let t = settlements[i].administrative_tier;
                t == AdministrativeTier::Capital || t == AdministrativeTier::Provincial
            })
            .collect();
        let prov_count = existing_major
            .iter()
            .filter(|&&i| settlements[i].administrative_tier == AdministrativeTier::Provincial)
            .count() as f64;
        let desired_total_prov = f64::min(self.max_provincials_per_polity, f64::max(2.0, (p_setts.len() as f64 * 0.09).round()));
        if prov_count >= desired_total_prov {
            return;
        }

        let ext = polity_extent(settlements, p_setts, self.state.meta.planet_radius_meters);
        let inland_all = self.inland_towns(settlements, &ext, p_setts);
        let lowland_inland: Vec<usize> = inland_all.iter().copied().filter(|&i| self.is_lowland(settlements, i)).collect();
        let upland_fallback: Vec<usize> = inland_all.iter().copied().filter(|&i| !self.is_lowland(settlements, i)).collect();

        let target_sep = f64::max(self.base_town_spacing * 1.15, ext.span_meters * 0.22);
        let mut tally = SeatTally { prov_count, existing_major, promoted: Vec::new() };
        self.promote_from_pool(settlements, &lowland_inland, desired_total_prov, target_sep, &mut tally);
        let min_fallback_prov = f64::min(2.0, desired_total_prov);
        if tally.prov_count < min_fallback_prov {
            self.promote_from_pool(settlements, &upland_fallback, min_fallback_prov, target_sep, &mut tally);
        }
        for i in tally.promoted {
            settlements[i].administrative_tier = AdministrativeTier::Provincial;
        }
    }
}

/// Part of `generateSettlementsAndPolities`: promotes inland provincial seats, then stores the
/// settlements and polities in the state and subdivides the polities.
pub fn settlements_and_polities_promote_inland_seats(
    state: &mut WorldState,
    tp: SettlementsAndPolitiesTryPlaceCapital,
    pcb: SettlementsAndPolitiesPlaceCandidateBurg,
) {
    let SettlementsAndPolitiesTryPlaceCapital { polities, scores, mut settlements, .. } = tp;
    let SettlementsAndPolitiesPlaceCandidateBurg { base_town_spacing, max_provincials_per_polity, settlements_by_polity_id } =
        pcb;
    {
        let promotion = SeatPromotion { state: &*state, scores: &scores, base_town_spacing, max_provincials_per_polity };
        for p in &polities {
            let Some(p_setts) = settlements_by_polity_id.get(&p.id) else {
                continue;
            };
            promotion.promote_polity(&mut settlements, p_setts);
        }
    }
    for s in settlements.iter_mut() {
        if !s.pinned || s.culture_id == 0 {
            s.culture_id = state.cells.culture_id[s.cell_id as usize] as u32;
        }
    }
    state.polities = polities;
    state.settlements = settlements;
    generate_subdivisions(state);
}
