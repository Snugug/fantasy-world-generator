import type { RealizedSettlementGeometry, WorldState } from '@fantasy-maps/core';
import { buildCityLocalRiverGuard } from './build-city-local-river-guard.js';
import type { CityLocalWaterIndex } from './city-local-water-index.js';
import { distSqPointToFlatRing, distSqPointToSegment, pointInFlatPoly } from './local-poly-geom.js';

export interface LocalRiverSegment {
  riverId: number;
  channelIdx: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  halfW: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface LocalRiverPolygon {
  riverId: number;
  outer: Float64Array;
  holes: Float64Array[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CityLocalRiverGuard {
  readonly isEmpty: boolean;
  readonly hasRivers: boolean;
  readonly riverMinX: number;
  readonly riverMinY: number;
  readonly riverMaxX: number;
  readonly riverMaxY: number;
  readonly segments: readonly LocalRiverSegment[];
  readonly polygons: readonly LocalRiverPolygon[];
  readonly mainEndpoints: ReadonlyMap<number, ReadonlyArray<readonly [number, number]>>;
  readonly water: CityLocalWaterIndex;
}

interface CachedCityGuardEntry {
  radiusM: number;
  hasGeom: boolean;
  guard: CityLocalRiverGuard;
}

const riverGuardCache = new WeakMap<WorldState, Map<number, CachedCityGuardEntry>>();

/** Returns cached city-local river, ocean, lake, quay, and plaza guard (tile-boundary deterministic). */
export function getCityLocalRiverGuard(
  state: WorldState,
  settlementId: number,
  originLon: number,
  originLat: number,
  maxInfluenceM: number,
  geom?: RealizedSettlementGeometry | null,
): CityLocalRiverGuard {
  let byCity = riverGuardCache.get(state);
  if (!byCity) {
    byCity = new Map();
    riverGuardCache.set(state, byCity);
  }
  const reqR = Math.max(1_250, Math.ceil((maxInfluenceM + 150) / 250) * 250);
  const wantGeom = geom != null;
  const existing = byCity.get(settlementId);
  if (existing && existing.radiusM >= reqR && (existing.hasGeom || !wantGeom)) return existing.guard;
  const guard = buildCityLocalRiverGuard(state, originLon, originLat, reqR, geom);
  byCity.set(settlementId, { radiusM: reqR, hasGeom: wantGeom || (existing?.hasGeom ?? false), guard });
  return guard;
}

export function classifyPointInRiver(
  guard: CityLocalRiverGuard,
  xM: number,
  yM: number,
  padM: number = 5.0,
): { inWater: boolean; riverId: number } {
  if (!guard.hasRivers) return { inWater: false, riverId: -1 };
  if (xM < guard.riverMinX - padM || xM > guard.riverMaxX + padM || yM < guard.riverMinY - padM || yM > guard.riverMaxY + padM) {
    return { inWater: false, riverId: -1 };
  }
  const pad2 = padM * padM;
  for (let i = 0; i < guard.polygons.length; i++) {
    const p = guard.polygons[i]!;
    if (xM < p.minX - padM || xM > p.maxX + padM || yM < p.minY - padM || yM > p.maxY + padM) continue;
    if (pointInFlatPoly(xM, yM, p.outer)) {
      let inHole = false;
      for (let hi = 0; hi < p.holes.length; hi++) {
        if (pointInFlatPoly(xM, yM, p.holes[hi]!)) {
          inHole = true;
          break;
        }
      }
      if (!inHole) return { inWater: true, riverId: p.riverId };
    }
    if (padM > 0 && distSqPointToFlatRing(xM, yM, p.outer) < pad2) {
      return { inWater: true, riverId: p.riverId };
    }
  }
  for (let i = 0; i < guard.segments.length; i++) {
    const s = guard.segments[i]!;
    const r = s.halfW + padM;
    if (xM < s.minX - r || xM > s.maxX + r || yM < s.minY - r || yM > s.maxY + r) continue;
    if (distSqPointToSegment(xM, yM, s.ax, s.ay, s.bx, s.by) < r * r) {
      return { inWater: true, riverId: s.riverId };
    }
  }
  return { inWater: false, riverId: -1 };
}
