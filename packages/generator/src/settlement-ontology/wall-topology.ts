import { getArchitecturalStyleSpec } from '../architectural-styles.js';
import { commercialGrants, settlementProsperity, settlementTradeFlux } from '../settlement-commerce.js';
import type { SettlementOntologiesAddWardCells } from './cells.js';
import { detectTerrainFeatures } from './detect-terrain-features.js';
import type { SettlementOntologiesAddWardArgs } from './settlement-ontologies-add-ward-args.js';
import {
  type ArchitecturalStyle,
  BIOMES,
  createPrng,
  type Institution,
  type ManmadeWaterFeature,
  type Religion,
  resolveSettlementScaleBand,
  resolveStyleDefaultWallTopology,
  type RouteMedium,
  type WallTopology,
  type WealthStratum,
} from '@fantasy-maps/core';

/**
 * Part of `settlementOntologiesAddWard`: `rng`, `polity`, `features`, `tradeContext`, `landTrade`, `seaTrade` and what goes with them.
 */
export function settlementOntologiesAddWardWallTopology(given: SettlementOntologiesAddWardArgs, cellsPart: SettlementOntologiesAddWardCells) {
  const { s } = given;
  const {
    cells, connectedMediums, cultureById, hearthReligionBySettlement, holySiteReligionBySettlement, polityMap, religionById,
    routeDegreeBySettlement, state, topManufacturers, tradeContexts,
  } = cellsPart;
  const rng = createPrng(s.citySeed);
  const polity = polityMap.get(s.polityId);
  const features = detectTerrainFeatures(state, s.cellId);
  const tradeContext = tradeContexts.get(s.id)!;
  const { landTrade, seaTrade } = settlementTradeFlux(s, tradeContext);
  const grants = commercialGrants(s, tradeContext, topManufacturers);
  const mediums = connectedMediums.get(s.id) ?? new Set<RouteMedium>();
  const routeDegree = routeDegreeBySettlement.get(s.id) ?? 0;
  // 1. Population is the road economy's (base from hinterland and tier, grown by throughput).

  // 2. Wall topology, inequality & manmade water features (palimpsest-aware)
  const arch = s.architecture ?? {
    primaryStyle: cultureById.get(s.cultureId)?.architecturalStyle ?? 'medieval-european',
    layeringMode: 'native' as const,
  };
  const style: ArchitecturalStyle = arch.primaryStyle;
  const styleSpec = getArchitecturalStyleSpec(style);
  const prosperity = settlementProsperity(s);
  const rawInequality =
    0.2 +
    (s.population > 25_000 ? 0.32 : s.population > 8_000 ? 0.18 : 0.04) +
    rng.next() * 0.15 +
    styleSpec.inequalityModifier;
  const inequality = Math.min(0.92, Math.max(0.08, rawInequality));
  const scaleBand = resolveSettlementScaleBand(s.population, s.administrativeTier);
  const wallStyleForTopology: ArchitecturalStyle =
    arch.layeringMode === 'reoccupied-ruin' || arch.layeringMode === 'conquest-overlay'
      ? (arch.substrateStyle ?? arch.primaryStyle)
      : arch.primaryStyle;
  const wallTopology: WallTopology = resolveStyleDefaultWallTopology(
    wallStyleForTopology,
    scaleBand,
    {
      administrativeTier: s.administrativeTier,
      inequality,
      hasBluffs: features.includes('bluffs'),
    },
  );
  const elev = cells.elevationMeters[s.cellId]!;
  const precip = cells.precipMm[s.cellId]!;
  const flux = cells.runoffFlux[s.cellId]!;
  const biome = BIOMES[cells.biomeId[s.cellId]!]!;
  const waterFeatures: ManmadeWaterFeature[] = [];
  if (
    features.includes('canals') ||
    biome === 'wetland' ||
    (elev < 140 &&
      (features.includes('river-crossing') || features.includes('harbor')) &&
      landTrade + seaTrade >= 0.85 &&
      s.population >= 2_200)
  ) {
    waterFeatures.push('canal');
  }
  if (
    wallTopology !== 'unwalled' &&
    !features.includes('bluffs') &&
    elev < 550 &&
    (flux > 4.0 || precip > 600 || features.includes('river-crossing')) &&
    (s.administrativeTier === 'capital' ||
      s.administrativeTier === 'provincial' ||
      rng.next() < 0.45)
  ) {
    waterFeatures.push('moat');
  }
  if (
    s.population >= 6_000 &&
    (precip < 580 ||
      features.includes('bluffs') ||
      (s.administrativeTier === 'capital' && precip < 800))
  ) {
    waterFeatures.push('aqueduct');
  }
  if (
    ((elev > 400 || precip < 500) && s.population >= 2_200) ||
    (s.population >= 9_000 && !features.includes('river-crossing'))
  ) {
    waterFeatures.push('reservoir');
  }
  if (
    (s.administrativeTier === 'capital' && (prosperity > 0.5 || s.population >= 26_000)) ||
    (s.administrativeTier === 'provincial' && prosperity > 0.58)
  ) {
    waterFeatures.push('artificial-lake');
  }
  s.physicalForm = { wallTopology, terrainFeatures: features, waterFeatures };
  // 3. Normalized Wealth Shares
  const rawElite = 0.02 + prosperity * 0.06;
  const rawAffluent = 0.08 + prosperity * 0.14 * (1 - inequality * 0.4);
  const rawDestitute = 0.05 + inequality * 0.24;
  const rawPoor = 0.28 + inequality * 0.18;
  const rawModest = Math.max(0.12, 1 - (rawElite + rawAffluent + rawDestitute + rawPoor));
  const shareSum = rawDestitute + rawPoor + rawModest + rawAffluent + rawElite;
  const wealthShares: Record<WealthStratum, number> = {
    destitute: rawDestitute / shareSum,
    poor: rawPoor / shareSum,
    modest: rawModest / shareSum,
    affluent: rawAffluent / shareSum,
    elite: rawElite / shareSum,
  };
  // 4. Institutions (Civic, Military, Religious, Education, Commercial)
  const institutions: Institution[] = [];
  let instSeq = 1;
  const nextInstId = () => `s${s.id}-inst-${instSeq++}`;
  // Civic & Regime Seats + Gardens & Parks
  const parklandName: { now: string | null } = { now: null };
  if (s.administrativeTier === 'capital') {
    const rulerSeat =
      polity?.regime === 'republic' || polity?.regime === 'oligarchy' || polity?.regime === 'confederation'
        ? 'parliament'
        : 'palace';
    institutions.push({
      id: nextInstId(),
      domain: 'civic',
      kind: rulerSeat,
      scale: s.population > 40_000 ? 'monumental' : 'major',
      distribution: 'compound',
      fortified: rulerSeat === 'palace' && polity?.regime !== 'theocracy',
      pinned: false,
    });
    institutions.push(
      { id: nextInstId(), domain: 'civic', kind: 'chancellery', scale: 'major', distribution: 'compound', fortified: false, pinned: false },
      { id: nextInstId(), domain: 'civic', kind: 'treasury', scale: 'standard', distribution: 'landmark', fortified: true, pinned: false },
      { id: nextInstId(), domain: 'civic', kind: 'mint', scale: 'standard', distribution: 'landmark', fortified: true, pinned: false },
      { id: nextInstId(), domain: 'civic', kind: 'courthouse', scale: 'major', distribution: 'landmark', fortified: false, pinned: false },
      {
        id: nextInstId(),
        domain: 'civic',
        kind: 'garden',
        scale: s.population > 35_000 ? 'major' : 'standard',
        distribution: 'compound',
        fortified: false,
        tag: rulerSeat === 'palace' ? 'Palace Gardens' : 'Botanical Gardens',
        pinned: false,
      },
      {
        id: nextInstId(),
        domain: 'civic',
        kind: 'park',
        scale: 'major',
        distribution: 'compound',
        fortified: false,
        tag: 'Grand Commons',
        pinned: false,
      },
    );
    parklandName.now = rulerSeat === 'palace' ? 'Royal Gardens' : 'Botanical Green';
    if (s.population > 25_000) {
      institutions.push({ id: nextInstId(), domain: 'civic', kind: 'embassy', scale: 'standard', distribution: 'clustered', fortified: false, pinned: false });
    }
  } else if (s.administrativeTier === 'provincial' || s.administrativeTier === 'municipal') {
    institutions.push({
      id: nextInstId(),
      domain: 'civic',
      kind: 'town-hall',
      scale: s.administrativeTier === 'provincial' ? 'major' : 'standard',
      distribution: 'landmark',
      fortified: false,
      pinned: false,
    });
    if (s.administrativeTier === 'provincial') {
      institutions.push(
        { id: nextInstId(), domain: 'civic', kind: 'courthouse', scale: 'standard', distribution: 'landmark', fortified: false, pinned: false },
        { id: nextInstId(), domain: 'civic', kind: 'park', scale: 'standard', distribution: 'compound', fortified: false, pinned: false },
      );
      if (prosperity > 0.55) {
        institutions.push({
          id: nextInstId(),
          domain: 'civic',
          kind: 'garden',
          scale: 'standard',
          distribution: 'landmark',
          fortified: false,
          pinned: false,
        });
      }
      parklandName.now = 'Commons Park';
    } else if (prosperity >= 0.45 && s.population >= 2_500) {
      institutions.push({
        id: nextInstId(),
        domain: 'civic',
        kind: rng.next() < 0.6 ? 'park' : 'garden',
        scale: 'minor',
        distribution: 'dispersed',
        fortified: false,
        pinned: false,
      });
      parklandName.now = 'Commons Park';
    }
  }
  // Military (Guardhouses + Barracks / Fortified Compound)
  if (s.population >= 1_800) {
    institutions.push({
      id: nextInstId(),
      domain: 'military',
      kind: 'guardhouse',
      scale: s.population > 12_000 ? 'standard' : 'minor',
      distribution: wallTopology === 'unwalled' ? 'dispersed' : 'portal',
      fortified: wallTopology !== 'unwalled',
      pinned: false,
    });
  }
  if (s.administrativeTier === 'capital' || s.administrativeTier === 'provincial' || polity?.regime === 'stratocracy') {
    institutions.push({
      id: nextInstId(),
      domain: 'military',
      kind: 'barracks',
      scale: s.administrativeTier === 'capital' ? 'major' : 'standard',
      distribution: 'compound',
      fortified: true,
      tag: 'Citadel Garrison',
      pinned: false,
    });
    institutions.push({
      id: nextInstId(),
      domain: 'military',
      kind: 'armory',
      scale: 'standard',
      distribution: 'landmark',
      fortified: true,
      pinned: false,
    });
  }
  if (features.includes('harbor') && s.population > 10_000) {
    institutions.push({ id: nextInstId(), domain: 'military', kind: 'naval-yard', scale: 'major', distribution: 'portal', fortified: true, pinned: false });
  }
  // Religious (Proportional multi-faith institutions grounded in state.religions)
  const hearthRel = hearthReligionBySettlement.get(s.id);
  const holySiteRel = holySiteReligionBySettlement.get(s.id);
  const isMajorHolySite = Boolean(hearthRel || holySiteRel);
  const primaryReligiousInstIds = new Set<string>();
  const sortedFaiths = Object.entries(s.religionShares)
    .map(([k, share]) => ({ r: religionById.get(Number(k)), share }))
    .filter((x): x is { r: Religion; share: number } => Boolean(x.r && x.share > 0))
    .sort((a, b) => b.share - a.share || a.r.id - b.r.id);
  const primaryFaith = sortedFaiths[0]?.r ?? hearthRel ?? holySiteRel ?? null;
  return {
    arch, biome, elev, features, flux, grants, hearthRel, holySiteRel, inequality, institutions, isMajorHolySite, landTrade, mediums,
    nextInstId, parklandName, polity, primaryFaith, primaryReligiousInstIds, prosperity, rng, routeDegree, seaTrade, sortedFaiths,
    wallTopology, wealthShares,
  };
}

export type SettlementOntologiesAddWardWallTopology = ReturnType<typeof settlementOntologiesAddWardWallTopology>;
