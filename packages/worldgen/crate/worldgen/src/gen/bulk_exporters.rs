//! Implements `bulk_exporter_ids` for gen.

use crate::core::{TradeGood, WorldState};
use rustc_hash::{FxHashMap, FxHashSet};

/// Raw goods whose surplus makes a settlement a bulk exporter that attracts a rail spur.
pub const BULK_EXPORT_GOODS: [TradeGood; 4] = [TradeGood::Grain, TradeGood::Timber, TradeGood::Stone, TradeGood::Ore];
/// Share of a landmass's settlements, ranked by bulk surplus, counted as bulk exporters.
pub const BULK_EXPORTER_SHARE: f64 = 0.15;

/// Settlements whose summed positive `surplusDeficit` over grain, timber, stone and ore is above 0
/// and in the top BULK_EXPORTER_SHARE of their landmass's settlements (ranked by that sum, ties by
/// lower id; at least one per landmass with any exporter). Reads only the state.
pub fn bulk_exporter_ids(state: &WorldState, land_comp: &[i32]) -> FxHashSet<u32> {
    let mut by_landmass: FxHashMap<i32, Vec<(u32, f64)>> = FxHashMap::default();
    for s in &state.settlements {
        let comp = land_comp[s.cell_id as usize];
        if comp < 0 {
            continue;
        }
        let mut tonnes = 0.0;
        for g in BULK_EXPORT_GOODS {
            tonnes += f64::max(0.0, s.economy.surplus_deficit.get_or0(g));
        }
        by_landmass.entry(comp).or_default().push((s.id, tonnes));
    }
    // Each landmass's quota is taken from its own list: which landmass goes first does not matter.
    let mut out = FxHashSet::default();
    for list in by_landmass.into_values() {
        let quota = f64::max(1.0, (list.len() as f64 * BULK_EXPORTER_SHARE).floor()) as usize;
        let mut ranked: Vec<(u32, f64)> = list.into_iter().filter(|e| e.1 > 0.0).collect();
        if ranked.len() > quota {
            ranked.select_nth_unstable_by(quota - 1, |a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
            ranked.truncate(quota);
        }
        out.extend(ranked.into_iter().map(|e| e.0));
    }
    out
}
