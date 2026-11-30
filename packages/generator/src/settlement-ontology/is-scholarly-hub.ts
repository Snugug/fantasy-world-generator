import { MANUFACTORY_MAJOR_OUTPUT, manufacturedOutput } from '../settlement-commerce.js';
import type { SettlementOntologiesAddWardCells } from './cells.js';
import { primaryInstitutionKindFor, religionTagFor } from './detect-terrain-features.js';
import type { SettlementOntologiesAddWardArgs } from './settlement-ontologies-add-ward-args.js';
import type { SettlementOntologiesAddWardWallTopology } from './wall-topology.js';
import type { InstitutionKind } from '@fantasy-maps/core';

/** Part of `settlementOntologiesAddWard`: `isScholarlyHub`, `commodity`, `railDegree`. */
export function settlementOntologiesAddWardIsScholarlyHub(
  given: SettlementOntologiesAddWardArgs, cellsPart: SettlementOntologiesAddWardCells,
  wallTopologyPart: SettlementOntologiesAddWardWallTopology,
) {
  const { s } = given;
  const { commodityProfiles, railDegreeBySettlement } = cellsPart;
  const {
    elev, features, grants, institutions, isMajorHolySite, landTrade, mediums, nextInstId, polity, primaryReligiousInstIds, rng,
    routeDegree, seaTrade, sortedFaiths,
  } = wallTopologyPart;
  if (sortedFaiths.length > 0) {
    const top = sortedFaiths[0]!;
    const primaryKind = primaryInstitutionKindFor(top.r, s.population, isMajorHolySite);
    const primaryScale =
      isMajorHolySite || polity?.regime === 'theocracy' || s.population > 35_000
        ? 'monumental'
        : s.population >= 6_000
          ? 'major'
          : s.population >= 1_200
            ? 'standard'
            : 'minor';
    const primaryId = nextInstId();
    primaryReligiousInstIds.add(primaryId);
    institutions.push({
      id: primaryId,
      domain: 'religious',
      kind: primaryKind,
      scale: primaryScale,
      distribution: primaryScale === 'monumental' || primaryScale === 'major' ? 'compound' : 'landmark',
      fortified: false,
      tag: religionTagFor(top.r, features, elev, landTrade, seaTrade),
      pinned: false,
    });

    // Pantheons and animist traditions also maintain dispersed local shrines in towns+
    if ((top.r.form === 'pantheon' || top.r.form === 'animism') && s.population >= 6_000) {
      institutions.push({
        id: nextInstId(),
        domain: 'religious',
        kind: 'shrine',
        scale: 'minor',
        distribution: 'dispersed',
        fortified: false,
        tag: top.r.name,
        pinned: false,
      });
    }

    // Significant minority faiths (>= 15%, or mystery >= 8% in cities >= 6k)
    for (let fi = 1; fi < sortedFaiths.length; fi++) {
      const entry = sortedFaiths[fi]!;
      const r = entry.r;
      const share = entry.share;
      if (r.form === 'mystery') {
        if (s.population >= 6_000 && share >= 0.08) {
          institutions.push({
            id: nextInstId(),
            domain: 'religious',
            kind: 'shrine',
            scale: 'minor',
            distribution: 'dispersed',
            fortified: false,
            tag: r.name,
            pinned: false,
          });
        }
        continue;
      }
      if (share < 0.15) continue;
      const isLargeMinority = share >= 0.28 && s.population >= 5_000;
      const kind: InstitutionKind = isLargeMinority
        ? primaryInstitutionKindFor(r, s.population, false)
        : r.form === 'discipline'
          ? 'monastery'
          : 'shrine';
      institutions.push({
        id: nextInstId(),
        domain: 'religious',
        kind,
        scale: isLargeMinority ? 'standard' : 'minor',
        distribution: isLargeMinority ? 'landmark' : 'dispersed',
        fortified: false,
        tag: religionTagFor(r, features, elev, landTrade, seaTrade),
        pinned: false,
      });
    }
  } else {
    // Standalone fallback when synthesizeSettlementOntologies is called before generateReligions
    const primaryId = nextInstId();
    primaryReligiousInstIds.add(primaryId);
    if (s.population >= 6_000 || polity?.regime === 'theocracy') {
      institutions.push({
        id: primaryId,
        domain: 'religious',
        kind: 'temple',
        scale: polity?.regime === 'theocracy' || s.population > 35_000 ? 'monumental' : 'major',
        distribution: 'compound',
        fortified: false,
        tag: 'Civic Sanctuary',
        pinned: false,
      });
    } else {
      institutions.push({
        id: primaryId,
        domain: 'religious',
        kind: s.population >= 1_200 ? 'temple' : 'shrine',
        scale: s.population >= 1_200 ? 'standard' : 'minor',
        distribution: 'landmark',
        fortified: false,
        tag: 'Local Shrine',
        pinned: false,
      });
    }
  }
  // Education (Schools, Libraries, Archives, Universities, Arcane Spires)
  const isScholarlyHub = polity?.regime === 'magocracy' || (s.population >= 5_000 && rng.next() < 0.28);
  if (isScholarlyHub) {
    institutions.push({
      id: nextInstId(),
      domain: 'education',
      kind: polity?.regime === 'magocracy' ? 'arcane-spire' : 'university',
      scale: s.population > 20_000 ? 'monumental' : 'major',
      distribution: polity?.regime === 'magocracy' ? 'compound' : 'clustered',
      fortified: polity?.regime === 'magocracy',
      pinned: false,
    });
    institutions.push({
      id: nextInstId(),
      domain: 'education',
      kind: 'library',
      scale: 'major',
      distribution: 'landmark',
      fortified: rng.next() < 0.2,
      pinned: false,
    });
  } else if (s.population >= 3_500) {
    institutions.push({ id: nextInstId(), domain: 'education', kind: 'school', scale: 'minor', distribution: 'dispersed', fortified: false, pinned: false });
    institutions.push({ id: nextInstId(), domain: 'education', kind: 'library', scale: 'standard', distribution: 'landmark', fortified: false, pinned: false });
  }
  // Commercial (Markets, Hospitality, Maritime, Rail & Skyport Hubs)
  if (grants.market) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'market',
      scale: s.population > 20_000 ? 'major' : s.population > 4_000 ? 'standard' : 'minor',
      distribution: s.population > 15_000 ? 'hierarchical' : 'landmark',
      fortified: false,
      pinned: false,
    });
  }
  if (s.population >= 600 || routeDegree > 0) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'tavern',
      scale: s.population > 15_000 ? 'major' : s.population > 3_500 ? 'standard' : 'minor',
      distribution: 'dispersed',
      fortified: false,
      pinned: false,
    });
  }
  if (
    mediums.has('land') ||
    mediums.has('sea') ||
    mediums.has('rail') ||
    s.population >= 1_200
  ) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'inn',
      scale: s.population > 15_000 ? 'major' : s.population > 4_000 ? 'standard' : 'minor',
      distribution: 'portal',
      fortified: false,
      pinned: false,
    });
  }
  if (features.includes('harbor') || mediums.has('river')) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'harbor',
      scale: s.population > 12_000 ? 'major' : 'standard',
      distribution: 'portal',
      fortified: false,
      tag: !features.includes('harbor') ? 'River Port & Estuary Wharves' : undefined,
      pinned: false,
    });
  }
  if (grants.customsHouse) {
    institutions.push({ id: nextInstId(), domain: 'commercial', kind: 'customs-house', scale: 'standard', distribution: 'portal', fortified: false, pinned: false });
  }
  if (grants.caravanserai) {
    institutions.push({ id: nextInstId(), domain: 'commercial', kind: 'caravanserai', scale: 'standard', distribution: 'portal', fortified: false, pinned: false });
  }
  if (grants.manufactory) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'manufactory',
      scale: manufacturedOutput(s) >= MANUFACTORY_MAJOR_OUTPUT ? 'major' : 'standard',
      distribution: 'clustered',
      fortified: false,
      pinned: false,
    });
  }
  if (grants.guildhall) {
    institutions.push({ id: nextInstId(), domain: 'commercial', kind: 'guildhall', scale: 'standard', distribution: 'landmark', fortified: false, pinned: false });
  }
  const commodity = commodityProfiles.get(s.id);
  const railDegree = railDegreeBySettlement.get(s.id) ?? 0;
  if (commodity?.isPolityTopGrain || (commodity?.isContinentalTopProducer && commodity.dominantCommodity === 'grain')) {
    institutions.push({
      id: nextInstId(),
      domain: 'civic',
      kind: 'granary',
      scale: commodity.isContinentalTopProducer ? 'major' : 'standard',
      distribution: 'compound',
      fortified: false,
      tag: 'Regional Grain Elevators',
      pinned: false,
    });
  }
  if (grants.warehouse) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'warehouse',
      scale: commodity?.isContinentalTopProducer ? 'major' : 'standard',
      distribution: 'portal',
      fortified: false,
      tag:
        commodity?.dominantCommodity === 'mining'
          ? 'Ore & Coal Freight Depot'
          : commodity?.dominantCommodity === 'timber'
            ? 'Timber & Lumber Yards'
            : undefined,
      pinned: false,
    });
  }
  if (mediums.has('rail')) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'rail-station',
      scale:
        s.administrativeTier === 'capital' && railDegree >= 3
          ? 'monumental'
          : s.administrativeTier === 'capital'
            ? 'major'
            : 'standard',
      distribution: 'portal',
      fortified: false,
      tag:
        s.administrativeTier === 'capital'
          ? 'Grand Central Terminus'
          : commodity?.isStrategicCommodityTown
            ? 'Freight & Passenger Junction'
            : undefined,
      pinned: false,
    });
  }
  if (mediums.has('airship')) {
    institutions.push({
      id: nextInstId(),
      domain: 'commercial',
      kind: 'skyport',
      scale: s.administrativeTier === 'capital' ? 'major' : 'standard',
      distribution: s.administrativeTier === 'capital' ? 'landmark' : 'portal',
      fortified: s.administrativeTier === 'capital',
      pinned: false,
    });
  }
  return { commodity, isScholarlyHub };
}

export type SettlementOntologiesAddWardIsScholarlyHub = ReturnType<typeof settlementOntologiesAddWardIsScholarlyHub>;
