//! Rural cell state (`RuralCellState`, `prepare_rural_cell_state`) for rural economy.

use super::cell_precompute::{precompute_rural_cells, CellPrecompute};
use super::classify_land_use::classify_rural_land_use;
use super::generate_rural_economy_args::GenerateRuralEconomyArgs;
use super::routes::RuralEconomyRoutes;
use crate::core::{create_prng, derive_seed, GeoBounds, Prng};
use rustc_hash::FxHashMap;

/// Part of `generateRuralEconomy`: the values `ruralEconomyB` creates. Maps keep indexes into
/// `state.cultures` / `state.namebases` / `state.settlements` (lookups only).
pub struct RuralCellState {
    pub b: GeoBounds,
    pub counts: Vec<u16>,
    pub culture_by_id: FxHashMap<u32, usize>,
    pub default_nb: Option<usize>,
    pub flow_angle: Vec<f32>,
    pub has_seismic: bool,
    pub has_tectonics: bool,
    pub hop_dist: Vec<u8>,
    pub is_settlement_cell: Vec<u8>,
    pub namebase_by_id: FxHashMap<String, usize>,
    pub nearest_sett_id: Vec<i32>,
    pub on_land_route: Vec<u8>,
    pub rng: Prng,
    pub seed: u32,
    pub slope_grade: Vec<f32>,
    pub smoothed: Vec<u8>,
    /// Indexes into `state.settlements`, sorted by id.
    pub sorted_settlements: Vec<usize>,
    pub touches_coast: Vec<u8>,
    pub touches_salt_lake: Vec<u8>,
}

/// Part of `generateRuralEconomy`: `seed`, `rng`, `cultureById`, `namebaseById`, `settlementById`,
/// `defaultNb` and what goes with them.
pub fn prepare_rural_cell_state(args: &mut GenerateRuralEconomyArgs, routes_part: &RuralEconomyRoutes) -> RuralCellState {
    let state = &mut *args.state;
    let n = routes_part.n;
    let mut land_use = state.cells.rural_land_use.take().expect("ruralLandUse");
    let seed = derive_seed(state.meta.world_seed as f64, "rural-economy:v1");
    let rng = create_prng(seed);
    let culture_by_id: FxHashMap<u32, usize> =
        state.cultures.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
    let namebase_by_id: FxHashMap<String, usize> =
        state.namebases.iter().enumerate().map(|(i, nb)| (nb.id.clone(), i)).collect();
    let default_nb = (!state.namebases.is_empty()).then_some(0);
    let b = state.meta.bounds.clone();
    let pre = precompute_rural_cells(state, n);
    let has_tectonics = !state.tectonic_plates.is_empty();
    let has_seismic = state.cells.seismic_hazard.len() == n;
    classify_rural_land_use(state, &mut land_use, seed, has_seismic, &culture_by_id, &pre);
    let CellPrecompute {
        on_land_route,
        hop_dist,
        nearest_sett_id,
        is_settlement_cell,
        sorted_settlements,
        slope_grade,
        touches_coast,
        touches_salt_lake,
        flow_angle,
    } = pre;
    // 5. Light 1-pass majority smoothing over non-pinned rural cells to eliminate single-cell speckles
    let smoothed = land_use.to_vec();
    let counts = vec![0u16; 9];
    state.cells.rural_land_use = Some(land_use);
    RuralCellState {
        b,
        counts,
        culture_by_id,
        default_nb,
        flow_angle,
        has_seismic,
        has_tectonics,
        hop_dist,
        is_settlement_cell,
        namebase_by_id,
        nearest_sett_id,
        on_land_route,
        rng,
        seed,
        slope_grade,
        smoothed,
        sorted_settlements,
        touches_coast,
        touches_salt_lake,
    }
}
