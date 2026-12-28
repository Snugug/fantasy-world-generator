//! What `settlementsAndPolitiesPlaceCandidateBurg` hands on.

use super::create_stub_settlement::{create_stub_settlement, StubSite};
use super::enforce_polity_culture_majority::enforce_polity_culture_majority;
use super::name_hydro_and_volcanoes::assign_river_waterfall_and_volcano_names;
use super::open_edge::map_short_span_meters;
use super::open_edge_ghosts::OpenEdgeGhosts;
use super::resolve_settlement_anchor::{is_coastal_land_cell, resolve_settlement_anchor, terrain_expansion_multiplier};
use super::try_place_capital::{first_living_culture_id, SettlementsAndPolitiesTryPlaceCapital};
use crate::core::{haversine_meters, AdministrativeTier, WorldState, PIN_POLITY};
use crate::gen::cultures::is_cell_too_close;
use crate::gen::languages::resolve_culture_language_namebase;
use crate::gen::naming::generate_burg_name;
use rustc_hash::FxHashMap;
use std::collections::BTreeMap;

/// What `settlementsAndPolitiesPlaceCandidateBurg` hands on.
pub struct SettlementsAndPolitiesPlaceCandidateBurg {
    pub base_town_spacing: f64,
    pub max_provincials_per_polity: usize,
    /// `settlementsByPolityId`: polity id -> indices into `settlements`, in insertion order.
    pub settlements_by_polity_id: BTreeMap<u32, Vec<usize>>,
}

/// Grows each polity outwards from its capital over the cells it can reach most cheaply, within
/// its budget (a Dijkstra flood over terrain and culture costs).
fn expand_polity_territories(state: &mut WorldState, tp: &mut SettlementsAndPolitiesTryPlaceCapital) {
    let planet_radius = state.meta.planet_radius_meters;
    while let Some((curr_cell, curr_cost)) = tp.heap.pop() {
        let curr_cell = curr_cell as usize;
        if curr_cost > tp.best_cost[curr_cell] + 1e-4 {
            continue;
        }

        let pid = tp.owner_polity[curr_cell] as u32;
        let max_budget =
            if tp.is_city_state_map.get(&pid).copied().unwrap_or(false) { tp.diag_meters * 0.16 } else { tp.diag_meters * 3.1 };
        if curr_cost > max_budget {
            continue;
        }

        let dom_culture = tp.dominant_culture_by_polity.get(&pid).copied().unwrap_or(0);
        let s = state.mesh.cell_neighbor_offsets[curr_cell] as usize;
        let e = state.mesh.cell_neighbor_offsets[curr_cell + 1] as usize;
        for i in s..e {
            let nb = state.mesh.cell_neighbor_ids[i] as usize;
            let cells = &state.cells;
            let is_dry_land = cells.elevation_meters[nb] as f64 >= 0.0 && cells.waterbody_id[nb] == -1;
            if is_dry_land && (cells.pinned_mask[nb] & PIN_POLITY) != 0 {
                continue;
            }

            let mesh = &state.mesh;
            let step_dist = haversine_meters(
                mesh.cell_lon[curr_cell] as f64,
                mesh.cell_lat[curr_cell] as f64,
                mesh.cell_lon[nb] as f64,
                mesh.cell_lat[nb] as f64,
                planet_radius,
            );
            let mut mult = terrain_expansion_multiplier(state, curr_cell, nb, tp.major_river_flux);
            if is_dry_land && dom_culture > 0 {
                let nb_culture = cells.culture_id[nb] as u32;
                if nb_culture > 0 {
                    mult *= if nb_culture == dom_culture { 0.90 } else { 1.42 };
                }
            }
            let next_cost = curr_cost + step_dist * mult;

            if next_cost <= max_budget && next_cost < tp.best_cost[nb] {
                tp.best_cost[nb] = next_cost;
                tp.owner_polity[nb] = pid as u16;
                if is_dry_land {
                    state.cells.polity_id[nb] = pid as u16;
                }
                tp.heap.push(nb as u32, next_cost);
            }
        }
    }
}

/// The running tallies and thresholds that decide each new burg's administrative tier and name.
struct BurgPlacer<'a> {
    state: &'a WorldState,
    provincial_count_by_polity: FxHashMap<u32, usize>,
    municipal_count: usize,
    max_provincials_per_polity: usize,
    max_municipals_total: usize,
    capital_is_coastal_by_polity: FxHashMap<u32, bool>,
    coastal_prov_count_by_polity: FxHashMap<u32, usize>,
    top40_hab_threshold: f64,
    fallback_living_culture_id: u32,
}

/// Whether each polity's capital stands on the coast.
fn coastal_capitals(state: &WorldState, tp: &SettlementsAndPolitiesTryPlaceCapital) -> FxHashMap<u32, bool> {
    // `new Map(settlements.map((s) => [s.id, s]))`: the last settlement with an id wins.
    let mut capital_by_settlement_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, s) in tp.settlements.iter().enumerate() {
        capital_by_settlement_id.insert(s.id, i);
    }
    let mut capital_is_coastal_by_polity: FxHashMap<u32, bool> = FxHashMap::default();
    for p in &tp.polities {
        if let Some(&ci) = capital_by_settlement_id.get(&p.capital_settlement_id) {
            capital_is_coastal_by_polity.insert(p.id, is_coastal_land_cell(state, tp.settlements[ci].cell_id as usize));
        }
    }
    capital_is_coastal_by_polity
}

impl<'a> BurgPlacer<'a> {
    /// Counts the provincial and municipal seats already placed and sets the caps on more.
    fn new(state: &'a WorldState, tp: &SettlementsAndPolitiesTryPlaceCapital) -> Self {
        let candidates = &tp.candidates;
        let target_settlement_count = tp.target_settlement_count;
        let mut provincial_count_by_polity: FxHashMap<u32, usize> = FxHashMap::default();
        let mut municipal_count = 0usize;
        for s in &tp.settlements {
            if s.administrative_tier == AdministrativeTier::Provincial {
                *provincial_count_by_polity.entry(s.polity_id).or_insert(0) += 1;
            } else if s.administrative_tier == AdministrativeTier::Municipal {
                municipal_count += 1;
            }
        }
        let polity_len = tp.polities.len() as f64;
        let max_provincials_per_polity =
            crate::math::clamp_nan_lo(((target_settlement_count / f64::max(1.0, polity_len)) * 0.085).round(), 3.0, 6.0) as usize;
        let max_municipals_total = f64::max(polity_len * 3.0, (target_settlement_count * 0.34).round()) as usize;
        let capital_is_coastal_by_polity = coastal_capitals(state, tp);
        let mut coastal_prov_count_by_polity: FxHashMap<u32, usize> = FxHashMap::default();
        for s in &tp.settlements {
            if s.administrative_tier == AdministrativeTier::Provincial && is_coastal_land_cell(state, s.cell_id as usize) {
                *coastal_prov_count_by_polity.entry(s.polity_id).or_insert(0) += 1;
            }
        }
        let top40_hab_threshold = if !candidates.is_empty() {
            let idx = f64::min(candidates.len() as f64 - 1.0, (candidates.len() as f64 * 0.4).floor()) as usize;
            tp.scores[candidates[idx]] as f64
        } else {
            0.0
        };
        let fallback_living_culture_id = first_living_culture_id(state);
        BurgPlacer {
            state,
            provincial_count_by_polity,
            municipal_count,
            max_provincials_per_polity,
            max_municipals_total,
            capital_is_coastal_by_polity,
            coastal_prov_count_by_polity,
            top40_hab_threshold,
            fallback_living_culture_id,
        }
    }

    /// The tier of a new burg at `c` in polity `pid`: provincial while the polity has room for
    /// one (and for a coastal one, on the coast), else municipal while the world has room.
    fn claim_tier(&mut self, pid: u32, c: usize, score: f64) -> AdministrativeTier {
        let prov_count = self.provincial_count_by_polity.get(&pid).copied().unwrap_or(0);
        let c_is_coastal = is_coastal_land_cell(self.state, c);
        let coastal_prov_count = self.coastal_prov_count_by_polity.get(&pid).copied().unwrap_or(0);
        let max_coastal_prov = if self.capital_is_coastal_by_polity.get(&pid).copied().unwrap_or(false) { 1 } else { 2 };
        let mut tier = AdministrativeTier::None;
        if pid > 0
            && prov_count < self.max_provincials_per_polity
            && score > 0.65
            && (!c_is_coastal || coastal_prov_count < max_coastal_prov)
        {
            tier = AdministrativeTier::Provincial;
            self.provincial_count_by_polity.insert(pid, prov_count + 1);
            if c_is_coastal {
                self.coastal_prov_count_by_polity.insert(pid, coastal_prov_count + 1);
            }
        } else if self.municipal_count < self.max_municipals_total && score > 0.52 {
            tier = AdministrativeTier::Municipal;
            self.municipal_count += 1;
        }
        tier
    }

    /// Names a new burg at `c` from its culture's namebase, or sometimes, for a notable burg,
    /// from the substrate culture's.
    fn name_burg(&self, tp: &mut SettlementsAndPolitiesTryPlaceCapital, c: usize, tier: AdministrativeTier, score: f64) -> String {
        let state = self.state;
        let cells = &state.cells;
        let top40_hab_threshold = self.top40_hab_threshold;
        let fallback_living_culture_id = self.fallback_living_culture_id;
        let burg_culture_id = cells.culture_id[c] as u32;
        let sub_cid = cells.substrate_culture_id[c] as u32;
        let sub_str = cells.substrate_strength[c];
        let use_substrate_toponym = sub_cid > 0
            && sub_str >= 150
            && (tier == AdministrativeTier::Provincial || score >= top40_hab_threshold)
            && tp.toponym_rng.next_unit() < 0.55;
        let burg_namebase = resolve_culture_language_namebase(
            state,
            Some(if use_substrate_toponym {
                sub_cid
            } else if burg_culture_id > 0 {
                burg_culture_id
            } else {
                fallback_living_culture_id
            }),
        );
        generate_burg_name(burg_namebase, &mut tp.rng, Some(&mut tp.used_settlement_names))
    }

    /// Places a burg on the candidate cell `c`.
    fn place(&mut self, tp: &mut SettlementsAndPolitiesTryPlaceCapital, c: usize) {
        let state = self.state;
        let cells = &state.cells;
        let [lon, lat] = resolve_settlement_anchor(state, c, &tp.anchors);
        let pid = cells.polity_id[c] as u32;
        let score = tp.scores[c] as f64;
        let tier = self.claim_tier(pid, c, score);
        let burg_culture_id = cells.culture_id[c] as u32;
        let burg_name = self.name_burg(tp, c, tier, score);

        tp.placed_cells.push(c);
        tp.placed_cell_set.insert(c);
        let sid = tp.next_settlement_id;
        tp.next_settlement_id += 1;
        tp.settlements.push(create_stub_settlement(
            sid, burg_name, StubSite { cell_id: c, lon, lat }, pid, burg_culture_id, state.meta.world_seed, tier,
        ));
    }

    /// Places burgs on the unused `candidates` (best first) that keep Ripley-corrected `spacing`
    /// from every placed cell and clear the off-map phantom halo `ghosts` (preventing straight-line
    /// bead crystallization along clipped dry borders), until there are `cap` settlements.
    #[allow(clippy::too_many_arguments)]
    fn place_spaced(
        &mut self,
        tp: &mut SettlementsAndPolitiesTryPlaceCapital,
        candidates: &[usize],
        spacing: f64,
        cap: f64,
        ghosts: &OpenEdgeGhosts,
        ghost_scale: f64,
        allow_clipped_frame: bool,
        eligible: impl Fn(&SettlementsAndPolitiesTryPlaceCapital, usize) -> bool,
    ) {
        let state = self.state;
        let mesh = &state.mesh;
        let planet_radius = state.meta.planet_radius_meters;
        for &c in candidates {
            if tp.settlements.len() as f64 >= cap {
                break;
            }
            if tp.placed_cell_set.contains(&c) {
                continue;
            }
            if !allow_clipped_frame && tp.open_edge.is_in_clipped_margin(c) {
                continue;
            }
            if !eligible(tp, c) {
                continue;
            }
            if ghost_scale > 0.0 && ghosts.blocks_cell(mesh, c, ghost_scale, planet_radius) {
                continue;
            }
            let eff_spacing = spacing * tp.open_edge.ripley_multiplier(c, spacing);
            if is_cell_too_close(mesh, c, &tp.placed_cells, eff_spacing, planet_radius) {
                continue;
            }
            self.place(tp, c);
        }
    }
}

/// `settlementsByPolityId`: the settlements of each polity, in placement order.
fn settlements_by_polity(tp: &SettlementsAndPolitiesTryPlaceCapital) -> BTreeMap<u32, Vec<usize>> {
    let mut settlements_by_polity_id: BTreeMap<u32, Vec<usize>> = BTreeMap::new();
    for (i, s) in tp.settlements.iter().enumerate() {
        if s.polity_id == 0 {
            continue;
        }
        settlements_by_polity_id.entry(s.polity_id).or_default().push(i);
    }
    settlements_by_polity_id
}

/// Expands polity territories, enforces cultural majority, names hydrography/volcanoes, and places
/// secondary provincial and municipal settlements.
pub fn settlements_and_polities_place_candidate_burg(
    state: &mut WorldState,
    tp: &mut SettlementsAndPolitiesTryPlaceCapital,
) -> SettlementsAndPolitiesPlaceCandidateBurg {
    let n = tp.n;
    let world_seed = state.meta.world_seed;
    expand_polity_territories(state, tp);
    // Enforce > 50% primary culture share per unpinned polity around its capital core
    enforce_polity_culture_majority(state, &mut tp.polities, &tp.settlements, &tp.best_cost);
    assign_river_waterfall_and_volcano_names(state, &tp.settlements, n, world_seed);
    // 3. Place secondary settlements (provincial -> municipal -> none) with adaptive landmass spacing
    //    AND dedicated Christaller agricultural market-town distribution across fertile inland plains/savannas
    let state: &WorldState = state;
    let candidates = &tp.candidates;
    let target_settlement_count = tp.target_settlement_count;
    let habitable_area_frac = f64::max(0.06, candidates.len() as f64 / f64::max(1.0, n as f64)).sqrt();
    let base_town_spacing =
        (tp.diag_meters * habitable_area_frac) / f64::max(8.0, f64::max(1.0, target_settlement_count).sqrt() * 1.85);
    let mut placer = BurgPlacer::new(state, tp);
    let candidates = tp.candidates.clone();
    let ghost_radius = base_town_spacing.max(map_short_span_meters(state) * 0.044);
    let ghosts = OpenEdgeGhosts::build(state, ghost_radius, "open-edge:settlement-ghosts");
    // Stage 3A: Sparse regional hubs followed by interior agricultural market-towns (non-river, non-coast)
    if (tp.settlements.len() as f64) < target_settlement_count {
        let spacing0 = base_town_spacing * 0.95;
        placer.place_spaced(tp, &candidates, spacing0, target_settlement_count, &ghosts, 1.0, false, |_, _| true);
    }
    let hinterland_cap = (target_settlement_count * 0.78).floor();
    if (tp.settlements.len() as f64) < hinterland_cap {
        let market_spacing = base_town_spacing * 0.74;
        placer.place_spaced(tp, &candidates, market_spacing, hinterland_cap, &ghosts, 0.96, false, |tp, c| {
            !((tp.scores[c] as f64) < 0.58
                || state.cells.runoff_flux[c] as f64 >= 8.0
                || is_coastal_land_cell(state, c))
        });
    }
    // Stage 3B: Relax spacing to fill out exact targetSettlementCount while keeping the off-map
    // phantom halo intact so interior valleys fill before clipped borders ever form straight beads.
    for factor in [0.72, 0.52, 0.36, 0.22, 0.12, 0.06] {
        if tp.settlements.len() as f64 >= target_settlement_count {
            break;
        }
        let spacing = base_town_spacing * factor;
        let g_scale = if factor >= 0.22 { 0.94 } else { 0.78 };
        placer.place_spaced(tp, &candidates, spacing, target_settlement_count, &ghosts, g_scale, false, |_, _| true);
    }
    if (tp.settlements.len() as f64) < target_settlement_count {
        placer.place_spaced(tp, &candidates, 0.0, target_settlement_count, &ghosts, 0.0, true, |_, _| true);
    }
    // Guarantee major interior river/savanna/agricultural towns achieve `'provincial'` status
    // so kingdoms aren't governed exclusively from coastal ports.
    let settlements_by_polity_id = settlements_by_polity(tp);
    let max_provincials_per_polity = placer.max_provincials_per_polity;
    SettlementsAndPolitiesPlaceCandidateBurg { base_town_spacing, max_provincials_per_polity, settlements_by_polity_id }
}
