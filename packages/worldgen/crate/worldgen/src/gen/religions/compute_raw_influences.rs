//! Port of packages/generator/src/religions/compute-raw-influences.ts.

use super::assign_state_religions::{polity_official_religion_weight, state_hierarchy_bonus};
use super::ecological_compatibility::{
    biome_of, border_multiplier, derive_religion_ecology, ecological_compatibility, settlement_has_harbor, ReligionEcology,
};
use crate::core::{AdministrativeTier, Biome, Polity, Religion, ReligionForm, RouteMedium, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_exp;
use crate::gen::min_heap::MinHeap;
use crate::gen::settlement_graph::{GraphEdgeMedium, SettlementGraph};
use fmg_js::JsMap;

/// Raw unnormalized religious influence matrix: `raw[settlementIdx][religionIdx]`.
pub fn compute_raw_influences(state: &WorldState, graph: &SettlementGraph, religions: &[Religion]) -> Vec<Vec<f64>> {
    let settlements = &state.settlements;
    let cells = &state.cells;
    let s_count = settlements.len();
    let r_count = religions.len();
    let mut raw: Vec<Vec<f64>> = (0..s_count).map(|_| vec![0.0; r_count]).collect();
    if s_count == 0 || r_count == 0 {
        return raw;
    }

    let polity_by_id: JsMap<u32, &Polity> = state.polities.iter().map(|p| (p.id, p)).collect();
    let radius = state.meta.planet_radius_meters;

    // Precomputed settlement attributes (typed arrays: f32 for elevation, flux and the trade sum).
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
    let biome = |i: usize| biome_of(s_biome[i]).unwrap_or(Biome::TemperateGrassland);

    let mut dist = vec![0f64; s_count];

    for (ri, r) in religions.iter().enumerate() {
        let Some(&hearth_idx) = graph.idx_by_id.get(&r.center_settlement_id) else {
            continue;
        };
        let hearth = &settlements[hearth_idx];
        let r_ecology =
            derive_religion_ecology(r, biome(hearth_idx), s_elev[hearth_idx] as f64, s_flux[hearth_idx] as f64, s_harbor[hearth_idx]);
        let (border_polity, border_culture) = border_multiplier(r.outreach);
        let expansionism = fmg_js::max(0.4, if fmg_js::truthy(r.expansionism) { r.expansionism } else { 1.0 });

        dist.fill(f64::INFINITY);
        dist[hearth_idx] = 0.0;
        let mut heap = MinHeap::new();
        heap.push(hearth_idx as i32, 0.0);

        while heap.size() > 0 {
            let d = heap.peek_key();
            let u = heap.pop_id() as usize;
            if d > dist[u] {
                continue;
            }
            let su = &settlements[u];
            for edge in &graph.adj[u] {
                let v = edge.to_idx;
                let sv = &settlements[v];
                let mut cost = edge.base_cost;

                let crosses_polity = su.polity_id != sv.polity_id;
                let crosses_culture = su.culture_id != sv.culture_id;
                let v_polity = polity_by_id.get(&sv.polity_id).copied();

                if crosses_polity {
                    cost *= if v_polity.is_some_and(|p| p.state_religion_id == Some(r.id)) { 0.78 } else { border_polity };
                }
                if crosses_culture {
                    if r.form == ReligionForm::Animism {
                        cost *= 1.45;
                    } else if r.form == ReligionForm::Veneration {
                        cost *= if Some(sv.culture_id) == r.origin_culture_id { 0.55 } else { 3.2 };
                    } else {
                        cost *= border_culture;
                    }
                }

                let v_eco_compat = if r_ecology != ReligionEcology::Universal {
                    ecological_compatibility(r_ecology, biome(v), s_elev[v] as f64, s_flux[v] as f64, s_harbor[v])
                } else {
                    1.0
                };
                let is_sea = edge.medium == GraphEdgeMedium::Route(RouteMedium::Sea);

                if r.form == ReligionForm::Animism {
                    cost *= if v_eco_compat >= 0.85 {
                        0.92
                    } else {
                        fmg_js::min(4.2, 1.15 / fmg_js::max(0.22, v_eco_compat))
                    };
                } else if r.form == ReligionForm::Veneration {
                    if Some(sv.culture_id) == r.origin_culture_id {
                        cost *= if is_sea { 0.48 } else { 0.45 };
                    } else {
                        cost *= 2.4;
                    }
                } else if r.form == ReligionForm::Patron {
                    if is_sea || edge.medium == GraphEdgeMedium::OpenSea {
                        cost *= if r_ecology == ReligionEcology::Maritime { 1.25 } else { 4.0 };
                    } else if r_ecology != ReligionEcology::Universal && v_eco_compat < 0.5 {
                        cost *= 1.9;
                    }
                } else if r.form == ReligionForm::Discipline {
                    if sv.population >= 6_000.0 || s_elev[v] as f64 >= 600.0 || sv.administrative_tier != AdministrativeTier::None {
                        cost *= 0.6;
                    } else {
                        cost *= 1.35;
                    }
                    if r_ecology != ReligionEcology::Universal && v_eco_compat < 0.5 {
                        cost *= 1.5;
                    }
                } else if r.form == ReligionForm::Mystery {
                    if edge.trade >= 0.5 || is_sea {
                        cost *= 0.62;
                    }
                } else if r.form == ReligionForm::Sovereign && polity_official_religion_weight(v_polity, r.id) > 0.0 {
                    cost *= if polity_official_religion_weight(v_polity, r.id) >= 1.0 { 0.72 } else { 0.85 };
                } else if r_ecology != ReligionEcology::Universal && v_eco_compat < 0.5 {
                    cost *= 1.65;
                }

                let next_d = d + fmg_js::max(1.0, cost);
                if next_d < dist[v] {
                    dist[v] = next_d;
                    heap.push(v as i32, next_d);
                }
            }
        }

        let scale_km = match r.form {
            ReligionForm::Sovereign => 410.0 * expansionism,
            ReligionForm::Pantheon => 360.0 * expansionism,
            ReligionForm::Discipline => 380.0 * expansionism,
            ReligionForm::Communion => 340.0 * expansionism,
            ReligionForm::Patron => 220.0 * expansionism,
            ReligionForm::Mystery => 240.0 * expansionism,
            ReligionForm::Animism => 210.0 * expansionism,
            ReligionForm::Veneration => 300.0 * expansionism,
        };
        let max_reach_eff = scale_km
            * (if r.form == ReligionForm::Animism {
                2.8
            } else if r.form == ReligionForm::Mystery {
                2.5
            } else {
                3.4
            });

        for i in 0..s_count {
            let s = &settlements[i];
            let pol = polity_by_id.get(&s.polity_id).copied();
            let state_weight = polity_official_religion_weight(pol, r.id);
            let is_state_faith = state_weight > 0.0;

            if r.form == ReligionForm::Mystery && s.population < 2_500.0 && !is_state_faith {
                raw[i][ri] = 0.0;
                continue;
            }

            let eff_d = dist[i];
            let within_reach = eff_d.is_finite()
                && (eff_d <= max_reach_eff
                    || is_state_faith
                    || (r.form == ReligionForm::Veneration && Some(s.culture_id) == r.origin_culture_id));
            let mut score = if within_reach && eff_d.is_finite() { det_exp(-eff_d / scale_km) } else { 0.0 };

            if i == hearth_idx {
                score = fmg_js::max(
                    score,
                    if r.form == ReligionForm::Patron {
                        2.6
                    } else if r.form == ReligionForm::Mystery {
                        0.85
                    } else {
                        1.55
                    },
                );
            }

            let mut patron_radial = 1.0;
            let i_eco_compat = if r_ecology != ReligionEcology::Universal {
                ecological_compatibility(r_ecology, biome(i), s_elev[i] as f64, s_flux[i] as f64, s_harbor[i])
            } else {
                1.0
            };

            match r.form {
                ReligionForm::Patron => {
                    let direct_km = haversine_meters(hearth.lon, hearth.lat, s.lon, s.lat, radius) / 1000.0;
                    patron_radial = det_exp(-direct_km / (210.0 * expansionism));
                    score = score * 0.55 + patron_radial * 0.75 * (if i == hearth_idx { 2.0 } else { 1.0 });
                    if r_ecology != ReligionEcology::Universal && i != hearth_idx {
                        score *= 0.45 + 0.55 * i_eco_compat;
                    }
                }
                ReligionForm::Animism => {
                    if i_eco_compat >= 0.85 && eff_d < 520.0 {
                        score += if i == hearth_idx { 0.5 } else { 0.28 * det_exp(-eff_d / 360.0) };
                    } else if i_eco_compat < 0.85 {
                        score *= i_eco_compat;
                    }
                }
                ReligionForm::Veneration => {
                    if Some(s.culture_id) == r.origin_culture_id {
                        score += if i == hearth_idx { 0.45 } else { 0.32 * det_exp(-eff_d / 520.0) };
                    } else {
                        score *= 0.22;
                    }
                }
                ReligionForm::Discipline => {
                    if s.population >= 6_000.0 || s_elev[i] as f64 >= 600.0 || s.administrative_tier != AdministrativeTier::None {
                        score *= 1.4;
                    } else if s.population < 2_500.0 && (s_elev[i] as f64) < 450.0 {
                        score *= 0.45;
                    }
                    if r_ecology != ReligionEcology::Universal && i != hearth_idx {
                        score *= 0.55 + 0.45 * i_eco_compat;
                    }
                }
                ReligionForm::Pantheon => {
                    score *= 1.0 + fmg_js::min(0.28, s_trade_sum[i] as f64 * 0.12);
                    if r_ecology != ReligionEcology::Universal && i != hearth_idx {
                        score *= 0.55 + 0.45 * i_eco_compat;
                    }
                }
                ReligionForm::Mystery => {
                    let urban_pull = (if s.population >= 15_000.0 {
                        0.48
                    } else if s.population >= 6_000.0 {
                        0.24
                    } else {
                        0.09
                    }) + (if s_harbor[i] { 0.14 } else { 0.0 })
                        + s.economy.inequality * 0.22
                        + fmg_js::min(0.18, s_trade_sum[i] as f64 * 0.09);
                    score *= urban_pull;
                }
                _ => {}
            }

            if is_state_faith {
                let state_bonus = state_hierarchy_bonus(pol.map(|p| p.regime), s.administrative_tier, r.form) * state_weight;
                score += if r.form == ReligionForm::Patron { state_bonus * (0.35 + 0.65 * patron_radial) } else { state_bonus };
            }

            raw[i][ri] = score;
        }
    }

    // Communion network-density / critical-mass reinforcement (2 consensus relaxation passes)
    for ri in 0..r_count {
        if religions[ri].form != ReligionForm::Communion {
            continue;
        }
        for _pass in 0..2 {
            let mut shares = vec![0f64; s_count];
            for i in 0..s_count {
                let mut sum = 0.0;
                for k in 0..r_count {
                    sum += raw[i][k];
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
                let resonance = fmg_js::min(2.4, comm_sum);
                let cluster_bonus = if strong_neighbors >= 2 {
                    0.35 * resonance * fmg_js::min(2.0, (strong_neighbors - 1) as f64)
                } else {
                    0.0
                };
                next_col[i] = raw[i][ri] * (0.72 + 0.65 * resonance) + cluster_bonus;
            }
            for i in 0..s_count {
                raw[i][ri] = next_col[i];
            }
        }
    }

    raw
}
