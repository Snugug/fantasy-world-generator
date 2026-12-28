//! Founding polity capitals: pinned capitals first, then one per polity on the most habitable
//! candidate cells.

use super::capital_placer::CapitalPlacer;
use super::open_edge::{map_area_sq_meters, OpenEdgeField};
use super::open_edge_ghosts::OpenEdgeGhosts;
use super::resolve_settlement_anchor::is_coastal_land_cell;
use super::settlement_anchors::SettlementAnchors;
use super::try_place_capital::max_neighbor_elev;
use crate::core::{Polity, PolitySovereignty, Prng, Settlement, WorldState};
use crate::gen::naming::NameSet;
use rustc_hash::FxHashSet;

/// The cultures that already hold a pinned polity's capital.
fn pinned_capital_cultures(state: &WorldState, polities: &[Polity], settlements: &[Settlement]) -> FxHashSet<u32> {
    let mut used_capital_cultures: FxHashSet<u32> = FxHashSet::default();
    for p in polities {
        if p.dominant_culture_id > 0 {
            used_capital_cultures.insert(p.dominant_culture_id);
        } else if let Some(cap) = settlements.iter().find(|s| s.id == p.capital_settlement_id) {
            let cc = state.cells.culture_id[cap.cell_id as usize] as u32;
            if cc > 0 {
                used_capital_cultures.insert(cc);
            }
        }
    }
    used_capital_cultures
}

/// Places capitals on the best `candidates` until there are `target_capitals` polities: first
/// each in a distinct culture (every third one inland, in rich lowland), then wherever spacing
/// allows, then at closer spacing.
fn place_capitals(placer: &mut CapitalPlacer<'_>, candidates: &[usize], scores: &[f32], cap_spacing: f64) {
    let state = placer.state;
    let target_capitals = placer.target_capitals;
    while (placer.polities.len() as f64) < target_capitals {
        let mut placed = false;
        if placer.polities.len() % 3 == 1 {
            for &c in candidates {
                if !is_coastal_land_cell(state, c)
                    && state.cells.elevation_meters[c] as f64 <= 350.0
                    && max_neighbor_elev(state, c) <= 500.0
                    && scores[c] as f64 >= 0.95
                    && placer.try_place_capital(c, cap_spacing, true, true)
                {
                    placed = true;
                    break;
                }
            }
        }
        if !placed {
            for &c in candidates {
                if placer.try_place_capital(c, cap_spacing, true, true) {
                    placed = true;
                    break;
                }
            }
        }
        if !placed {
            break;
        }
    }
    for (spacing, check_open_edge) in [
        (cap_spacing, true),
        (cap_spacing * 0.6, true),
        (cap_spacing * 0.45, false),
    ] {
        if (placer.polities.len() as f64) >= target_capitals {
            break;
        }
        for &c in candidates {
            if placer.polities.len() as f64 >= target_capitals {
                break;
            }
            placer.try_place_capital(c, spacing, false, check_open_edge);
        }
    }
}

/// Optional vassal relation when >= 5 polities exist
fn mark_vassal(polities: &mut [Polity]) {
    if polities.len() >= 5 {
        let suzerain_id = polities[0].id;
        let last = polities.len() - 1;
        let vassal = &mut polities[last];
        if !vassal.pinned {
            vassal.sovereignty = PolitySovereignty::Vassal;
            vassal.suzerain_polity_id = Some(suzerain_id);
        }
    }
}

/// The settlements and polities once every capital is placed (the pinned ones first).
pub(super) struct PlacedCapitals {
    pub(super) placed_cells: Vec<usize>,
    pub(super) placed_cell_set: FxHashSet<usize>,
    pub(super) settlements: Vec<Settlement>,
    pub(super) polities: Vec<Polity>,
    pub(super) used_settlement_names: NameSet,
    pub(super) next_settlement_id: u32,
}

/// The world's own random streams and the anchors capitals are placed with.
pub(super) struct CapitalTools<'a> {
    pub(super) anchors: &'a SettlementAnchors,
    pub(super) open_edge: &'a OpenEdgeField,
    pub(super) rng: &'a mut Prng,
    pub(super) toponym_rng: &'a mut Prng,
}

/// 1. Place Polity Capitals, anchored in distinct cultural heartlands where possible
pub(super) fn found_capitals(state: &WorldState, tools: CapitalTools<'_>, candidates: &[usize], scores: &[f32], diag_meters: f64) -> PlacedCapitals {
    let polity_count = state.meta.params.polity_count as f64;
    let cap_spacing = diag_meters / f64::max(3.0, polity_count * 1.35);
    let settlements: Vec<Settlement> = state.settlements.iter().filter(|s| s.pinned).cloned().collect();
    let polities: Vec<Polity> = state.polities.iter().filter(|p| p.pinned).cloned().collect();
    let mut placed_cells: Vec<usize> = Vec::new();
    let mut placed_cell_set: FxHashSet<usize> = FxHashSet::default();
    for s in &settlements {
        placed_cells.push(s.cell_id as usize);
        placed_cell_set.insert(s.cell_id as usize);
    }
    let used_settlement_names: NameSet = settlements.iter().map(|s| s.name.clone()).collect();
    let used_polity_names: NameSet = polities.iter().map(|p| p.name.clone()).collect();
    let next_settlement_id = settlements.iter().fold(0, |m, s| m.max(s.id)) + 1;
    let next_polity_id = polities.iter().fold(0, |m, p| m.max(p.id)) + 1;
    let target_capitals = f64::min(polity_count, f64::max(1.0, (candidates.len() as f64 / 8.0).floor()));
    let edge_ghosts = if tools.open_edge.has_open_edge() {
        let hab_area_m2 = map_area_sq_meters(state) * (candidates.len() as f64 / f64::max(1.0, state.mesh.cell_count as f64));
        let d_nn_cap = (hab_area_m2 / f64::max(1.0, target_capitals)).sqrt();
        OpenEdgeGhosts::build_with_inset(state, d_nn_cap, 0.35, "open-edge:capital-ghosts")
    } else {
        OpenEdgeGhosts::empty()
    };
    let used_capital_cultures = pinned_capital_cultures(state, &polities, &settlements);
    let mut placer = CapitalPlacer {
        state,
        anchors: tools.anchors,
        open_edge: tools.open_edge,
        edge_ghosts: &edge_ghosts,
        rng: tools.rng,
        toponym_rng: tools.toponym_rng,
        placed_cells,
        placed_cell_set,
        settlements,
        polities,
        used_settlement_names,
        used_polity_names,
        next_settlement_id,
        next_polity_id,
        city_state_count: 0,
        target_capitals,
        used_capital_cultures,
    };
    place_capitals(&mut placer, candidates, scores, cap_spacing);
    let CapitalPlacer {
        placed_cells,
        placed_cell_set,
        settlements,
        mut polities,
        used_settlement_names,
        next_settlement_id,
        ..
    } = placer;
    mark_vassal(&mut polities);
    PlacedCapitals { placed_cells, placed_cell_set, settlements, polities, used_settlement_names, next_settlement_id }
}
