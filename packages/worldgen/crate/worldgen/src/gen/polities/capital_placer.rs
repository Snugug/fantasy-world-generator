//! Capital placement helper extracted from `try_place_capital.rs`.

use super::open_edge::OpenEdgeField;
use super::open_edge_ghosts::OpenEdgeGhosts;
use super::settlement_anchors::SettlementAnchors;
use super::create_stub_settlement::{create_stub_settlement, StubSite};
use super::resolve_settlement_anchor::{resolve_settlement_anchor, PALETTE, REGIMES};
use super::try_place_capital::first_living_culture_id;
use crate::core::{
    AdministrativeTier, Polity, PolityRegime, PolitySovereignty, Prng, Settlement, WorldState,
};
use crate::gen::cultures::is_cell_too_close;
use crate::gen::languages::resolve_culture_language_namebase;
use crate::gen::naming::{generate_burg_name, generate_polity_name, NameSet, PolityNameOptions};
use rustc_hash::FxHashSet;

/// The state the `tryPlaceCapital` closure captures.
pub(crate) struct CapitalPlacer<'a> {
    pub(crate) state: &'a WorldState,
    pub(crate) anchors: &'a SettlementAnchors,
    pub(crate) open_edge: &'a OpenEdgeField,
    pub(crate) edge_ghosts: &'a OpenEdgeGhosts,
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
    pub(crate) fn try_place_capital(
        &mut self,
        c: usize,
        spacing: f64,
        require_distinct_culture: bool,
        check_open_edge: bool,
    ) -> bool {
        let state = self.state;
        let cells = &state.cells;
        let meta = &state.meta;
        if !self.may_place(c, spacing, require_distinct_culture, check_open_edge) {
            return false;
        }
        let cell_culture = cells.culture_id[c] as u32;
        let [lon, lat] = resolve_settlement_anchor(state, c, self.anchors, self.open_edge);
        let sid = self.next_settlement_id;
        self.next_settlement_id += 1;
        let pid = self.next_polity_id;
        self.next_polity_id += 1;
        let first_living = first_living_culture_id(state);
        let dominant_culture_id = if cell_culture > 0 { cell_culture } else { first_living };
        let sub_cid = cells.substrate_culture_id[c] as u32;
        let sub_str = cells.substrate_strength[c];
        let use_substrate_toponym = sub_cid > 0 && sub_str >= 150 && self.toponym_rng.next_unit() < 0.55;
        let cap_namebase = resolve_culture_language_namebase(state, Some(dominant_culture_id));
        let burg_toponym_base =
            if use_substrate_toponym { resolve_culture_language_namebase(state, Some(sub_cid)) } else { cap_namebase };
        let cap_name = generate_burg_name(burg_toponym_base, self.rng, Some(&mut self.used_settlement_names));
        let regime = *self.rng.pick(&REGIMES);
        let is_city_state = regime == PolityRegime::Oligarchy
            && self.city_state_count == 0
            && self.target_capitals >= 5.0
            && self.rng.next_unit() < 0.25;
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
            sid, cap_name, StubSite { cell_id: c, lon, lat }, pid, cell_culture, meta.world_seed,
            AdministrativeTier::Capital,
        ));
        self.polities.push(sovereign_polity(pid, polity_name, regime, sid, dominant_culture_id));
        true
    }

    /// Whether `c` is free, clear of clipped dry map borders, far enough from both placed capitals
    /// and rank-gated off-map continuum ghosts, and (when asked) of a culture no capital holds yet.
    fn may_place(&self, c: usize, spacing: f64, require_distinct_culture: bool, check_open_edge: bool) -> bool {
        let state = self.state;
        if self.placed_cell_set.contains(&c) {
            return false;
        }
        if check_open_edge && self.open_edge.is_in_clipped_margin(c) {
            return false;
        }
        let cell_culture = state.cells.culture_id[c] as u32;
        if require_distinct_culture && (cell_culture == 0 || self.used_capital_cultures.contains(&cell_culture)) {
            return false;
        }
        if check_open_edge
            && self.edge_ghosts.blocks_cell(&state.mesh, c, spacing, state.meta.planet_radius_meters)
        {
            return false;
        }
        !is_cell_too_close(&state.mesh, c, &self.placed_cells, spacing, state.meta.planet_radius_meters)
    }
}

/// A new sovereign polity, with no official languages or religions yet.
fn sovereign_polity(pid: u32, name: String, regime: PolityRegime, capital_settlement_id: u32, dominant_culture_id: u32) -> Polity {
    Polity {
        id: pid,
        name,
        color_hex: PALETTE[((pid - 1) as usize) % PALETTE.len()].to_string(),
        sovereignty: PolitySovereignty::Sovereign,
        suzerain_polity_id: None,
        regime,
        capital_settlement_id,
        dominant_culture_id,
        official_language_ids: Vec::new(),
        official_religion_ids: Vec::new(),
        state_religion_id: None,
        pinned: false,
    }
}
