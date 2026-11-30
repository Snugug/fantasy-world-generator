// What each settlement sends and receives by rail in bulk.
import { collectSettlementHinterland, computeDryLandComponents } from '../road-graph.js';
import { BIOMES, type Settlement, type WorldState } from '@fantasy-maps/core';

export interface SettlementCommodityProfile {
  settlementId: number;
  grainScore: number;
  timberScore: number;
  miningScore: number;
  livestockScore: number;
  maritimeScore: number;
  isPolityTopGrain: boolean;
  isPolityTopTimber: boolean;
  isPolityTopMining: boolean;
  isContinentalTopProducer: boolean;
  isStrategicCommodityTown: boolean;
  dominantCommodity: 'grain' | 'timber' | 'mining' | null;
}

/**
 * Evaluates each settlement's 2-ring Voronoi hinterland for primary bulk commodity output
 * (breadbasket grain, forest timber/lumber, mountain ore/coal, livestock, and maritime freight)
 * and flags polity-level and continental-level commodity leaders that attract rail freight lines.
 */
export function computeSettlementCommodityProfiles(
  state: WorldState,
  landCompIn?: Int32Array,
): Map<number, SettlementCommodityProfile> {
  const { mesh, cells, settlements } = state;
  const landComp = landCompIn ?? computeDryLandComponents(state);
  const profiles = new Map<number, SettlementCommodityProfile>();

  for (const s of settlements) {
    const c0 = s.cellId;
    const { ring, coastalEdges } = collectSettlementHinterland(state, landComp, c0);

    let grainAcc = 0;
    let timberAcc = 0;
    let miningAcc = 0;
    let livestockAcc = 0;
    let weightSum = 0;

    for (const c of ring) {
      const w = c === c0 ? 2.2 : 1.0;
      weightSum += w;
      const biome = BIOMES[cells.biomeId[c]!]!;
      const elev = Math.max(0, cells.elevationMeters[c]!);
      const temp = cells.tempMeanC[c]!;
      const precip = cells.precipMm[c]!;
      const flux = cells.runoffFlux[c]!;

      // Local topographic relief across immediate neighbors
      let maxDiff = 0;
      const cs = mesh.cellNeighborOffsets[c]!;
      const ce = mesh.cellNeighborOffsets[c + 1]!;
      for (let k = cs; k < ce; k++) {
        const cnb = mesh.cellNeighborIds[k]!;
        if (cells.elevationMeters[cnb]! >= 0) {
          maxDiff = Math.max(maxDiff, Math.abs(elev - cells.elevationMeters[cnb]!));
        }
      }

      // 1. Grain / Breadbasket fertility: flat arable plains, temperate/warm temps, rain or river irrigation
      const biomeGrain =
        biome === 'temperate-grassland'
          ? 1.0
          : biome === 'temperate-deciduous-forest'
            ? 0.78
            : biome === 'savanna' || biome === 'mediterranean-scrub'
              ? 0.68
              : biome === 'tropical-seasonal-forest'
                ? 0.65
                : 0.08;
      const flatBonus = elev < 380 && maxDiff < 180 ? 1.0 : elev < 650 ? 0.55 : 0.1;
      const climateBonus =
        temp >= 6 && temp <= 26 && (precip >= 360 || flux >= 10) ? 1.0 : 0.35;
      const alluvialBonus = Math.min(0.28, flux / 45);
      grainAcc += w * Math.min(1.25, biomeGrain * flatBonus * climateBonus + alluvialBonus);

      // 2. Timber / Lumber output: dense forest biomes + river log-drive / sawmill waterpower
      const biomeTimber =
        biome === 'temperate-rainforest' || biome === 'boreal-forest'
          ? 1.05
          : biome === 'temperate-deciduous-forest' || biome === 'tropical-rainforest'
            ? 0.88
            : biome === 'tropical-seasonal-forest'
              ? 0.72
              : 0.0;
      const logDriveBonus = biomeTimber > 0 ? Math.min(0.25, flux / 50) : 0;
      timberAcc += w * (biomeTimber + logDriveBonus);

      // 3. Mining / Ore & Coal output: upland/mountainous hinterland or steep mineralized escarpments
      const elevOre = elev > 950 ? 1.05 : elev > 550 ? 0.78 : elev > 340 ? 0.35 : 0;
      const reliefOre = maxDiff > 340 ? 0.55 : maxDiff > 200 ? 0.32 : 0;
      miningAcc += w * Math.min(1.25, elevOre + reliefOre);

      // 4. Pastoral / Livestock output
      const biomePasture =
        biome === 'savanna' || biome === 'temperate-grassland'
          ? 0.85
          : biome === 'mediterranean-scrub'
            ? 0.75
            : biome === 'tundra'
              ? 0.35
              : 0.12;
      livestockAcc += w * biomePasture;
    }

    const invW = 1 / Math.max(1, weightSum);
    const grainScore = grainAcc * invW;
    const timberScore = timberAcc * invW;
    const miningScore = miningAcc * invW;
    const livestockScore = livestockAcc * invW;
    const maritimeScore = coastalEdges > 0 ? Math.min(1.0, 0.55 + coastalEdges * 0.15) : 0;

    let dominantCommodity: 'grain' | 'timber' | 'mining' | null = null;
    const topVal = Math.max(grainScore, timberScore, miningScore);
    if (topVal >= 0.42) {
      if (miningScore === topVal) dominantCommodity = 'mining';
      else if (timberScore === topVal) dominantCommodity = 'timber';
      else dominantCommodity = 'grain';
    }

    profiles.set(s.id, {
      settlementId: s.id,
      grainScore,
      timberScore,
      miningScore,
      livestockScore,
      maritimeScore,
      isPolityTopGrain: false,
      isPolityTopTimber: false,
      isPolityTopMining: false,
      isContinentalTopProducer: false,
      isStrategicCommodityTown: false,
      dominantCommodity,
    });
  }

  // Polity-level #1 breadbasket, lumber, and mining producers
  const byPolity = new Map<number, Settlement[]>();
  const byComp = new Map<number, Settlement[]>();
  for (const s of settlements) {
    if (s.polityId > 0) {
      const list = byPolity.get(s.polityId) ?? [];
      list.push(s);
      byPolity.set(s.polityId, list);
    }
    const comp = landComp[s.cellId]!;
    if (comp >= 0) {
      const clist = byComp.get(comp) ?? [];
      clist.push(s);
      byComp.set(comp, clist);
    }
  }

  for (const [, pList] of byPolity.entries()) {
    if (pList.length < 2) continue;
    const townPool = pList.filter((s) => s.administrativeTier !== 'none');
    const pool = townPool.length >= 2 ? townPool : pList;
    let bestG: SettlementCommodityProfile | null = null;
    let bestT: SettlementCommodityProfile | null = null;
    let bestM: SettlementCommodityProfile | null = null;
    for (const s of pool) {
      const p = profiles.get(s.id)!;
      if (p.grainScore >= 0.44 && (!bestG || p.grainScore > bestG.grainScore)) bestG = p;
      if (p.timberScore >= 0.44 && (!bestT || p.timberScore > bestT.timberScore)) bestT = p;
      if (p.miningScore >= 0.44 && (!bestM || p.miningScore > bestM.miningScore)) bestM = p;
    }
    if (bestG) bestG.isPolityTopGrain = true;
    if (bestT) bestT.isPolityTopTimber = true;
    if (bestM) bestM.isPolityTopMining = true;
  }

  // Continental-level top grain, lumber, and mining producers on major landmasses
  for (const [, cList] of byComp.entries()) {
    if (cList.length < 3) continue;
    const cTownPool = cList.filter((s) => s.administrativeTier !== 'none');
    const cPool = cTownPool.length >= 3 ? cTownPool : cList;
    const topK = cList.length >= 12 ? 2 : 1;
    const gSorted = [...cPool]
      .map((s) => profiles.get(s.id)!)
      .filter((p) => p.grainScore >= 0.48)
      .sort((a, b) => b.grainScore - a.grainScore);
    const tSorted = [...cPool]
      .map((s) => profiles.get(s.id)!)
      .filter((p) => p.timberScore >= 0.48)
      .sort((a, b) => b.timberScore - a.timberScore);
    const mSorted = [...cPool]
      .map((s) => profiles.get(s.id)!)
      .filter((p) => p.miningScore >= 0.46)
      .sort((a, b) => b.miningScore - a.miningScore);
    for (const p of [
      ...gSorted.slice(0, topK),
      ...tSorted.slice(0, topK),
      ...mSorted.slice(0, topK),
    ]) {
      p.isContinentalTopProducer = true;
    }
  }

  for (const p of profiles.values()) {
    p.isStrategicCommodityTown =
      p.isPolityTopGrain ||
      p.isPolityTopTimber ||
      p.isPolityTopMining ||
      p.isContinentalTopProducer;
  }

  return profiles;
}
