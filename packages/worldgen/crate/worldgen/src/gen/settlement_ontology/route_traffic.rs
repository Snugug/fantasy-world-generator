//! Implements `set_route_pilgrimage_and_military_traffic` for settlement ontology.

use crate::core::{EconomicSector, WorldState};
use crate::gen::religions::compute_pilgrimage_traffic::compute_pilgrimage_traffic;
use rustc_hash::FxHashMap;

pub fn set_route_pilgrimage_and_military_traffic(state: &mut WorldState) {
    // Update pilgrimage (via two-pass religion pilgrimage routing when religions exist) & military traffic
    let settlement_map: FxHashMap<i64, usize> =
        state.settlements.iter().enumerate().map(|(i, s)| (s.id as i64, i)).collect();
    let no_religions = state.religions.is_empty();
    let settlements = &state.settlements;
    for r in state.routes.iter_mut() {
        if r.pinned {
            continue;
        }
        let a = settlement_map.get(&(r.from_settlement_id as i64)).map(|&i| &settlements[i]);
        let b = settlement_map.get(&(r.to_settlement_id as i64)).map(|&i| &settlements[i]);
        let (Some(a), Some(b)) = (a, b) else { continue };
        if no_religions {
            r.traffic.pilgrimage = f64::max(
                a.economy.sectors.get_or0(EconomicSector::Pilgrimage),
                b.economy.sectors.get_or0(EconomicSector::Pilgrimage),
            );
        }
        r.traffic.military = f64::max(
            a.economy.sectors.get_or0(EconomicSector::Garrison),
            b.economy.sectors.get_or0(EconomicSector::Garrison),
        );
    }
    if !state.religions.is_empty() {
        compute_pilgrimage_traffic(state);
    }
}
