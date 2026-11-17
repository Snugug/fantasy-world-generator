import type { WorldState } from '@fantasy-maps/core';

/** Raw goods whose surplus makes a settlement a bulk exporter that attracts a rail spur. */
export const BULK_EXPORT_GOODS = ['grain', 'timber', 'stone', 'ore'] as const;
/** Share of a landmass's settlements, ranked by bulk surplus, counted as bulk exporters. */
export const BULK_EXPORTER_SHARE = 0.15;

/**
 * Settlements whose summed positive `surplusDeficit` over grain, timber, stone and ore is above 0
 * and in the top BULK_EXPORTER_SHARE of their landmass's settlements (ranked by that sum, ties by
 * lower id; at least one per landmass with any exporter). Reads only the state.
 */
export function bulkExporterIds(state: WorldState, landComp: Int32Array): Set<number> {
  const byLandmass = new Map<number, Array<{ id: number; tonnes: number }>>();
  for (const s of state.settlements) {
    const comp = landComp[s.cellId]!;
    if (comp < 0) continue;
    let tonnes = 0;
    for (const g of BULK_EXPORT_GOODS) tonnes += Math.max(0, s.economy.surplusDeficit[g] ?? 0);
    let list = byLandmass.get(comp);
    if (!list) {
      list = [];
      byLandmass.set(comp, list);
    }
    list.push({ id: s.id, tonnes });
  }
  const out = new Set<number>();
  for (const list of byLandmass.values()) {
    const quota = Math.max(1, Math.floor(list.length * BULK_EXPORTER_SHARE));
    const ranked = list.filter((e) => e.tonnes > 0).sort((a, b) => b.tonnes - a.tonnes || a.id - b.id);
    for (const e of ranked.slice(0, quota)) out.add(e.id);
  }
  return out;
}
