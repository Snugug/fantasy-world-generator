//! Capital placement helper extracted from `try_place_capital.rs`.

use super::create_stub_settlement::create_stub_settlement;
use super::resolve_settlement_anchor::{resolve_settlement_anchor, PALETTE, REGIMES};
use super::try_place_capital::first_living_culture_id;
use crate::core::{
    AdministrativeTier, Polity, PolityRegime, PolitySovereignty, Prng, Settlement, WorldState,
};
use crate::gen::cultures::is_cell_too_close;
use crate::gen::languages::resolve_culture_language_namebase;
use crate::gen::naming::{generate_burg_name, generate_polity_name, NameSet, PolityNameOptions};
use rustc_hash::{FxHashMap, FxHashSet};

/// The state the `tryPlaceCapital` closure captures.
pub(crate) struct CapitalPlacer<'a> {
    pub(crate) state: &'a WorldState,
    pub(crate) river_mouth_by_cell: &'a FxHashMap<usize, [f64; 2]>,
    pub(crate) rng: &'a mut Prng,
    pub(crate) toponym_rng: &'a mut Prng,
    pub(crate) placed_cells: Vec<usize>,
    pub(crate) placed_cell_set: FxHashSet<usize>,
    pub(crate) settlements: Vec<Settlement>,
    pub(crate) polities: Vec<Polity>,
    pub(crate) used_settlement_names: NameSet,
    pub(crate) used_polity_names: NameSet,
    pub(crate) next_settlement_id: u32,
    pub(crate) next_polity_id: u32,
    pub(crate) city_state_count: u32,
    pub(crate) target_capitals: f64,
    pub(crate) used_capital_cultures: FxHashSet<u32>,
}

impl CapitalPlacer<'_> {
    pub(crate) fn try_place_capital(&mut self, c: usize, spacing: f64, require_distinct_culture: bool) -> bool {
        let state = self.state;
        let cells = &state.cells;
        let meta = &state.meta;
        if self.placed_cell_set.contains(&c) {
            return false;
        }
        let cell_culture = cells.culture_id[c] as u32;
        if require_distinct_culture && (cell_culture == 0 || self.used_capital_cultures.contains(&cell_culture)) {
            return false;
        }
        if is_cell_too_close(&state.mesh, c, &self.placed_cells, spacing, meta.planet_radius_meters) {
            return false;
        }

        let [lon, lat] = resolve_settlement_anchor(state, c, self.river_mouth_by_cell);
        let sid = self.next_settlement_id;
        self.next_settlement_id += 1;
        let pid = self.next_polity_id;
        self.next_polity_id += 1;
        let first_living = first_living_culture_id(state);
        let dominant_culture_id = if cell_culture > 0 { cell_culture } else { first_living };
        let sub_cid = cells.substrate_culture_id[c] as u32;
        let sub_str = cells.substrate_strength[c];
        let use_substrate_toponym = sub_cid > 0 && sub_str >= 150 && self.toponym_rng.next() < 0.55;
        let cap_namebase = resolve_culture_language_namebase(state, Some(dominant_culture_id));
        let burg_toponym_base =
            if use_substrate_toponym { resolve_culture_language_namebase(state, Some(sub_cid)) } else { cap_namebase };
        let cap_name = generate_burg_name(burg_toponym_base, self.rng, Some(&mut self.used_settlement_names));
        let regime = *self.rng.pick(&REGIMES);
        let is_city_state = regime == PolityRegime::Oligarchy
            && self.city_state_count == 0
            && self.target_capitals >= 5.0
            && self.rng.next() < 0.25;
        if is_city_state {
            self.city_state_count += 1;
        }

        if dominant_culture_id > 0 {
            self.used_capital_cultures.insert(dominant_culture_id);
        }

        let (polity_name, _) = generate_polity_name(
            cap_namebase,
            regime,
            &cap_name,
            self.rng,
            PolityNameOptions { is_city_state, used_names: Some(&mut self.used_polity_names) },
        );

        self.placed_cells.push(c);
        self.placed_cell_set.insert(c);
        self.settlements.push(create_stub_settlement(
            sid,
            cap_name,
            c,
            lon,
            lat,
            pid,
            cell_culture,
            meta.world_seed,
            AdministrativeTier::Capital,
        ));
        self.polities.push(Polity {
            id: pid,
            name: polity_name,
            color_hex: PALETTE[((pid - 1) as usize) % PALETTE.len()].to_string(),
            sovereignty: PolitySovereignty::Sovereign,
            suzerain_polity_id: None,
            regime,
            capital_settlement_id: sid,
            dominant_culture_id,
            official_language_ids: Vec::new(),
            official_religion_ids: Vec::new(),
            state_religion_id: None,
            pinned: false,
        });
        true
    }
}
