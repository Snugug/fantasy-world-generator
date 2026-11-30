import type { SettlementOntologiesAddWardIsScholarlyHub } from './is-scholarly-hub.js';
import type { SettlementOntologiesAddWardArgs } from './settlement-ontologies-add-ward-args.js';
import type { SettlementOntologiesAddWardWallTopology } from './wall-topology.js';
import { createPrng, deriveSeed, type Ward, type WealthStratum } from '@fantasy-maps/core';

/**
 * Part of `settlementOntologiesAddWard`: `craftRng`, `hasRiverWater`, `grainAvail`, `livestockAvail`, `miningAvail`, `timberAvail` and what goes with them.
 */
export function settlementOntologiesAddWardAddWard(
  given: SettlementOntologiesAddWardArgs, wallTopologyPart: SettlementOntologiesAddWardWallTopology,
  isScholarlyHubPart: SettlementOntologiesAddWardIsScholarlyHub,
) {
  const { s } = given;
  const { biome, features, flux, institutions, mediums, nextInstId, wallTopology } = wallTopologyPart;
  const { commodity, isScholarlyHub } = isScholarlyHubPart;
  if (mediums.has('teleportation')) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'teleportation-circle',
      scale: s.administrativeTier === 'capital' ? 'major' : 'standard',
      distribution: s.administrativeTier === 'capital' ? 'landmark' : 'portal',
      fortified: s.administrativeTier === 'capital',
      pinned: false,
    });
  }
  // Local & Peri-Urban Craft / Processing Industries (separate derived PRNG so upstream draws stay invariant)
  const craftRng = createPrng(deriveSeed(s.citySeed, 'craft-institutions:v1'));
  const hasRiverWater = features.includes('river-crossing') || flux >= 6;
  const grainAvail = (commodity?.grainScore ?? 0) >= 0.18 || (s.economy.production.grain ?? 0) > 0;
  const livestockAvail = (commodity?.livestockScore ?? 0) >= 0.25 || (s.economy.production.livestock ?? 0) > 0;
  const miningAvail = (commodity?.miningScore ?? 0) >= 0.22 || (s.economy.production.ore ?? 0) > 0;
  if (s.population >= 450 && (grainAvail || hasRiverWater)) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'mill',
      scale: s.population >= 18_000 ? 'major' : s.population >= 3_500 ? 'standard' : 'minor',
      distribution: 'portal',
      fortified: false,
      tag: hasRiverWater ? 'Watermill' : 'Windmill',
      pinned: false,
    });
  }
  if (s.population >= 700 || (s.population >= 350 && craftRng.next() < 0.65)) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'smithy',
      scale: miningAvail && s.population >= 8_000 ? 'major' : s.population >= 3_000 ? 'standard' : 'minor',
      distribution: 'dispersed',
      fortified: false,
      tag: miningAvail ? 'Ironworks' : undefined,
      pinned: false,
    });
  }
  if (s.population >= 1_400) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'bakery',
      scale: s.population >= 14_000 ? 'standard' : 'minor',
      distribution: 'dispersed',
      fortified: false,
      pinned: false,
    });
  }
  if (s.population >= 2_200 && (grainAvail || biome === 'mediterranean-scrub' || s.population >= 2_500 || craftRng.next() < 0.6)) {
    const brewTag =
      (s.economy.production.wine ?? 0) > 1
        ? 'Winery'
        : (s.economy.production.cider ?? 0) > 1
          ? 'Cider Press'
          : undefined;
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'brewery',
      scale: s.population >= 16_000 ? 'major' : 'standard',
      distribution: 'dispersed',
      fortified: false,
      tag: brewTag,
      pinned: false,
    });
  }
  if (s.population >= 2_800 && (livestockAvail || hasRiverWater || s.population >= 8_000)) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'tannery',
      scale: s.population >= 18_000 ? 'major' : 'standard',
      distribution: 'portal',
      fortified: false,
      pinned: false,
    });
  }
  if (s.population >= 2_500 && (s.population >= 5_000 || craftRng.next() < 0.72)) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'kiln',
      scale: s.population >= 20_000 ? 'major' : 'standard',
      distribution: 'dispersed',
      fortified: false,
      pinned: false,
    });
  }
  // Expanded raw-material & urban trade craft institutions (distinct from brewery/smithy/kiln)
  const timberAvail = (commodity?.timberScore ?? 0) >= 0.20 || (s.economy.production.timber ?? 0) > 10;
  const woolOrTextilesAvail =
    (s.economy.production.wool ?? 0) > 1 ||
    (s.economy.production.textiles ?? 0) > 0.5 ||
    (s.economy.sectors.textiles ?? 0) >= 0.05;
  const stoneAvail =
    (s.economy.production.stone ?? 0) > 10 ||
    (s.economy.sectors.quarrying ?? 0) >= 0.06 ||
    (s.economy.sectors.masonry ?? 0) >= 0.06 ||
    wallTopology !== 'unwalled';
  const gemsOrHighWealth =
    (s.economy.production.gems ?? 0) > 0.05 ||
    (s.economy.surplusDeficit.gems ?? 0) > 0.02 ||
    s.administrativeTier === 'capital' ||
    (s.population >= 8_000 && s.economy.prosperity >= 0.62);
  const spiritsAvail =
    (s.economy.production.spirits ?? 0) > 1 ||
    (s.economy.production.fruit ?? 0) > 5 ||
    grainAvail;
  const glassAvail = (s.economy.production.glassware ?? 0) > 0.2;
  // General goods / provisioner shop in nearly every town and city
  if (s.population >= 650) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'general-store',
      scale: s.population >= 16_000 ? 'standard' : 'minor',
      distribution: 'clustered',
      fortified: false,
      pinned: false,
    });
  }
  // Carpenter / joiner / furniture woodworker (timber-backed or any substantial town)
  if (s.population >= 1_200 && (timberAvail || s.population >= 3_500 || craftRng.next() < 0.6)) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'carpenter',
      scale: timberAvail && s.population >= 12_000 ? 'major' : s.population >= 4_000 ? 'standard' : 'minor',
      distribution: 'dispersed',
      fortified: false,
      pinned: false,
    });
  }
  // Tailor / weaver / clothier (wool & textiles)
  if (s.population >= 1_800 && (woolOrTextilesAvail || s.population >= 4_500)) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'tailor',
      scale: woolOrTextilesAvail && s.population >= 14_000 ? 'major' : s.population >= 5_000 ? 'standard' : 'minor',
      distribution: 'dispersed',
      fortified: false,
      pinned: false,
    });
  }
  // Distillery (spirits / liquor — distinct from brewery)
  if (s.population >= 3_400 && spiritsAvail && (s.population >= 10_000 || craftRng.next() < 0.58)) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'distillery',
      scale: s.population >= 20_000 ? 'major' : 'standard',
      distribution: 'dispersed',
      fortified: false,
      pinned: false,
    });
  }
  // Stonemason yard (stone/quarrying/fortified towns)
  if (s.population >= 3_200 && stoneAvail && (s.population >= 9_000 || craftRng.next() < 0.52)) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'stonemason',
      scale: s.population >= 18_000 ? 'major' : 'standard',
      distribution: 'dispersed',
      fortified: false,
      pinned: false,
    });
  }
  // Jeweler / goldsmith / lapidary (gem-mining towns, capitals, and prosperous cities)
  if (gemsOrHighWealth && (s.population >= 3_000 || (s.economy.production.gems ?? 0) > 0.05)) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'jeweler',
      scale: s.administrativeTier === 'capital' || (s.economy.production.gems ?? 0) > 0.2 ? 'major' : 'standard',
      distribution: 'clustered',
      fortified: false,
      pinned: false,
    });
  }
  // Glassworks (cities manufacturing glassware or large craft centers)
  if (s.population >= 6_500 && (glassAvail || (s.population >= 18_000 && craftRng.next() < 0.48))) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'glassworks',
      scale: s.population >= 22_000 ? 'major' : 'standard',
      distribution: 'dispersed',
      fortified: false,
      pinned: false,
    });
  }
  // Paper mill (towns producing/selling paper or scholarly timber hubs)
  const paperAvail =
    (s.economy.production.paper ?? 0) > 0.04 ||
    (s.economy.surplusDeficit.paper ?? 0) > 0.04 ||
    (isScholarlyHub && timberAvail && s.population >= 4_500);
  if (paperAvail && s.population >= 2_500) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'paper-mill',
      scale: (s.economy.production.paper ?? 0) > 1.5 || s.population >= 18_000 ? 'major' : 'standard',
      distribution: 'dispersed',
      fortified: false,
      pinned: false,
    });
  }
  // Ensure grain-milling towns also have a granary to store flour & grain
  if (
    s.population >= 1_800 &&
    grainAvail &&
    !institutions.some((i) => i.kind === 'granary')
  ) {
    institutions.push({
      id: nextInstId(),
      domain: 'civic',
      kind: 'granary',
      scale: s.population >= 14_000 ? 'major' : 'standard',
      distribution: 'portal',
      fortified: false,
      pinned: false,
    });
  }
  // 5. Wards partitioned across wealth, land use, and enclosureRank
  const wards: Ward[] = [];
  let wardSeq = 1;
  const addWard = (
    name: string,
    landUse: Ward['landUse'],
    wealth: WealthStratum,
    density: Ward['density'],
    enclosureRank: number,
  ): Ward => {
    const w: Ward = {
      id: `s${s.id}-ward-${wardSeq++}`,
      name,
      landUse,
      wealth,
      density,
      enclosureRank,
      institutionIds: [],
      pinned: false,
    };
    wards.push(w);
    return w;
  };
  return { addWard, wards };
}

export type SettlementOntologiesAddWardAddWard = ReturnType<typeof settlementOntologiesAddWardAddWard>;
