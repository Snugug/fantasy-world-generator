// `computeSpokenLanguageShares`.
import { detExp } from '../det-math.js';
import type { SettlementGraph } from '../settlement-graph.js';
import { hasAdjacentOceanCell, OFFICIAL_SLOT_SCALE, OFFICIAL_TIER_WEIGHT, resolveLivingLanguageId } from './assign-official-languages.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Computes normalized per-settlement spoken `languageShares` (summing strictly to 1.0 across
 * living languages) on Phase 1 pre-industrial routes. Respects `settlement.pinned`.
 */
export function computeSpokenLanguageShares(state: WorldState, graph: SettlementGraph): void {
  const { settlements, polities, cultures, languages } = state;
  if (settlements.length === 0 || languages.length === 0) return;

  const langById = new Map(languages.map((l) => [l.id, l]));
  const livingIds = new Set(languages.filter((l) => l.status === 'living').map((l) => l.id));
  if (livingIds.size === 0) {
    for (const l of languages) livingIds.add(l.id);
  }
  const fallbackLivingId = livingIds.values().next().value as number;

  const cultureById = new Map(cultures.map((c) => [c.id, c]));
  const polityById = new Map(polities.map((p) => [p.id, p]));
  const sCount = settlements.length;

  const primaryLiving = new Int32Array(sCount);
  const isHarbor = new Uint8Array(sCount);
  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    const c = cultureById.get(s.cultureId);
    primaryLiving[i] = resolveLivingLanguageId(
      c?.primaryLanguageId ?? fallbackLivingId,
      langById,
      fallbackLivingId,
    );
    isHarbor[i] = hasAdjacentOceanCell(state, s) ? 1 : 0;
  }

  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    if (s.pinned && Object.keys(s.languageShares ?? {}).length > 0) {
      continue;
    }

    const weights = new Map<number, number>();
    const addWeight = (lid: number, delta: number): void => {
      if (delta <= 0 || !livingIds.has(lid)) return;
      weights.set(lid, (weights.get(lid) ?? 0) + delta);
    };

    // 1. Local cultural vernacular (driven by multi-cultural cultureShares when present)
    const localLid = primaryLiving[i]!;
    const cultShareEntries = Object.entries(s.cultureShares ?? {}).filter(([, v]) => v > 0);
    if (cultShareEntries.length > 0) {
      for (const [cidKey, cShare] of cultShareEntries) {
        const cult = cultureById.get(Number(cidKey));
        if (!cult) continue;
        const cLid = resolveLivingLanguageId(cult.primaryLanguageId, langById, fallbackLivingId);
        addWeight(cLid, cShare * 1.0);
        for (const secId of cult.secondaryLanguageIds ?? []) {
          addWeight(secId, cShare * 0.15);
        }
      }
    } else {
      const c = cultureById.get(s.cultureId);
      addWeight(localLid, 1.0);
      for (const secId of c?.secondaryLanguageIds ?? []) {
        addWeight(secId, 0.15);
      }
    }

    // 2. State official language administrative prestige
    const pol = polityById.get(s.polityId);
    if (pol && pol.officialLanguageIds.length > 0) {
      const tierBase = OFFICIAL_TIER_WEIGHT[s.administrativeTier];
      let livingSlot = 0;
      for (const lid of pol.officialLanguageIds) {
        if (!livingIds.has(lid)) continue;
        const slotMul = OFFICIAL_SLOT_SCALE[Math.min(livingSlot, OFFICIAL_SLOT_SCALE.length - 1)]!;
        addWeight(lid, tierBase * slotMul);
        livingSlot++;
      }
    }

    // 3. Trade-route, port & border contact (1-hop, plus attenuated 2-hop for major ports/capitals)
    const edges = graph.adj[i] ?? [];
    const sPop = Math.max(500, s.population);
    const allowTwoHop = isHarbor[i] === 1 || s.administrativeTier === 'capital';

    for (let ei = 0; ei < edges.length; ei++) {
      const e1 = edges[ei]!;
      const j = e1.toIdx;
      const nb = settlements[j]!;
      const nbLid = primaryLiving[j]!;
      const tradeFactor = Math.max(0, Math.min(1, e1.trade));
      const popRatio = Math.sqrt(Math.max(200, nb.population) / sPop);
      const isPortOrBorder =
        e1.medium === 'sea' ||
        e1.medium === 'river' ||
        nb.polityId !== s.polityId ||
        isHarbor[i] === 1;
      const mul = isPortOrBorder ? 1.35 : 1.0;
      const contact = Math.min(
        0.45,
        detExp(-e1.baseCost / 420) * (0.4 + 0.6 * tradeFactor) * popRatio * mul,
      );
      addWeight(nbLid, contact * 0.42);

      if (allowTwoHop) {
        const edges2 = graph.adj[j] ?? [];
        for (let e2i = 0; e2i < edges2.length; e2i++) {
          const e2 = edges2[e2i]!;
          const k = e2.toIdx;
          if (k === i) continue;
          const nb2 = settlements[k]!;
          const nb2Lid = primaryLiving[k]!;
          if (nb2Lid === localLid) continue;
          const totalCost = e1.baseCost + e2.baseCost;
          const t2 = Math.max(0, Math.min(1, Math.min(e1.trade, e2.trade)));
          const c2 = Math.min(
            0.2,
            detExp(-totalCost / 420) * (0.35 + 0.65 * t2) * Math.sqrt(Math.max(200, nb2.population) / sPop),
          );
          addWeight(nb2Lid, c2 * 0.22);
        }
      }
    }

    // Normalize, prune noise < 4%, and round strictly to 1.0000
    let sum = 0;
    for (const v of weights.values()) sum += v;
    if (sum <= 0) {
      s.languageShares = { [localLid]: 1 };
      continue;
    }

    const entries = Array.from(weights.entries())
      .map(([id, w]) => ({ id, share: w / sum }))
      .sort((a, b) => b.share - a.share || a.id - b.id);

    const kept = entries.filter((e, idx) => idx === 0 || e.share >= 0.04);
    let keptSum = 0;
    for (const e of kept) keptSum += e.share;

    const out: Record<number, number> = {};
    let roundedSum = 0;
    for (let k = 0; k < kept.length; k++) {
      const e = kept[k]!;
      const val = Number((e.share / keptSum).toFixed(4));
      out[e.id] = val;
      roundedSum += val;
    }
    const topId = kept[0]!.id;
    const diff = Number((1 - roundedSum).toFixed(4));
    if (diff !== 0) {
      out[topId] = Number((out[topId]! + diff).toFixed(4));
    }
    s.languageShares = out;
  }
}
