//! Port of packages/generator/src/bulk-exporters.ts.

use crate::core::WorldState;
use fmg_js::sort::sort_by;
use fmg_js::{JsMap, JsSet};

/// Raw goods whose surplus makes a settlement a bulk exporter that attracts a rail spur.
pub const BULK_EXPORT_GOODS: [&str; 4] = ["grain", "timber", "stone", "ore"];
/// Share of a landmass's settlements, ranked by bulk surplus, counted as bulk exporters.
pub const BULK_EXPORTER_SHARE: f64 = 0.15;

/// Settlements whose summed positive `surplusDeficit` over grain, timber, stone and ore is above 0
/// and in the top BULK_EXPORTER_SHARE of their landmass's settlements (ranked by that sum, ties by
/// lower id; at least one per landmass with any exporter). Reads only the state.
pub fn bulk_exporter_ids(state: &WorldState, land_comp: &[i32]) -> JsSet<u32> {
    let mut by_landmass: JsMap<i32, Vec<(u32, f64)>> = JsMap::default();
    for s in &state.settlements {
        let comp = land_comp[s.cell_id as usize];
        if comp < 0 {
            continue;
        }
        let mut tonnes = 0.0;
        for g in BULK_EXPORT_GOODS {
            tonnes += fmg_js::max(0.0, s.economy.surplus_deficit.get(g).copied().unwrap_or(0.0));
        }
        by_landmass.entry(comp).or_default().push((s.id, tonnes));
    }
    let mut out = JsSet::default();
    for list in by_landmass.values() {
        let quota = fmg_js::max(1.0, (list.len() as f64 * BULK_EXPORTER_SHARE).floor()) as usize;
        let mut ranked: Vec<(u32, f64)> = list.iter().copied().filter(|e| e.1 > 0.0).collect();
        sort_by(&mut ranked, |a, b| {
            let d = b.1 - a.1;
            if fmg_js::truthy(d) {
                d
            } else {
                a.0 as f64 - b.0 as f64
            }
        });
        for e in ranked.iter().take(quota) {
            out.insert(e.0);
        }
    }
    out
}
