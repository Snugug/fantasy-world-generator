import {
  BIOMES,
  createPrng,
  deriveSeed,
  resolveSettlementScaleBand,
  resolveStyleDefaultWallTopology,
  type ArchitecturalStyle,
  type Culture,
  type EconomicSector,
  type Institution,
  type InstitutionKind,
  type ManmadeWaterFeature,
  type Polity,
  type Religion,
  type RouteMedium,
  type Settlement,
  type SettlementTerrainFeature,
  type WallTopology,
  type Ward,
  type WealthStratum,
  type WorldState,
} from '@fantasy-maps/core';
import { offsetLonLatMeters } from './det-geo.js';
import { detCos, detSin } from './det-math.js';
import { getArchitecturalStyleSpec } from './architectural-styles.js';
import { generateCulturesSpread } from './cultures.js';
import { computeSettlementCommodityProfiles } from './rail.js';
import { computePilgrimageTraffic, generateReligions } from './religions.js';
import { generateLanguagesSpread } from './languages.js';
import { generateRuralEconomy } from './rural-economy.js';
import { generateRoutes, polylineLengthMeters } from './routes.js';
import {
  MANUFACTORY_MAJOR_OUTPUT,
  commercialGrants,
  computeSettlementTradeContexts,
  manufacturedOutput,
  settlementProsperity,
  settlementTradeFlux,
  topManufacturerIds,
} from './settlement-commerce.js';
import { sampleCentripetalCatmullRom } from './spline.js';
import {
  generateTransportNetworks,
  restoreStationFeeders,
  TRANSPORT_NETWORK_ORDER,
  type TransportNetwork,
} from './transport-networks.js';

export type { TransportNetwork };

function pickPantheonFigureTag(
  r: Religion,
  features: readonly SettlementTerrainFeature[],
  elev: number,
  landTrade: number,
  seaTrade: number,
): string {
  const lessers = r.deities.filter((d) => d.rank === 'lesser');
  const matchSphere = (needle: string) => lessers.find((d) => d.sphere.toLowerCase().includes(needle));
  let chosen = r.deities[0];
  if (features.includes('harbor')) {
    chosen = matchSphere('sea') ?? matchSphere('trade') ?? chosen;
  } else if (elev > 650) {
    chosen = matchSphere('forge') ?? matchSphere('hunt') ?? chosen;
  } else if (landTrade + seaTrade >= 0.9) {
    chosen = matchSphere('trade') ?? matchSphere('sun') ?? chosen;
  } else {
    chosen = matchSphere('harvest') ?? chosen;
  }
  return chosen ? `${chosen.name} (${r.name})` : r.name;
}

function primaryInstitutionKindFor(
  r: Religion,
  population: number,
  isHolySite: boolean,
): InstitutionKind {
  switch (r.form) {
    case 'discipline':
      return isHolySite ? 'temple' : 'monastery';
    case 'veneration':
      return population >= 4_000 || isHolySite ? 'necropolis' : 'shrine';
    case 'animism':
      return population >= 8_000 || isHolySite ? 'temple' : 'shrine';
    case 'mystery':
      return isHolySite ? 'temple' : 'shrine';
    default:
      return population >= 1_200 || isHolySite ? 'temple' : 'shrine';
  }
}

function religionTagFor(
  r: Religion,
  features: readonly SettlementTerrainFeature[],
  elev: number,
  landTrade: number,
  seaTrade: number,
): string {
  if (r.form === 'pantheon') {
    return pickPantheonFigureTag(r, features, elev, landTrade, seaTrade);
  }
  if (r.form === 'patron' && r.deities[0]) {
    return `${r.deities[0].name} (${r.name})`;
  }
  return r.name;
}

function detectTerrainFeatures(state: WorldState, cellId: number): SettlementTerrainFeature[] {
  const { mesh, cells } = state;
  const features: SettlementTerrainFeature[] = [];
  const s = mesh.cellNeighborOffsets[cellId]!;
  const e = mesh.cellNeighborOffsets[cellId + 1]!;

  let oceanNeighbors = 0;
  let landNeighbors = 0;
  let maxRelief = 0;
  const elev = cells.elevationMeters[cellId]!;

  for (let i = s; i < e; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    if (cells.waterbodyId[nb] === 0) oceanNeighbors++;
    else landNeighbors++;
    maxRelief = Math.max(maxRelief, Math.abs(elev - Math.max(0, cells.elevationMeters[nb]!)));
  }

  if (oceanNeighbors > 0) features.push('harbor');
  if (oceanNeighbors > 0 && landNeighbors <= 1) features.push('island');
  if (cells.runoffFlux[cellId]! > 12) features.push('river-crossing');
  if (maxRelief > 260) features.push('bluffs');
  if (elev < 65 && cells.runoffFlux[cellId]! > 22 && oceanNeighbors > 0) features.push('canals');

  return features;
}

function buildSettlementBoundary(
  lon: number,
  lat: number,
  population: number,
  planetRadiusMeters: number,
  rngNext: () => number,
): Array<[number, number]> {
  // Realistic pre-industrial urban density ~8,000-14,000 people/km^2 + peri-urban margin
  const areaSqMeters = Math.max(40_000, (population / 9500) * 1_000_000);
  const baseRadiusM = Math.sqrt(areaSqMeters / Math.PI);
  const vertices = 12;
  const controlPts: Array<[number, number]> = [];
  for (let i = 0; i < vertices; i++) {
    const angle = (i / vertices) * Math.PI * 2;
    const r = baseRadiusM * (0.86 + rngNext() * 0.28);
    controlPts.push(
      offsetLonLatMeters(lon, lat, detCos(angle) * r, detSin(angle) * r, planetRadiusMeters),
    );
  }
  return sampleCentripetalCatmullRom(controlPts, 3, true);
}

export function synthesizeSettlementOntologies(state: WorldState): void {
  const { meta, cells, settlements, polities, routes } = state;
  const polityMap = new Map<number, Polity>(polities.map((p) => [p.id, p]));
  const cultureById = new Map<number, Culture>(state.cultures.map((c) => [c.id, c]));
  const religionById = new Map<number, Religion>(state.religions.map((r) => [r.id, r]));
  const hearthReligionBySettlement = new Map<number, Religion>();
  const holySiteReligionBySettlement = new Map<number, Religion>();
  for (const r of state.religions) {
    if (r.form !== 'mystery') {
      if (!hearthReligionBySettlement.has(r.centerSettlementId)) {
        hearthReligionBySettlement.set(r.centerSettlementId, r);
      }
      for (const hsId of r.holySiteSettlementIds ?? []) {
        if (!holySiteReligionBySettlement.has(hsId)) {
          holySiteReligionBySettlement.set(hsId, r);
        }
      }
    }
  }

  // Transit mediums per settlement (institutions only); trade flux comes from throughput below
  const connectedMediums = new Map<number, Set<RouteMedium>>();
  const routeDegreeBySettlement = new Map<number, number>();

  const registerEndpoint = (sid: number, medium: RouteMedium): void => {
    let set = connectedMediums.get(sid);
    if (!set) {
      set = new Set<RouteMedium>();
      connectedMediums.set(sid, set);
    }
    set.add(medium);
    routeDegreeBySettlement.set(sid, (routeDegreeBySettlement.get(sid) ?? 0) + 1);
  };

  const commodityProfiles = computeSettlementCommodityProfiles(state);
  const railDegreeBySettlement = new Map<number, number>();

  for (const r of routes) {
    registerEndpoint(r.fromSettlementId, r.medium);
    registerEndpoint(r.toSettlementId, r.medium);
    if (r.medium === 'rail') {
      railDegreeBySettlement.set(
        r.fromSettlementId,
        (railDegreeBySettlement.get(r.fromSettlementId) ?? 0) + 1,
      );
      railDegreeBySettlement.set(
        r.toSettlementId,
        (railDegreeBySettlement.get(r.toSettlementId) ?? 0) + 1,
      );
    }
  }

  // Land, sea and river routes only: nothing below that feeds sectors reads a transit network.
  const tradeContexts = computeSettlementTradeContexts(state);
  const topManufacturers = topManufacturerIds(state);
  const positiveTrades = settlements
    .map((st) => st.economy.tradeThroughput)
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  const medianTrade =
    positiveTrades.length > 0 ? positiveTrades[Math.floor(positiveTrades.length / 2)]! : 0;

  for (const s of settlements) {
    if (s.pinned) continue;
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
    let parklandName: string | null = null;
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
      parklandName = rulerSeat === 'palace' ? 'Royal Gardens' : 'Botanical Green';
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
        parklandName = 'Commons Park';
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
        parklandName = 'Commons Park';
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

    if (s.population < 2_500) {
      const center = addWard('Village Commons', 'residential', 'modest', 'sparse', wallTopology === 'unwalled' ? 0 : 1);
      addWard('Outlying Crofts', 'agrarian', 'poor', 'sparse', 0);
      const parkWard = parklandName
        ? addWard(parklandName, 'parkland', 'modest', 'sparse', wallTopology === 'unwalled' ? 0 : 1)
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

      const parkWard = parklandName
        ? addWard(
            parklandName,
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

  // Update pilgrimage (via two-pass religion pilgrimage routing when religions exist) & military traffic
  const settlementMap = new Map(settlements.map((s) => [s.id, s]));
  for (const r of routes) {
    if (r.pinned) continue;
    const a = settlementMap.get(r.fromSettlementId);
    const b = settlementMap.get(r.toSettlementId);
    if (!a || !b) continue;
    if (state.religions.length === 0) {
      r.traffic.pilgrimage = Math.max(a.economy.sectors.pilgrimage ?? 0, b.economy.sectors.pilgrimage ?? 0);
    }
    r.traffic.military = Math.max(a.economy.sectors.garrison ?? 0, b.economy.sectors.garrison ?? 0);
  }
  if (state.religions.length > 0) {
    computePilgrimageTraffic(state);
  }
}

export function generateRoutesAndEconomies(state: WorldState, opts: { transport?: boolean } = {}): void {
  generateRoutes(state, opts);
  generateCulturesSpread(state);
  generateReligions(state);
  generateLanguagesSpread(state);
  synthesizeSettlementOntologies(state);
  generateRuralEconomy(state);
}

/**
 * Adds rail, airships and teleportation to a world generated without them
 * (`generateWorld(..., { stopBeforeTransport: true })`). The result is the world a one-go
 * `generateWorld` gives; it may be run on a copy of the world (the app does, on another worker).
 */
export function completeTransportNetworks(state: WorldState): void {
  rebuildTransportNetworks(state, 'rail');
}

/**
 * Removes the unpinned routes of `from` and of every network downstream of it
 * (rail -> airship -> teleportation), regenerates those enabled in
 * `state.meta.params.transportTech`, and re-synthesises settlement institutions.
 * Land, sea and river routes are not regenerated, and pinned routes of any medium are kept;
 * the ontology re-run rewrites unpinned routes' pilgrimage and military traffic from sectors that
 * read no transit network, so upstream routes come out unchanged. The result equals a fresh
 * `generateWorld` with the same parameters.
 */
export function rebuildTransportNetworks(state: WorldState, from: TransportNetwork): void {
  const rebuilt = new Set<string>(TRANSPORT_NETWORK_ORDER.slice(TRANSPORT_NETWORK_ORDER.indexOf(from)));
  // Cart roads made for stations go back to trail before rail is planned again (they are made anew
  // if rail is still on), so the roads rail reads are the roads as built without it.
  if (from === 'rail') restoreStationFeeders(state.routes);
  const routes = state.routes.filter((r) => r.pinned || !rebuilt.has(r.medium));
  generateTransportNetworks(state, routes, from);
  for (const r of routes) {
    if (r.lengthMeters === undefined) {
      r.lengthMeters = polylineLengthMeters(r.coordinates, state.meta.planetRadiusMeters);
    }
  }
  state.routes = routes;
  synthesizeSettlementOntologies(state);
}
