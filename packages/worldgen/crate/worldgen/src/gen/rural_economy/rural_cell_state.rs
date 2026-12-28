//! Rural cell state (`RuralCellState`, `prepare_rural_cell_state`) for rural economy.

use super::cell_precompute::{precompute_rural_cells, CellPrecompute};
use super::classify_land_use::classify_rural_land_use;
use super::generate_rural_economy::PinnedRuralState;
use crate::core::{create_prng, derive_seed, haversine_meters, GeoBounds, Prng, WorldState};
use crate::gen::polities::open_edge::{map_short_span_meters, OpenEdgeField};
use rustc_hash::FxHashMap;

/// Precomputed cell fields, lookup tables, and RNG state for rural economy generation. Maps keep
/// indexes into `state.cultures` / `state.namebases` / `state.settlements`.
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
    pub open_edge: OpenEdgeField,
    pub rng: Prng,
    pub seed: u32,
    pub slope_grade: Vec<f32>,
    pub smoothed: Vec<u8>,
    /// Indexes into `state.settlements`, sorted by id.
    pub sorted_settlements: Vec<usize>,
    pub touches_coast: Vec<u8>,
    pub touches_salt_lake: Vec<u8>,
}

/// Precomputes cell metrics, classifies macro rural land use, and builds lookup tables.
pub(super) fn prepare_rural_cell_state(state: &mut WorldState, pinned: &PinnedRuralState) -> RuralCellState {
    let n = pinned.n;
    let mut land_use = state.cells.rural_land_use.take().expect("ruralLandUse");
    let seed = derive_seed(state.meta.world_seed as f64, "rural-economy:v1");
    let rng = create_prng(seed);
    let culture_by_id: FxHashMap<u32, usize> =
        state.cultures.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
    let namebase_by_id: FxHashMap<String, usize> =
        state.namebases.iter().enumerate().map(|(i, nb)| (nb.id.clone(), i)).collect();
    let default_nb = (!state.namebases.is_empty()).then_some(0);
    let b = state.meta.bounds.clone();
    let diag_meters = haversine_meters(b.min_lon, b.min_lat, b.max_lon, b.max_lat, state.meta.planet_radius_meters);
    let short_span_m = map_short_span_meters(state);
    let open_edge = OpenEdgeField::build(state, diag_meters * 0.25, short_span_m * 0.008);
    let pre = precompute_rural_cells(state, n);
    let has_tectonics = !state.tectonic_plates.is_empty();
    let has_seismic = state.cells.seismic_hazard.len() == n;
    classify_rural_land_use(state, &mut land_use, seed, has_seismic, &culture_by_id, &pre);
    let CellPrecompute {
        on_land_route,
        on_drawn_river: _,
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
        open_edge,
        rng,
        seed,
        slope_grade,
        smoothed,
        sorted_settlements,
        touches_coast,
        touches_salt_lake,
    }
}
