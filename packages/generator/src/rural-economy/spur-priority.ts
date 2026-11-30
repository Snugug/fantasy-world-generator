import { generateBurgName } from '../naming.js';
import type { RuralEconomyB } from './b.js';
import { defaultRadiusMetersFor } from './default-radius-meters-for.js';
import { describeRuralSite } from './describe-rural-site.js';
import type { GenerateRuralEconomyArgs } from './generate-rural-economy-args.js';
import type { RuralEconomyIsTooClose } from './is-too-close.js';
import { FOREST_BIOMES, resolveAgrarianRegime } from './resolve-mine-deposit.js';
import type { RuralEconomyRoutes } from './routes.js';
import {
  type ArchitecturalStyle,
  BIOMES,
  createPrng,
  deriveSeed,
  ruralSiteCategoryOf,
  type RuralSiteKind,
  type Settlement,
} from '@fantasy-maps/core';

/**
 * Part of `generateRuralEconomy`: `nextSiteId`, `usedNames`, `usedSiteCells`, `placedOreMineCells`, `seenGemSpecialties`, `settlementByCell` and what goes with them.
 */
export function ruralEconomySpurPriority(
  args: GenerateRuralEconomyArgs, routesPart: RuralEconomyRoutes, bPart: RuralEconomyB, isTooClosePart: RuralEconomyIsTooClose,
) {
  const { state } = args;
  const { cells, mesh, n, pinnedSites, routes } = routesPart;
  const {
    cultureById, defaultNb, flowAngle, hasSeismic, hasTectonics, isSettlementCell, namebaseById, nearestSettId, onLandRoute, rng, seed,
    slopeGrade, sortedSettlements, touchesCoast,
  } = bPart;
  const { buckets, isTooClose, occupiedCells, placedCoords, quotas, ruralSites } = isTooClosePart;
  let nextSiteId = pinnedSites.reduce((m, s) => Math.max(m, s.id), 0) + 1;
  const usedNames = new Set<string>(pinnedSites.map((s) => s.name));
  const usedSiteCells = new Set<number>(occupiedCells);
  const placedOreMineCells: number[] = [];
  const seenGemSpecialties = new Set<string>();
  for (const [kind, quota] of quotas) {
    // Smelters / bloomeries are sited strictly within 1-2 cells of an actual placed ore mine
    // where wood charcoal or waterpower meets the ore — never isolated 200 km away in wilderness!
    if (kind === 'smelter' && placedOreMineCells.length > 0) {
      const smelterSeen = new Set<number>();
      for (const mineCell of placedOreMineCells) {
        const ring1: number[] = [];
        const s1 = mesh.cellNeighborOffsets[mineCell]!;
        const e1 = mesh.cellNeighborOffsets[mineCell + 1]!;
        for (let k = s1; k < e1; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (cells.elevationMeters[nb]! >= 0 && cells.waterbodyId[nb] === -1) ring1.push(nb);
        }
        const candidates2 = new Set<number>(ring1);
        for (const r1 of ring1) {
          const s2 = mesh.cellNeighborOffsets[r1]!;
          const e2 = mesh.cellNeighborOffsets[r1 + 1]!;
          for (let k = s2; k < e2; k++) {
            const nb2 = mesh.cellNeighborIds[k]!;
            if (cells.elevationMeters[nb2]! >= 0 && cells.waterbodyId[nb2] === -1) candidates2.add(nb2);
          }
        }
        for (const c of candidates2) {
          if (c === mineCell || smelterSeen.has(c) || usedSiteCells.has(c) || isSettlementCell[c] === 1) continue;
          smelterSeen.add(c);
          const bName = BIOMES[cells.biomeId[c]!]!;
          const isWooded = FOREST_BIOMES.has(bName);
          const hasStream = (cells.runoffFlux[c] ?? 0) >= 5;
          if (!isWooded && !hasStream && onLandRoute[c] !== 1) continue;
          const isAdj1 = ring1.includes(c);
          buckets.smelter.push({
            cellId: c,
            kind: 'smelter',
            score:
              (isAdj1 ? 1.3 : 0.95) +
              (isWooded ? 0.35 : 0) +
              (hasStream ? 0.35 : 0) +
              (onLandRoute[c] === 1 ? 0.25 : 0) +
              rng.next() * 0.2,
          });
        }
      }
    }

    const list = buckets[kind];
    list.sort((a, b2) => b2.score - a.score || a.cellId - b2.cellId);
    let placedForKind = 0;
    const spacingMult = kind === 'mine' || kind === 'saltworks' ? 0.72 : kind === 'smelter' ? 0.45 : 1.0;

    for (let i = 0; i < list.length && placedForKind < quota; i++) {
      const cand = list[i]!;
      const c = cand.cellId;
      if (usedSiteCells.has(c)) continue;
      const lon = mesh.cellLon[c]!;
      const lat = mesh.cellLat[c]!;
      if (isTooClose(lon, lat, spacingMult)) continue;

      const cultureId = cells.cultureId[c]!;
      const culture = cultureById.get(cultureId);
      const style: ArchitecturalStyle = culture?.architecturalStyle ?? 'medieval-european';
      const biome = BIOMES[cells.biomeId[c]!]!;
      const elev = cells.elevationMeters[c]!;
      const temp = cells.tempMeanC[c]!;
      const precip = cells.precipMm[c]!;
      const flux = cells.runoffFlux[c]!;
      const slope = slopeGrade[c]!;
      const onCoast = touchesCoast[c] === 1;
      const regime = resolveAgrarianRegime(style, biome, precip, flux, slope);

      const siteSeed = deriveSeed(seed, `rural-site:${c}:${kind}`);
      const siteRng = createPrng(siteSeed);
      const seismic = hasSeismic ? cells.seismicHazard![c]! : 0;
      let desc = describeRuralSite(
        kind,
        regime,
        biome,
        style,
        elev,
        temp,
        seismic,
        onCoast,
        hasTectonics,
        siteRng.next(),
      );
      // Encourage geological diversity across gem mines so iconic deposits (Diamond, Ruby,
      // Sapphire, Emerald, Turquoise, Opal, Jade, Topaz, Aquamarine, Amethyst, Garnet, Amber)
      // appear instead of repeating the same gem everywhere.
      if (kind === 'mine' && desc.goods.includes('gems')) {
        if (seenGemSpecialties.has(desc.specialty)) {
          const maxGemRoll = seismic >= 95 || elev >= 1100 ? 0.45 : hasTectonics ? 0.39 : 0.31;
          for (let attempt = 0; attempt < 12; attempt++) {
            const alt = describeRuralSite(
              kind,
              regime,
              biome,
              style,
              elev,
              temp,
              seismic,
              onCoast,
              hasTectonics,
              siteRng.next() * maxGemRoll,
            );
            if (alt.goods.includes('gems') && !seenGemSpecialties.has(alt.specialty)) {
              desc = alt;
              break;
            }
          }
        }
        seenGemSpecialties.add(desc.specialty);
      }

      const nb = (culture ? namebaseById.get(culture.namebaseId) : undefined) ?? defaultNb;
      const suffix = desc.suffixes[Math.floor(siteRng.next() * desc.suffixes.length)] ?? 'Works';
      let baseName = nb ? generateBurgName(nb, siteRng, usedNames) : `Site ${nextSiteId}`;
      let fullName = `${baseName} ${suffix}`;
      if (usedNames.has(fullName)) {
        baseName = nb ? generateBurgName(nb, siteRng, usedNames) : `Site ${nextSiteId}`;
        fullName = `${baseName} ${suffix}`;
      }
      usedNames.add(fullName);

      // Orientation aligned to river flow, hillslope contour, or gentle deterministic angle
      const orientationRad =
        flux >= 6
          ? flowAngle[c]!
          : slope >= 0.025
            ? flowAngle[c]! + Math.PI * 0.5
            : (siteRng.next() - 0.5) * Math.PI;

      ruralSites.push({
        id: nextSiteId++,
        name: fullName,
        kind,
        category: ruralSiteCategoryOf(kind),
        specialty: desc.specialty,
        technique: desc.technique,
        regime,
        cellId: c,
        lon,
        lat,
        polityId: cells.polityId[c]!,
        cultureId,
        style,
        nearestSettlementId: nearestSettId[c]!,
        orientationRad,
        radiusMeters: Math.round(defaultRadiusMetersFor(kind) * (0.88 + siteRng.next() * 0.24)),
        siteSeed,
        goods: desc.goods,
        siteContext: {
          onRiver: flux >= 6,
          onCoast,
          nearRoad: onLandRoute[c] === 1,
          slopeGrade: Number(slope.toFixed(4)),
          elevationMeters: Math.round(elev),
        },
        pinned: false,
      });

      usedSiteCells.add(c);
      if (kind === 'mine' && desc.goods.includes('ore')) {
        placedOreMineCells.push(c);
      }
      placedCoords.push([lon, lat]);
      placedForKind++;
    }
  }
  // 7. Build first-class terrain-routed `Route` spurs connecting countryside mines, quarries,
  // saltworks, smelters, and off-road sites cleanly into the existing road & city gate network.
  const settlementByCell = new Map<number, Settlement>(sortedSettlements.map((s) => [s.cellId, s]));
  const networkCoordByCell = new Map<number, [number, number]>();
  const networkSettByCell = new Map<number, number>();
  for (const s of sortedSettlements) {
    networkCoordByCell.set(s.cellId, [s.lon, s.lat]);
    networkSettByCell.set(s.cellId, s.id);
  }
  for (const r of routes) {
    if (r.medium !== 'land' || r.toRuralSiteId !== undefined) continue;
    const path = r.cellPath;
    const coords = r.coordinates;
    const ptCount = coords.length >>> 1;
    if (path.length === 0 || ptCount === 0) continue;
    for (let i = 0; i < path.length; i++) {
      const c = path[i]!;
      if (c >= n || networkCoordByCell.has(c)) continue;
      const cx = mesh.cellLon[c]!;
      const cy = mesh.cellLat[c]!;
      const approxIdx = Math.min(ptCount - 1, Math.round((i / Math.max(1, path.length - 1)) * (ptCount - 1)));
      const lo = Math.max(0, approxIdx - 4);
      const hi = Math.min(ptCount - 1, approxIdx + 4);
      let bestX = cx;
      let bestY = cy;
      let bestD2 = Infinity;
      for (let k = lo; k <= hi; k++) {
        const px = coords[k * 2]!;
        const py = coords[k * 2 + 1]!;
        const d2 = (px - cx) * (px - cx) + (py - cy) * (py - cy);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestX = px;
          bestY = py;
        }
      }
      networkCoordByCell.set(c, [bestX, bestY]);
      networkSettByCell.set(c, nearestSettId[c]! >= 0 ? nearestSettId[c]! : r.fromSettlementId);
    }
  }
  const spurPriority = (k: RuralSiteKind): number => {
    if (k === 'mine' || k === 'quarry' || k === 'saltworks') return 0;
    if (k === 'smelter' || k === 'kiln-works' || k === 'brewery-winery') return 1;
    return 2;
  };
  const sitesForSpurs = [...ruralSites].sort((a, b2) => spurPriority(a.kind) - spurPriority(b2.kind) || a.id - b2.id);
  // Reusable Dijkstra buffers for fast bounded spur routing
  const distArr = new Float64Array(n);
  const parentArr = new Int32Array(n);
  const hopsArr = new Uint8Array(n);
  const seenArr = new Uint32Array(n);
  const searchGen = { now: 0 };
  const MAX_SPUR_HOPS = 24;
  const R = state.meta.planetRadiusMeters;
  return {
    MAX_SPUR_HOPS, R, distArr, hopsArr, networkCoordByCell, networkSettByCell, parentArr, searchGen, seenArr, settlementByCell,
    sitesForSpurs,
  };
}

export type RuralEconomySpurPriority = ReturnType<typeof ruralEconomySpurPriority>;
