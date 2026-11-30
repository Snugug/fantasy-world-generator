import type { SettlementOntologiesAddWardAddWard } from './add-ward-2.js';
import type { SettlementOntologiesAddWardCells } from './cells.js';
import { buildSettlementBoundary } from './detect-terrain-features.js';
import type { SettlementOntologiesAddWardIsScholarlyHub } from './is-scholarly-hub.js';
import type { SettlementOntologiesAddWardArgs } from './settlement-ontologies-add-ward-args.js';
import type { SettlementOntologiesAddWardWallTopology } from './wall-topology.js';
import type { EconomicSector } from '@fantasy-maps/core';

/** Part of `settlementOntologiesAddWard`: `rawSectors`, `gScore`, `sectorTotal`, `normalizedSectors`. */
export function settlementOntologiesAddWardRawSectors(
  given: SettlementOntologiesAddWardArgs, cellsPart: SettlementOntologiesAddWardCells,
  wallTopologyPart: SettlementOntologiesAddWardWallTopology, isScholarlyHubPart: SettlementOntologiesAddWardIsScholarlyHub,
  addWardPart: SettlementOntologiesAddWardAddWard,
) {
  const { s } = given;
  const { cultureById, medianTrade, meta } = cellsPart;
  const {
    arch, biome, elev, features, hearthRel, holySiteRel, inequality, institutions, isMajorHolySite, landTrade, parklandName, polity,
    primaryFaith, primaryReligiousInstIds, prosperity, rng, seaTrade, wallTopology, wealthShares,
  } = wallTopologyPart;
  const { commodity, isScholarlyHub } = isScholarlyHubPart;
  const { addWard, wards } = addWardPart;
  if (s.population < 2_500) {
    const center = addWard('Village Commons', 'residential', 'modest', 'sparse', wallTopology === 'unwalled' ? 0 : 1);
    addWard('Outlying Farms', 'agrarian', 'poor', 'sparse', 0);
    const parkWard = parklandName.now
      ? addWard(parklandName.now, 'parkland', 'modest', 'sparse', wallTopology === 'unwalled' ? 0 : 1)
      : undefined;
    for (const inst of institutions) {
      const target =
        (inst.kind === 'park' || inst.kind === 'garden') && parkWard ? parkWard : center;
      inst.anchoredWardId = target.id;
      target.institutionIds.push(inst.id);
    }

    if (arch.layeringMode === 'dual-city') {
      center.cultureTag = 'citadel-enclave';
      center.cultureId = polity?.dominantCultureId ?? s.cultureId;
    } else if (arch.layeringMode === 'conquest-overlay' && arch.substrateCultureId) {
      center.cultureTag = 'old-town';
      center.cultureId = arch.substrateCultureId;
    }
  } else {
    const maxEnclosure =
      wallTopology === 'concentric-rings' ? 3 : wallTopology === 'ward-walls' ? 2 : wallTopology === 'ring-wall' ? 1 : 0;
    const highWard = addWard(
      'Upper Ward',
      s.administrativeTier === 'capital' ? 'civic' : 'residential',
      'elite',
      'sparse',
      maxEnclosure,
    );
    const subWardEnclosure = maxEnclosure > 0 ? Math.max(1, maxEnclosure - 1) : 0;
    const marketWard = addWard('Trades & Market Ward', 'commercial', 'affluent', 'moderate', subWardEnclosure);
    const craftWard = addWard('Artisans Quarter', 'artisanal', 'modest', 'dense', maxEnclosure > 0 ? 1 : 0);
    const outerWard = addWard('Outer Sprawl', features.includes('harbor') ? 'maritime' : 'industrial', 'poor', 'dense', 0);

    const parkWard = parklandName.now
      ? addWard(
          parklandName.now,
          'parkland',
          s.administrativeTier === 'capital' ? 'affluent' : 'modest',
          'sparse',
          Math.max(0, maxEnclosure - 1),
        )
      : undefined;

    const academicWard = isScholarlyHub
      ? addWard('Collegiate Precinct', 'academic', 'affluent', 'moderate', subWardEnclosure)
      : undefined;
    const needsSacredWard = isMajorHolySite || polity?.regime === 'theocracy' || s.population > 12_000;
    const sacredWardName = hearthRel
      ? hearthRel.form === 'patron' && hearthRel.deities[0]
        ? `${hearthRel.deities[0].name} Sanctuary`
        : `${hearthRel.name} Precinct`
      : primaryFaith
        ? `${primaryFaith.name} Precinct`
        : 'Temple Precinct';
    const sacredWard = needsSacredWard
      ? addWard(sacredWardName, 'sacred', 'affluent', 'moderate', maxEnclosure)
      : undefined;

    for (const inst of institutions) {
      let target = marketWard;
      if ((inst.kind === 'park' || inst.kind === 'garden') && parkWard) target = parkWard;
      else if (
        inst.kind === 'mill' ||
        inst.kind === 'granary' ||
        inst.kind === 'smithy' ||
        inst.kind === 'bakery' ||
        inst.kind === 'brewery' ||
        inst.kind === 'distillery' ||
        inst.kind === 'tannery' ||
        inst.kind === 'kiln' ||
        inst.kind === 'carpenter' ||
        inst.kind === 'tailor' ||
        inst.kind === 'glassworks' ||
        inst.kind === 'stonemason' ||
        inst.kind === 'paper-mill' ||
        inst.kind === 'manufactory'
      )
        target = craftWard;
      else if (inst.kind === 'general-store' || inst.kind === 'jeweler') target = marketWard;
      else if (inst.domain === 'civic' || (inst.domain === 'military' && inst.kind === 'barracks')) target = highWard;
      else if (inst.domain === 'education' && academicWard) target = academicWard;
      else if (
        inst.domain === 'religious' &&
        sacredWard &&
        primaryReligiousInstIds.has(inst.id) &&
        (inst.kind === 'temple' || inst.kind === 'monastery' || inst.kind === 'necropolis')
      )
        target = sacredWard;
      else if (
        (inst.kind === 'skyport' || inst.kind === 'teleportation-circle') &&
        inst.distribution === 'landmark'
      )
        target = highWard;
      else if (inst.distribution === 'portal' || inst.kind === 'harbor') target = outerWard;
      else if (inst.distribution === 'dispersed') target = craftWard;

      inst.anchoredWardId = target.id;
      target.institutionIds.push(inst.id);
    }

    // Cultural ward tagging honoring outside-in enclosureRank (0 = Outer Sprawl, maxEnclosure = Upper Ward)
    if (arch.layeringMode === 'dual-city') {
      highWard.cultureTag = 'citadel-enclave';
      highWard.cultureId = polity?.dominantCultureId ?? s.cultureId;
    } else if (arch.layeringMode === 'conquest-overlay' && arch.substrateCultureId) {
      const coreTarget = marketWard.enclosureRank > 0 ? marketWard : highWard;
      coreTarget.cultureTag = 'old-town';
      coreTarget.cultureId = arch.substrateCultureId;
    }

    const isCosmopolitanHub =
      features.includes('harbor') || s.economy.tradeThroughput > medianTrade;
    if (isCosmopolitanHub && s.cultureShares) {
      const minorityEntries = Object.entries(s.cultureShares)
        .map(([k, v]) => [Number(k), v] as const)
        .filter(
          ([cid, share]) =>
            cid !== s.cultureId &&
            (arch.layeringMode !== 'conquest-overlay' || cid !== arch.substrateCultureId) &&
            share >= 0.08 &&
            cultureById.has(cid),
        )
        .sort((a, b) => {
          const aDiff = cultureById.get(a[0])?.architecturalStyle !== arch.primaryStyle ? 1 : 0;
          const bDiff = cultureById.get(b[0])?.architecturalStyle !== arch.primaryStyle ? 1 : 0;
          if (bDiff !== aDiff) return bDiff - aDiff;
          return b[1] - a[1] || a[0] - b[0];
        });
      if (minorityEntries.length > 0) {
        const minCid = minorityEntries[0]![0];
        const minCult = cultureById.get(minCid)!;
        const fqTarget =
          outerWard.landUse === 'maritime' && !outerWard.cultureTag
            ? outerWard
            : !marketWard.cultureTag
              ? marketWard
              : !outerWard.cultureTag
                ? outerWard
                : null;
        if (fqTarget) {
          fqTarget.cultureTag = 'foreign-quarter';
          fqTarget.cultureId = minCid;
          fqTarget.name = `${minCult.name} Quarter`;
        }
      }
    }
  }
  // 6. Economic sector weights informed by 2-ring hinterland commodity production
  const rawSectors: Partial<Record<EconomicSector, number>> = {};
  const gScore = commodity?.grainScore ?? (biome.includes('grassland') || biome.includes('deciduous') ? 0.5 : 0.2);
  rawSectors['crop-farming'] = Math.max(
    0.12,
    gScore * 0.65 + (commodity?.isPolityTopGrain ? 0.22 : 0),
  );
  if ((commodity?.livestockScore ?? 0) >= 0.45 || biome === 'savanna' || biome === 'mediterranean-scrub') {
    rawSectors['livestock'] = Math.max(0.28, (commodity?.livestockScore ?? 0.5) * 0.48);
  }
  if ((commodity?.timberScore ?? 0) >= 0.32 || biome.includes('forest')) {
    rawSectors['forestry'] = Math.max(
      0.3,
      (commodity?.timberScore ?? 0.5) * 0.62 + (commodity?.isPolityTopTimber ? 0.22 : 0),
    );
  }
  if ((commodity?.miningScore ?? 0) >= 0.36 || elev > 700) {
    rawSectors['mining'] = Math.max(
      0.32,
      (commodity?.miningScore ?? 0.55) * 0.65 + (commodity?.isPolityTopMining ? 0.22 : 0),
    );
    rawSectors['metallurgy'] = Math.max(0.22, (commodity?.miningScore ?? 0.5) * 0.42);
  }
  if (features.includes('harbor')) {
    rawSectors['fishing'] = 0.25;
    rawSectors['maritime-trade'] = 0.3 + seaTrade * 0.4;
    if (s.population > 8_000) rawSectors['shipbuilding'] = 0.25;
  }
  if (landTrade > 0) rawSectors['overland-trade'] = 0.15 + landTrade * 0.35;
  if (s.population >= 3_000) rawSectors['craftwork'] = 0.25;
  if (s.administrativeTier === 'capital' || s.administrativeTier === 'provincial') rawSectors['administration'] = 0.35;
  if (isScholarlyHub) rawSectors['scholarship'] = 0.45;
  if (hearthRel) {
    rawSectors['pilgrimage'] = hearthRel.form === 'patron' ? 0.8 : 0.55;
  } else if (holySiteRel) {
    rawSectors['pilgrimage'] = 0.35;
  } else if (institutions.some((i) => i.domain === 'religious' && (i.scale === 'major' || i.scale === 'monumental'))) {
    rawSectors['pilgrimage'] = 0.18;
  }
  if (institutions.some((i) => i.domain === 'military' && i.kind === 'barracks')) {
    rawSectors['garrison'] = 0.25;
  }
  const sectorTotal = Object.values(rawSectors).reduce((a, b) => a + (b ?? 0), 0) || 1;
  const normalizedSectors: Partial<Record<EconomicSector, number>> = {};
  for (const [k, v] of Object.entries(rawSectors)) {
    if (v !== undefined) normalizedSectors[k as EconomicSector] = Number((v / sectorTotal).toFixed(4));
  }
  s.economy = {
    prosperity,
    inequality,
    wealthShares,
    sectors: normalizedSectors,
    production: s.economy.production,
    demand: s.economy.demand,
    surplusDeficit: s.economy.surplusDeficit,
    tradeThroughput: s.economy.tradeThroughput,
  };
  s.institutions = institutions;
  s.wards = wards;
  s.boundaryPolygon = buildSettlementBoundary(s.lon, s.lat, s.population, meta.planetRadiusMeters, rng.next);
}

export type SettlementOntologiesAddWardRawSectors = ReturnType<typeof settlementOntologiesAddWardRawSectors>;
