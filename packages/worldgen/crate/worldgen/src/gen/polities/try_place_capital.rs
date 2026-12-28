//! Try place capital (`SettlementsAndPolitiesTryPlaceCapital`, `max_neighbor_elev`, `first_living_culture_id`) for polities.

use super::open_edge::OpenEdgeField;
use super::settlement_anchors::SettlementAnchors;
use super::found_capitals::{found_capitals, CapitalTools};
use super::resolve_settlement_anchor::compute_auto_settlement_count;
use crate::core::{
    create_prng, derive_seed, haversine_meters, is_living_culture, Polity, Prng, Settlement, SettlementCountParam,
    WorldState, PIN_POLITY,
};
use crate::gen::cultures::{generate_cultures, score_cell_habitability};
use crate::gen::min_heap::MinHeap;
use crate::gen::namebases::clone_built_in_namebases;
use crate::gen::naming::NameSet;
use rustc_hash::{FxHashMap, FxHashSet};

/// What `settlementsAndPolitiesTryPlaceCapital` hands on (`meta`, `mesh`, `cells` are read from the state).
pub struct SettlementsAndPolitiesTryPlaceCapital {
    pub best_cost: Vec<f64>,
    pub candidates: Vec<usize>,
    pub diag_meters: f64,
    pub dominant_culture_by_polity: FxHashMap<u32, u32>,
    pub heap: MinHeap,
    pub is_city_state_map: FxHashMap<u32, bool>,
    pub major_river_flux: f64,
    pub n: usize,
    pub next_settlement_id: u32,
    pub owner_polity: Vec<u16>,
    pub placed_cell_set: FxHashSet<usize>,
    pub placed_cells: Vec<usize>,
    pub polities: Vec<Polity>,
    /// The river mouths and the river vertices and shoreline points settlements anchor to.
    pub anchors: SettlementAnchors,
    /// Clipped dry map-boundary distances and Ripley equal-area spacing correction.
    pub open_edge: OpenEdgeField,
    pub rng: Prng,
    pub scores: Vec<f32>,
    pub settlements: Vec<Settlement>,
    pub target_settlement_count: f64,
    pub toponym_rng: Prng,
    pub used_settlement_names: NameSet,
}

/// `maxNeighborElev`.
pub fn max_neighbor_elev(state: &WorldState, c: usize) -> f64 {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let s = mesh.cell_neighbor_offsets[c] as usize;
    let e = mesh.cell_neighbor_offsets[c + 1] as usize;
    let mut m = cells.elevation_meters[c] as f64;
    for i in s..e {
        let ne = cells.elevation_meters[mesh.cell_neighbor_ids[i] as usize] as f64;
        if ne > m {
            m = ne;
        }
    }
    m
}

/// `state.cultures.find(isLivingCulture)?.id ?? state.cultures[0]?.id ?? 0`.
pub fn first_living_culture_id(state: &WorldState) -> u32 {
    state
        .cultures
        .iter()
        .find(|c| is_living_culture(c))
        .map(|c| c.id)
        .or_else(|| state.cultures.first().map(|c| c.id))
        .unwrap_or(0)
}

/// Fall-line settlement bonus: dry cells immediately downstream of navigation-blocking waterfalls
/// are historic break-of-bulk / portage / waterpower hubs.
fn boost_fall_line_scores(state: &WorldState, scores: &mut [f32]) {
    let n = scores.len();
    if let Some(ref waterfalls) = state.waterfalls {
        for wf in waterfalls {
            if !wf.blocks_navigation {
                continue;
            }
            let c_wf = state.mesh.nearest_cell(wf.lon, wf.lat, 0);
            if c_wf < n && state.cells.waterbody_id[c_wf] == -1 && scores[c_wf] > 0.08 {
                scores[c_wf] = (scores[c_wf] * 1.48).min(1.85);
            }
            let s = state.mesh.cell_neighbor_offsets[c_wf] as usize;
            let e = state.mesh.cell_neighbor_offsets[c_wf + 1] as usize;
            for i in s..e {
                let nb = state.mesh.cell_neighbor_ids[i] as usize;
                if nb < n
                    && state.cells.waterbody_id[nb] == -1
                    && state.cells.elevation_meters[nb] <= state.cells.elevation_meters[c_wf]
                    && scores[nb] > 0.08
                {
                    scores[nb] = (scores[nb] * 1.32).min(1.80);
                }
            }
        }
    }
}

/// Every cell's habitability score, with the fall-line bonus.
fn habitability_scores(state: &WorldState, n: usize) -> Vec<f32> {
    let mut scores = vec![0f32; n];
    for (c, score) in scores.iter_mut().enumerate() {
        *score = score_cell_habitability(state, c) as f32;
    }
    boost_fall_line_scores(state, &mut scores);
    scores
}

/// Small deterministic micro-site suitability tie-breaker in `[-0.065, +0.065]`: preserves all
/// real geographic hierarchy (harbors +0.36, rivers +0.42, confluences +0.26, fall lines ×1.48,
/// biome tiers) while breaking smooth macro-gradient sweep waves across uniform plains so greedy
/// spacing placement cannot crystallize into edge-parallel columns.
#[inline]
fn micro_site_jitter(world_seed: u32, cell_id: usize) -> f32 {
    let mut x = (world_seed as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15)
        ^ (cell_id as u64).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^= x >> 31;
    let unit = ((x >> 40) as f32) / ((1u32 << 24) as f32);
    (unit - 0.5) * 0.13
}

/// The cells a settlement may stand on, most habitable first. On open-boundary maps with clipped
/// dry borders, applies micro-site tie-breaking to prevent monotonic-gradient edge lineups while
/// keeping closed-boundary worlds completely untouched.
fn ranked_candidates(scores: &[f32], world_seed: u32, use_micro_jitter: bool) -> Vec<usize> {
    if !use_micro_jitter {
        let mut candidates: Vec<usize> = Vec::new();
        for (c, &score) in scores.iter().enumerate() {
            if score as f64 > 0.12 {
                candidates.push(c);
            }
        }
        candidates.sort_by(|&a, &b| scores[b].total_cmp(&scores[a]).then(a.cmp(&b)));
        return candidates;
    }
    let mut candidates: Vec<(usize, f32)> = Vec::new();
    for (c, &score) in scores.iter().enumerate() {
        if score as f64 > 0.12 {
            candidates.push((c, score + micro_site_jitter(world_seed, c)));
        }
    }
    candidates.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    candidates.into_iter().map(|(c, _)| c).collect()
}

/// Where the territory expansion starts: every cell unowned and unreached except the capitals,
/// which are queued at no cost.
struct TerritorySeeds {
    best_cost: Vec<f64>,
    owner_polity: Vec<u16>,
    heap: MinHeap,
}

/// Clears the unpinned polity ownership and seeds the expansion at each polity's capital.
fn seed_territories(state: &mut WorldState, polities: &[Polity], settlements: &[Settlement]) -> TerritorySeeds {
    let n = state.mesh.cell_count as usize;
    let mut best_cost = vec![1e15f64; n];
    let mut owner_polity = vec![0u16; n];
    let cells = &mut state.cells;
    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_POLITY) == 0 {
            cells.polity_id[c] = 0;
        }
    }
    let mut heap = MinHeap::new();
    for polity in polities {
        let Some(cap) = settlements.iter().find(|s| s.id == polity.capital_settlement_id) else {
            continue;
        };
        let cc = cap.cell_id as usize;
        best_cost[cc] = 0.0;
        owner_polity[cc] = polity.id as u16;
        if (cells.pinned_mask[cc] & PIN_POLITY) == 0 {
            cells.polity_id[cc] = polity.id as u16;
        }
        heap.push(cc as u32, 0.0);
    }
    TerritorySeeds { best_cost, owner_polity, heap }
}

/// Scores cell habitability, founds polity capitals, and seeds territorial expansion from them.
pub fn settlements_and_polities_try_place_capital(state: &mut WorldState) -> SettlementsAndPolitiesTryPlaceCapital {
    if state.namebases.is_empty() {
        state.namebases = clone_built_in_namebases();
    }
    if state.cultures.is_empty() {
        generate_cultures(state);
    }
    let mut rng = create_prng(derive_seed(state.meta.world_seed as f64, "stage:polities"));
    let mut toponym_rng = create_prng(derive_seed(state.meta.world_seed as f64, "stage:polities:toponyms"));
    let n = state.mesh.cell_count as usize;
    let scores = habitability_scores(state, n);
    let meta = &state.meta;
    let diag_meters =
        haversine_meters(meta.bounds.min_lon, meta.bounds.min_lat, meta.bounds.max_lon, meta.bounds.max_lat, meta.planet_radius_meters);
    let open_edge = OpenEdgeField::build(state, diag_meters * 0.25, 0.0);
    let candidates = ranked_candidates(&scores, meta.world_seed, open_edge.has_open_edge());
    let target_settlement_count = match meta.params.settlement_count {
        SettlementCountParam::Auto => compute_auto_settlement_count(state, candidates.len()),
        SettlementCountParam::Count(v) => f64::min(candidates.len() as f64, f64::max(0.0, v.round())),
    };
    let anchors = SettlementAnchors::new(state);
    let tools = CapitalTools { anchors: &anchors, open_edge: &open_edge, rng: &mut rng, toponym_rng: &mut toponym_rng };
    let capitals = found_capitals(state, tools, &candidates, &scores, diag_meters);
    let polities = &capitals.polities;
    // 2. Dijkstra territory expansion from capitals (respecting PIN_POLITY & modulating by culture)
    let river_threshold = (13.5 * f64::powf(n as f64 / 4000.0, -0.22)).clamp(9.5, 26.0);
    let major_river_flux = river_threshold * 1.5;
    let mut is_city_state_map: FxHashMap<u32, bool> = FxHashMap::default();
    let mut dominant_culture_by_polity: FxHashMap<u32, u32> = FxHashMap::default();
    for p in polities {
        is_city_state_map.insert(p.id, p.name.starts_with("Free City"));
        dominant_culture_by_polity.insert(p.id, p.dominant_culture_id);
    }
    let TerritorySeeds { best_cost, owner_polity, heap } = seed_territories(state, polities, &capitals.settlements);
    SettlementsAndPolitiesTryPlaceCapital {
        best_cost,
        candidates,
        diag_meters,
        dominant_culture_by_polity,
        heap,
        is_city_state_map,
        major_river_flux,
        n,
        next_settlement_id: capitals.next_settlement_id,
        owner_polity,
        placed_cell_set: capitals.placed_cell_set,
        placed_cells: capitals.placed_cells,
        polities: capitals.polities,
        anchors,
        open_edge,
        rng,
        scores,
        settlements: capitals.settlements,
        target_settlement_count,
        toponym_rng,
        used_settlement_names: capitals.used_settlement_names,
    }
}
