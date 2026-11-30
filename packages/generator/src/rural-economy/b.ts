import { detAtan2, detCos } from '../det-math.js';
import { coarseClusterHash } from './default-radius-meters-for.js';
import type { GenerateRuralEconomyArgs } from './generate-rural-economy-args.js';
import { FOREST_BIOMES, resolveAgrarianRegime, SALT_BIOMES } from './resolve-mine-deposit.js';
import type { RuralEconomyRoutes } from './routes.js';
import {
  type ArchitecturalStyle,
  BIOMES,
  createPrng,
  type Culture,
  deriveSeed,
  type Namebase,
  PIN_RURAL_LAND_USE,
  RURAL_LAND_USE_CODE,
  type Settlement,
} from '@fantasy-maps/core';

/**
 * Part of `generateRuralEconomy`: `seed`, `rng`, `cultureById`, `namebaseById`, `settlementById`, `defaultNb` and what goes with them.
 */
export function ruralEconomyB(args: GenerateRuralEconomyArgs, routesPart: RuralEconomyRoutes) {
  const { state } = args;
  const { cells, cultures, landUse, mesh, n, namebases, routes, settlements } = routesPart;
  const seed = deriveSeed(state.meta.worldSeed, 'rural-economy:v1');
  const rng = createPrng(seed);
  const cultureById = new Map<number, Culture>(cultures.map((c) => [c.id, c]));
  const namebaseById = new Map<string, Namebase>(namebases.map((nb) => [nb.id, nb]));
  const settlementById = new Map<number, Settlement>(settlements.map((s) => [s.id, s]));
  const defaultNb = namebases[0];
  // Approximate cell spacing in meters for slope grade computation
  const b = state.meta.bounds;
  const midLatRad = ((b.minLat + b.maxLat) * 0.5 * Math.PI) / 180;
  const mapWidthM =
    ((b.maxLon - b.minLon) * Math.PI) / 180 * state.meta.planetRadiusMeters * Math.max(0.15, detCos(midLatRad));
  const mapHeightM = ((b.maxLat - b.minLat) * Math.PI) / 180 * state.meta.planetRadiusMeters;
  const approxCellSpacingM = Math.max(500, Math.sqrt((mapWidthM * mapHeightM) / Math.max(1, n)));
  // 1. Mark cells traversed by land roads/trails (ignoring rail/airship/teleportation for invariance)
  const onLandRoute = new Uint8Array(n);
  for (const r of routes) {
    if (r.medium !== 'land') continue;
    const path = r.cellPath;
    for (let i = 0; i < path.length; i++) {
      const c = path[i]!;
      if (c < n) onLandRoute[c] = 1;
    }
  }
  // 2. Multi-source BFS over dry land from all settlements (Von Thünen proximity rings)
  const hopDist = new Uint8Array(n);
  hopDist.fill(255);
  const nearestSettId = new Int32Array(n);
  nearestSettId.fill(-1);
  const isSettlementCell = new Uint8Array(n);
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;
  const sortedSettlements = [...settlements].sort((a, b2) => a.id - b2.id);
  for (const s of sortedSettlements) {
    const c = s.cellId;
    if (c < 0 || c >= n) continue;
    isSettlementCell[c] = 1;
    if (hopDist[c] === 255) {
      hopDist[c] = 0;
      nearestSettId[c] = s.id;
      queue[qTail++] = c;
    }
  }
  const MAX_RURAL_HOPS = 11;
  while (qHead < qTail) {
    const u = queue[qHead++]!;
    const d = hopDist[u]!;
    if (d >= MAX_RURAL_HOPS) continue;
    const nd = d + 1;
    const sid = nearestSettId[u]!;
    const sOff = mesh.cellNeighborOffsets[u]!;
    const eOff = mesh.cellNeighborOffsets[u + 1]!;
    for (let k = sOff; k < eOff; k++) {
      const v = mesh.cellNeighborIds[k]!;
      if (hopDist[v] !== 255) continue;
      if (cells.elevationMeters[v]! < 0 || cells.waterbodyId[v] !== -1) continue;
      hopDist[v] = nd;
      nearestSettId[v] = sid;
      queue[qTail++] = v;
    }
  }
  // 3. Precompute local slope grade, coastal/lake adjacency, and downhill flow angle per dry cell
  const slopeGrade = new Float32Array(n);
  const touchesCoast = new Uint8Array(n);
  const touchesLake = new Uint8Array(n);
  const flowAngle = new Float32Array(n);
  const hasTectonics = (state.tectonicPlates?.length ?? 0) > 0;
  const hasSeismic = Boolean(cells.seismicHazard && cells.seismicHazard.length === n);
  for (let c = 0; c < n; c++) {
    const elev = cells.elevationMeters[c]!;
    if (elev < 0 || cells.waterbodyId[c] !== -1) continue;
    const sOff = mesh.cellNeighborOffsets[c]!;
    const eOff = mesh.cellNeighborOffsets[c + 1]!;
    let maxDiff = 0;
    let bestDownNb = -1;
    let bestDownDiff = -Infinity;
    const cLon = mesh.cellLon[c]!;
    const cLat = mesh.cellLat[c]!;
    for (let k = sOff; k < eOff; k++) {
      const nb = mesh.cellNeighborIds[k]!;
      const wb = cells.waterbodyId[nb]!;
      if (wb === 0) touchesCoast[c] = 1;
      else if (wb > 0) touchesLake[c] = 1;
      const nbElev = Math.max(0, cells.elevationMeters[nb]!);
      const diff = Math.abs(elev - nbElev);
      if (diff > maxDiff) maxDiff = diff;
      const drop = elev - nbElev;
      if (drop > bestDownDiff) {
        bestDownDiff = drop;
        bestDownNb = nb;
      }
    }
    slopeGrade[c] = maxDiff / approxCellSpacingM;
    if (bestDownNb >= 0) {
      const dx = (mesh.cellLon[bestDownNb]! - cLon) * Math.max(0.2, detCos((cLat * Math.PI) / 180));
      const dy = mesh.cellLat[bestDownNb]! - cLat;
      flowAngle[c] = detAtan2(dy, dx);
    }
  }
  // 4. Classify cell-level macro rural land use
  const clusterFreq = Math.max(0.75, Math.min(6.5, 36 / Math.max(1, b.maxLon - b.minLon)));
  for (let c = 0; c < n; c++) {
    if ((cells.pinnedMask[c]! & PIN_RURAL_LAND_USE) !== 0) continue;
    const elev = cells.elevationMeters[c]!;
    if (elev < 0 || cells.waterbodyId[c] !== -1) {
      landUse[c] = RURAL_LAND_USE_CODE.none;
      continue;
    }

    const hops = hopDist[c]!;
    const biome = BIOMES[cells.biomeId[c]!]!;
    if (biome === 'ice' || biome === 'ocean' || biome === 'lake') {
      landUse[c] = RURAL_LAND_USE_CODE.none;
      continue;
    }

    const temp = cells.tempMeanC[c]!;
    const precip = cells.precipMm[c]!;
    const flux = cells.runoffFlux[c]!;
    const slope = slopeGrade[c]!;
    const seismic = hasSeismic ? cells.seismicHazard[c]! : 0;
    const onRoad = onLandRoute[c] === 1;
    const coast = touchesCoast[c] === 1;
    const lake = touchesLake[c] === 1;

    const culture = cultureById.get(cells.cultureId[c]!);
    const style: ArchitecturalStyle = culture?.architecturalStyle ?? 'medieval-european';
    const sett = (nearestSettId[c] ?? -1) >= 0 ? settlementById.get(nearestSettId[c]!) : undefined;
    const popReachBonus = sett && sett.population >= 18_000 ? 2 : sett && sett.population >= 5_000 ? 1 : 0;
    const effHops = hops - (onRoad ? 1 : 0);

    // Beyond settled reach: only high-value nomadic steppe grazing or rich mineral mountains
    if (hops > 8 + popReachBonus) {
      if (
        (style === 'nomadic' || biome === 'temperate-grassland' || biome === 'savanna') &&
        hops <= 11 &&
        cells.polityId[c]! > 0
      ) {
        landUse[c] = RURAL_LAND_USE_CODE.pasture;
      } else {
        landUse[c] = RURAL_LAND_USE_CODE.none;
      }
      continue;
    }

    const cluster = coarseClusterHash(mesh.cellLon[c]!, mesh.cellLat[c]!, seed, clusterFreq);
    const regime = resolveAgrarianRegime(style, biome, precip, flux, slope);

    // A. Extractive: saltworks on arid/mediterranean coasts & lakes, ore in mountains, stone quarries on rocky hillsides
    const isSaltCoast = (coast || lake) && SALT_BIOMES.has(biome) && hops <= 6 && cluster > 0.56;
    const isMineralUpland =
      hops <= 9 &&
      ((elev >= 720 && slope >= 0.042) ||
        (elev >= 480 && seismic >= 115 && slope >= 0.025) ||
        (elev >= 1200 && biome === 'alpine' && hops <= 6));
    const isQuarryHillside =
      hops <= 5 && elev >= 200 && elev < 640 && slope >= 0.010 && cluster > 0.56;
    if (isSaltCoast || (isMineralUpland && cluster > 0.34) || isQuarryHillside) {
      landUse[c] = RURAL_LAND_USE_CODE['mining-quarry'];
      continue;
    }

    // B. Desert: only habitable along river corridors / oases
    if (biome === 'desert') {
      if (flux >= 5 && hops <= 6) {
        landUse[c] = cluster < 0.28 && hops <= 3 ? RURAL_LAND_USE_CODE.orchard : RURAL_LAND_USE_CODE['arable-irrigated'];
      } else if (flux >= 2 && hops <= 4) {
        landUse[c] = RURAL_LAND_USE_CODE.pasture;
      } else {
        landUse[c] = RURAL_LAND_USE_CODE.none;
      }
      continue;
    }

    // C. Tundra & Alpine: seasonal pastoralism only
    if (biome === 'tundra' || biome === 'alpine') {
      landUse[c] = hops <= 5 ? RURAL_LAND_USE_CODE.pasture : RURAL_LAND_USE_CODE.none;
      continue;
    }

    // D. Orchards, vineyards, olive groves, tea terraces, spice plantations (inner-middle Von Thünen ring)
    const orchardFavored =
      (biome === 'mediterranean-scrub' && hops <= 5 && cluster < 0.34) ||
      ((biome === 'temperate-deciduous-forest' || biome === 'temperate-rainforest') &&
        hops >= 1 &&
        hops <= 3 &&
        temp >= 10.5 &&
        cluster < 0.17) ||
      ((biome === 'tropical-seasonal-forest' || biome === 'tropical-rainforest') &&
        hops <= 4 &&
        cluster < 0.26) ||
      ((style === 'east-asian' || style === 'south-asian' || style === 'xianxia-celestial') &&
        elev >= 240 &&
        elev <= 1150 &&
        precip >= 850 &&
        hops <= 5 &&
        cluster < 0.30);

    if (orchardFavored) {
      landUse[c] = RURAL_LAND_USE_CODE.orchard;
      continue;
    }

    // E. Arable cultivation (Von Thünen inner-middle ring, extended along rivers & roads)
    const arableReach = (flux >= 6 ? 6 : 4) + popReachBonus;
    const arableSuitable =
      temp >= 5.5 &&
      elev < 1450 &&
      (precip >= 340 || flux >= 5) &&
      (style !== 'nomadic' || hops <= 2 || flux >= 8);

    if (arableSuitable && effHops <= arableReach) {
      // On steeper forested uplands outside the immediate settlement ring, favor forestry or pasture
      if (FOREST_BIOMES.has(biome) && hops >= 3 && (slope >= 0.04 || cluster > 0.62)) {
        landUse[c] = RURAL_LAND_USE_CODE.forestry;
      } else if (
        (biome === 'temperate-grassland' || biome === 'savanna') &&
        hops >= 3 &&
        flux < 5 &&
        cluster > 0.56
      ) {
        landUse[c] = RURAL_LAND_USE_CODE.pasture;
      } else if (regime === 'rice-paddy' || regime === 'chinampa-beds') {
        landUse[c] = RURAL_LAND_USE_CODE['arable-paddy'];
      } else if (regime === 'hillside-terrace') {
        landUse[c] = RURAL_LAND_USE_CODE['arable-terrace'];
      } else if (regime === 'irrigated-basin') {
        landUse[c] = RURAL_LAND_USE_CODE['arable-irrigated'];
      } else {
        landUse[c] = RURAL_LAND_USE_CODE['arable-strips'];
      }
      continue;
    }

    // F. Managed forestry & charcoal woods
    if (FOREST_BIOMES.has(biome) && hops <= 6 + popReachBonus) {
      landUse[c] = RURAL_LAND_USE_CODE.forestry;
      continue;
    }

    // G. Outer ring grazing pastures & rangeland
    if (
      (biome === 'temperate-grassland' ||
        biome === 'savanna' ||
        biome === 'mediterranean-scrub' ||
        biome === 'wetland') &&
      hops <= 7 + popReachBonus
    ) {
      landUse[c] = RURAL_LAND_USE_CODE.pasture;
      continue;
    }

    landUse[c] = RURAL_LAND_USE_CODE.none;
  }
  // 5. Light 1-pass majority smoothing over non-pinned rural cells to eliminate single-cell speckles
  const smoothed = new Uint8Array(landUse);
  const counts = new Uint16Array(9);
  return {
    b, counts, cultureById, defaultNb, flowAngle, hasSeismic, hasTectonics, hopDist, isSettlementCell, namebaseById, nearestSettId,
    onLandRoute, rng, seed, slopeGrade, smoothed, sortedSettlements, touchesCoast, touchesLake,
  };
}

export type RuralEconomyB = ReturnType<typeof ruralEconomyB>;
