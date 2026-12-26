//! Compute raw influences (`SettlementTraits`, `FaithSpread`, `compute_raw_influences`) for religions.

use super::ecological_compatibility::{derive_religion_ecology, ecological_compatibility, ReligionEcology};
use super::religion_lookups::{biome_of, border_multiplier, settlement_has_harbor};
use super::influence_travel_cost::edge_travel_cost;
use super::score_settlement_influence::score_settlement_influence;
use crate::core::{Biome, Polity, Religion, ReligionForm, Settlement, WorldState};
use crate::gen::min_heap::MinHeap;
use crate::gen::settlement_graph::SettlementGraph;
use std::collections::BTreeMap;

/// What every religion's spread reads of the settlements: their polities and precomputed
/// attributes (typed arrays: f32 for elevation, flux and the trade sum).
pub(super) struct SettlementTraits<'a> {
    pub(super) settlements: &'a [Settlement],
    pub(super) graph: &'a SettlementGraph,
    pub(super) polity_by_id: BTreeMap<u32, &'a Polity>,
    pub(super) radius: f64,
    s_biome: Vec<u8>,
    pub(super) s_elev: Vec<f32>,
    s_flux: Vec<f32>,
    pub(super) s_harbor: Vec<bool>,
    pub(super) s_trade_sum: Vec<f32>,
}

impl<'a> SettlementTraits<'a> {
    /// Precomputes the attributes of every settlement.
    fn survey(state: &'a WorldState, graph: &'a SettlementGraph) -> Self {
        let settlements = &state.settlements;
        let cells = &state.cells;
        let s_count = settlements.len();
        let polity_by_id: BTreeMap<u32, &Polity> = state.polities.iter().map(|p| (p.id, p)).collect();
        let radius = state.meta.planet_radius_meters;
        let mut s_biome = vec![0u8; s_count];
        let mut s_elev = vec![0f32; s_count];
        let mut s_flux = vec![0f32; s_count];
        let mut s_harbor = vec![false; s_count];
        let mut s_trade_sum = vec![0f32; s_count];
        for (i, s) in settlements.iter().enumerate() {
            let c = s.cell_id as usize;
            s_biome[i] = cells.biome_id.get(c).copied().unwrap_or(0);
            s_elev[i] = cells.elevation_meters.get(c).copied().unwrap_or(0.0);
            s_flux[i] = cells.runoff_flux.get(c).copied().unwrap_or(0.0);
            s_harbor[i] = settlement_has_harbor(state, s);
            let mut t_sum = 0.0f64;
            for e in &graph.adj[i] {
                t_sum += e.trade;
            }
            s_trade_sum[i] = t_sum as f32;
        }
        SettlementTraits { settlements, graph, polity_by_id, radius, s_biome, s_elev, s_flux, s_harbor, s_trade_sum }
    }

    fn biome(&self, i: usize) -> Biome {
        biome_of(self.s_biome[i]).unwrap_or(Biome::TemperateGrassland)
    }

    /// How well settlement `i` suits a religion of `ecology` (1 for a universal one).
    pub(super) fn eco_compat(&self, ecology: ReligionEcology, i: usize) -> f64 {
        if ecology != ReligionEcology::Universal {
            ecological_compatibility(ecology, self.biome(i), self.s_elev[i] as f64, self.s_flux[i] as f64, self.s_harbor[i])
        } else {
            1.0
        }
    }
}

/// One religion's spread from its hearth: its ecology, border multipliers and expansionism.
pub(super) struct FaithSpread<'a> {
    pub(super) religion: &'a Religion,
    pub(super) hearth_idx: usize,
    pub(super) ecology: ReligionEcology,
    pub(super) border_polity: f64,
    pub(super) border_culture: f64,
    pub(super) expansionism: f64,
    /// The distance scale of the influence decay, in km of travel cost.
    pub(super) scale_km: f64,
    /// The travel cost past which the religion has no influence without a state or kin tie.
    pub(super) max_reach_eff: f64,
}

impl<'a> FaithSpread<'a> {
    /// `None` when the religion's hearth is not a settlement of the graph.
    fn from_hearth(traits: &SettlementTraits, r: &'a Religion) -> Option<Self> {
        let &hearth_idx = traits.graph.idx_by_id.get(&r.center_settlement_id)?;
        let ecology = derive_religion_ecology(
            r,
            traits.biome(hearth_idx),
            traits.s_elev[hearth_idx] as f64,
            traits.s_flux[hearth_idx] as f64,
            traits.s_harbor[hearth_idx],
        );
        let (border_polity, border_culture) = border_multiplier(r.outreach);
        let expansionism = f64::max(0.4, if r.expansionism != 0.0 && !r.expansionism.is_nan() { r.expansionism } else { 1.0 });
        let scale_km = reach_scale_km(r.form, expansionism);
        let max_reach_eff = scale_km
            * (if r.form == ReligionForm::Animism {
                2.8
            } else if r.form == ReligionForm::Mystery {
                2.5
            } else {
                3.4
            });
        Some(FaithSpread { religion: r, hearth_idx, ecology, border_polity, border_culture, expansionism, scale_km, max_reach_eff })
    }
}

/// The distance scale of a religion's influence decay, in km of travel cost.
fn reach_scale_km(form: ReligionForm, expansionism: f64) -> f64 {
    match form {
        ReligionForm::Sovereign => 410.0 * expansionism,
        ReligionForm::Pantheon => 360.0 * expansionism,
        ReligionForm::Discipline => 380.0 * expansionism,
        ReligionForm::Communion => 340.0 * expansionism,
        ReligionForm::Patron => 220.0 * expansionism,
        ReligionForm::Mystery => 240.0 * expansionism,
        ReligionForm::Animism => 210.0 * expansionism,
        ReligionForm::Veneration => 300.0 * expansionism,
    }
}

/// Raw unnormalized religious influence matrix: `raw[settlementIdx][religionIdx]`.
pub fn compute_raw_influences(state: &WorldState, graph: &SettlementGraph, religions: &[Religion]) -> Vec<Vec<f64>> {
    let s_count = state.settlements.len();
    let r_count = religions.len();
    let mut raw: Vec<Vec<f64>> = (0..s_count).map(|_| vec![0.0; r_count]).collect();
    if s_count == 0 || r_count == 0 {
        return raw;
    }

    let traits = SettlementTraits::survey(state, graph);
    let mut dist = vec![0f64; s_count];

    for (ri, r) in religions.iter().enumerate() {
        let Some(faith) = FaithSpread::from_hearth(&traits, r) else {
            continue;
        };
        flood_travel_cost(&traits, &faith, &mut dist);
        for i in 0..s_count {
            raw[i][ri] = score_settlement_influence(&traits, &faith, i, dist[i]);
        }
    }

    // Communion network-density / critical-mass reinforcement (2 consensus relaxation passes)
    for (ri, religion) in religions.iter().enumerate().take(r_count) {
        if religion.form != ReligionForm::Communion {
            continue;
        }
        for _pass in 0..2 {
            relax_communion(&mut raw, graph, ri);
        }
    }

    raw
}

/// Fills `dist` with the cheapest travel cost of the religion from its hearth to each settlement.
fn flood_travel_cost(traits: &SettlementTraits, faith: &FaithSpread, dist: &mut [f64]) {
    let hearth_idx = faith.hearth_idx;
    dist.fill(f64::INFINITY);
    dist[hearth_idx] = 0.0;
    let mut heap = MinHeap::new();
    heap.push(hearth_idx as u32, 0.0);

    while let Some((u, d)) = heap.pop() {
        let u = u as usize;
        if d > dist[u] {
            continue;
        }
        for edge in &traits.graph.adj[u] {
            let v = edge.to_idx;
            let cost = edge_travel_cost(traits, faith, u, edge);
        let next_d = d + f64::max(1.0, cost);
        if next_d < dist[v] {
            dist[v] = next_d;
            heap.push(v as u32, next_d);
        }
    }
}
}

/// One consensus relaxation pass of communion `ri`: each settlement's influence grows with the
/// communion's share among its neighbours.
fn relax_communion(raw: &mut [Vec<f64>], graph: &SettlementGraph, ri: usize) {
    let s_count = raw.len();
    let r_count = raw[0].len();
    let mut shares = vec![0f64; s_count];
    for i in 0..s_count {
        let mut sum = 0.0;
        for &v in raw[i].iter().take(r_count) {
            sum += v;
        }
        shares[i] = if sum > 1e-9 { raw[i][ri] / sum } else { 0.0 };
    }
    let mut next_col = vec![0f64; s_count];
    for i in 0..s_count {
        let edges = &graph.adj[i];
        if edges.is_empty() {
            next_col[i] = raw[i][ri];
            continue;
        }
        let mut comm_sum = 0.0;
        let mut strong_neighbors = 0i32;
        for e in edges {
            let w = 1.0 / (1.0 + e.base_cost / 180.0);
            let ns = shares[e.to_idx];
            comm_sum += w * ns;
            if ns >= 0.25 {
                strong_neighbors += 1;
            }
        }
        let resonance = f64::min(2.4, comm_sum);
        let cluster_bonus = if strong_neighbors >= 2 {
            0.35 * resonance * f64::min(2.0, (strong_neighbors - 1) as f64)
        } else {
            0.0
        };
        next_col[i] = raw[i][ri] * (0.72 + 0.65 * resonance) + cluster_bonus;
    }
    for i in 0..s_count {
        raw[i][ri] = next_col[i];
    }
}
