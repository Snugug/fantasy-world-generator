import { generateSubdivisions } from '../subdivisions.js';
import type { GenerateSettlementsAndPolitiesArgs } from './generate-settlements-and-polities-args.js';
import type { SettlementsAndPolitiesPlaceCandidateBurg } from './place-candidate-burg.js';
import { isCoastalLandCell } from './resolve-settlement-anchor.js';
import type { SettlementsAndPolitiesTryPlaceCapital } from './try-place-capital.js';
import { haversineMeters, type Settlement } from '@fantasy-maps/core';

/** Part of `generateSettlementsAndPolities`: Set-up. */
export function settlementsAndPolitiesSettlementsAndPolitiesPart3(
  args: GenerateSettlementsAndPolitiesArgs, tryPlaceCapitalPart: SettlementsAndPolitiesTryPlaceCapital,
  placeCandidateBurgPart: SettlementsAndPolitiesPlaceCandidateBurg,
) {
  const { state } = args;
  const { cells, maxNeighborElev, meta, polities, scores, settlements } = tryPlaceCapitalPart;
  const { baseTownSpacing, maxProvincialsPerPolity, settlementsByPolityId } = placeCandidateBurgPart;
  for (const p of polities) {
    const pSetts = settlementsByPolityId.get(p.id);
    if (!pSetts || pSetts.length < 3) continue;
    const existingMajor = pSetts.filter(
      (s) => s.administrativeTier === 'capital' || s.administrativeTier === 'provincial',
    );
    let provCount = existingMajor.filter((s) => s.administrativeTier === 'provincial').length;
    const desiredTotalProv = Math.min(
      maxProvincialsPerPolity,
      Math.max(2, Math.round(pSetts.length * 0.09)),
    );
    if (provCount >= desiredTotalProv) continue;

    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let sumLon = 0;
    let sumLat = 0;
    for (const s of pSetts) {
      if (s.lon < minLon) minLon = s.lon;
      if (s.lon > maxLon) maxLon = s.lon;
      if (s.lat < minLat) minLat = s.lat;
      if (s.lat > maxLat) maxLat = s.lat;
      sumLon += s.lon;
      sumLat += s.lat;
    }
    const centLon = sumLon / pSetts.length;
    const centLat = sumLat / pSetts.length;
    const politySpanMeters = haversineMeters(
      minLon,
      minLat,
      maxLon,
      maxLat,
      meta.planetRadiusMeters,
    );
    const heartlandBonus = (s: Settlement): number => {
      if (politySpanMeters < 1000) return 0;
      const dCent = haversineMeters(s.lon, s.lat, centLon, centLat, meta.planetRadiusMeters);
      return Math.max(0, 1 - dCent / (politySpanMeters * 0.45)) * 0.32;
    };

    const inlandAll = pSetts
      .filter(
        (s) =>
          !s.pinned &&
          s.administrativeTier !== 'capital' &&
          s.administrativeTier !== 'provincial' &&
          !isCoastalLandCell(state, s.cellId),
      )
      .sort((x, y) => {
        const sx =
          scores[x.cellId]! +
          Math.min(0.35, cells.runoffFlux[x.cellId]! / 24) -
          (cells.elevationMeters[x.cellId]! > 500 ? 0.25 : 0) +
          heartlandBonus(x);
        const sy =
          scores[y.cellId]! +
          Math.min(0.35, cells.runoffFlux[y.cellId]! / 24) -
          (cells.elevationMeters[y.cellId]! > 500 ? 0.25 : 0) +
          heartlandBonus(y);
        return sy - sx || x.id - y.id;
      });
    const lowlandInland = inlandAll.filter(
      (s) => cells.elevationMeters[s.cellId]! <= 380 && maxNeighborElev(s.cellId) <= 560,
    );
    const uplandFallback = inlandAll.filter(
      (s) => !(cells.elevationMeters[s.cellId]! <= 380 && maxNeighborElev(s.cellId) <= 560),
    );

    const targetSep = Math.max(baseTownSpacing * 1.15, politySpanMeters * 0.22);
    const promoteFromPool = (pool: Settlement[], limit: number): void => {
      for (const spacingMult of [1.0, 0.68, 0.42]) {
        const minSep = targetSep * spacingMult;
        for (const cand of pool) {
          if (provCount >= limit) break;
          if (cand.administrativeTier === 'provincial') continue;
          const tooClose = existingMajor.some(
            (m) =>
              haversineMeters(cand.lon, cand.lat, m.lon, m.lat, meta.planetRadiusMeters) < minSep,
          );
          if (tooClose) continue;
          cand.administrativeTier = 'provincial';
          existingMajor.push(cand);
          provCount++;
        }
      }
    };
    promoteFromPool(lowlandInland, desiredTotalProv);
    const minFallbackProv = Math.min(2, desiredTotalProv);
    if (provCount < minFallbackProv) {
      promoteFromPool(uplandFallback, minFallbackProv);
    }
  }
  for (const s of settlements) {
    if (!s.pinned || s.cultureId === 0) {
      s.cultureId = cells.cultureId[s.cellId]!;
    }
  }
  state.polities = polities;
  state.settlements = settlements;
  generateSubdivisions(state);
}

export type SettlementsAndPolitiesSettlementsAndPolitiesPart3 = ReturnType<typeof settlementsAndPolitiesSettlementsAndPolitiesPart3>;
