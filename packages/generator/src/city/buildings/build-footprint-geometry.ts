// `WardEntryWithBbox`, `findWardIdAt`, `buildFootprintGeometry`, `resolveWardBuildingKind`, `TARGET_RANGE_BY_BAND`.
import {
  ellipsePoly,
  insetPoly,
  lShapePoly,
  pointInPoly,
  type Pt,
  rectPoly,
  regularPoly,
  teardropPoly,
  uShapePoly,
} from '../geom-helpers.js';
import type { CitySiteContext } from '../site-context.js';
import type { CityStyleProfile } from '../style-profiles.js';
import type { CityBuildingKind, Prng, SettlementScaleBand } from '@fantasy-maps/core';

export const TARGET_RANGE_BY_BAND: Readonly<Record<SettlementScaleBand, [number, number, number]>> = {
  village: [30, 80, 58],
  town: [120, 350, 310],
  city: [400, 900, 780],
  metropolis: [900, 1800, 1050],
};

export interface WardEntryWithBbox {
  id: string;
  ring: Pt[];
  bbox: [number, number, number, number];
}

export function findWardIdAt(x: number, y: number, wardEntries: ReadonlyArray<WardEntryWithBbox>): string {
  for (let i = 0; i < wardEntries.length; i++) {
    const entry = wardEntries[i]!;
    const [minX, minY, maxX, maxY] = entry.bbox;
    if (x < minX || x > maxX || y < minY || y > maxY) continue;
    if (pointInPoly(x, y, entry.ring)) return entry.id;
  }
  return wardEntries[0]?.id ?? 'ward-0';
}

export function buildFootprintGeometry(
  profile: CityStyleProfile,
  cx: number,
  cy: number,
  w: number,
  d: number,
  angleRad: number,
  rng: Prng,
): { ring: Pt[]; hole?: Pt[]; kind: CityBuildingKind; heightClass: 1 | 2 | 3 } {
  const arch = profile.archetype;
  let kind: CityBuildingKind = profile.buildingKind;
  let heightClass: 1 | 2 | 3 = rng.next() < 0.18 ? 3 : rng.next() < 0.55 ? 2 : 1;

  if (arch === 'ger-tent') {
    const r = Math.max(4.5, Math.min(w, d) * 0.48);
    return { ring: regularPoly(10, r, angleRad, cx, cy), kind: 'tent', heightClass: 1 };
  }
  if (arch === 'turf-smial') {
    return { ring: ellipsePoly(w * 0.52, d * 0.48, 10, angleRad, cx, cy), kind: 'burrow', heightClass: 1 };
  }
  if (arch === 'canopy-deck') {
    const r = Math.max(5.5, Math.min(w, d) * 0.52);
    return { ring: regularPoly(8, r, angleRad, cx, cy), kind: 'canopy-deck', heightClass: 2 };
  }
  if (arch === 'hive-hex') {
    const r = Math.max(5.5, Math.min(w, d) * 0.52);
    const outer = regularPoly(6, r, angleRad, cx, cy);
    const hole = rng.next() < profile.courtyardProb ? insetPoly(outer, 0.42, [cx, cy]) : undefined;
    return { ring: outer, hole, kind: 'hive-cell', heightClass };
  }
  if (arch === 'flora-pod') {
    return { ring: teardropPoly(w * 1.1, d * 0.9, angleRad, cx, cy), kind: 'flora-pod', heightClass };
  }
  if (arch === 'clockwork-gear') {
    const roll = rng.next();
    if (roll < 0.28) {
      return { ring: regularPoly(8, Math.min(w, d) * 0.5, angleRad, cx, cy), kind: 'clockwork-module', heightClass: 2 };
    }
    return { ring: rectPoly(w, d, angleRad, cx, cy), kind: 'clockwork-module', heightClass };
  }
  if (arch === 'cyclopean-monolith') {
    const outer = rng.next() < 0.35 ? regularPoly(8, w * 0.52, angleRad, cx, cy) : rectPoly(w, d, angleRad, cx, cy);
    const hole = rng.next() < 0.3 ? insetPoly(outer, 0.4, [cx, cy]) : undefined;
    return { ring: outer, hole, kind: 'residential', heightClass: 3 };
  }
  if (arch === 'lotus-court') {
    const roll = rng.next();
    if (roll < 0.38) {
      const outer = regularPoly(8, Math.max(w, d) * 0.52, angleRad, cx, cy);
      const hole = rng.next() < 0.45 ? insetPoly(outer, 0.42, [cx, cy]) : undefined;
      return { ring: outer, hole, kind: 'dock', heightClass: 2 };
    }
    if (roll < 0.72) {
      return { ring: rectPoly(w * 1.15, d * 0.85, angleRad, cx, cy), kind: 'residential', heightClass };
    }
    return { ring: lShapePoly(w * 1.08, d * 1.02, 0.50, 0.50, angleRad, cx, cy), kind: 'dock', heightClass };
  }
  if (arch === 'terraced-roomblock') {
    if (rng.next() < 0.14) {
      return { ring: regularPoly(10, Math.min(w, d) * 0.44, angleRad, cx, cy), kind: 'shrine', heightClass: 1 };
    }
    const ring = rng.next() < 0.4 ? uShapePoly(w, d, 0.32, 0.36, angleRad, cx, cy) : lShapePoly(w, d, 0.55, 0.55, angleRad, cx, cy);
    return { ring, kind: 'residential', heightClass };
  }

  // Courtyard, burgage, longhouse, patio, compound styles
  const roll = rng.next();
  if (roll < profile.courtyardProb) {
    const outer = rectPoly(w, d, angleRad, cx, cy);
    const hole = insetPoly(outer, 0.42, [cx, cy]);
    return { ring: outer, hole, kind, heightClass };
  }
  if (arch === 'burgage-ribbon' && roll < 0.42) {
    return { ring: lShapePoly(w, d, 0.52, 0.52, angleRad, cx, cy), kind, heightClass };
  }
  if ((arch === 'siheyuan-ward' || arch === 'kancha-compound') && roll < 0.88) {
    return { ring: uShapePoly(w, d, 0.28, 0.32, angleRad, cx, cy), kind, heightClass };
  }
  if (rng.next() < 0.1) kind = 'commercial';
  else if (rng.next() < 0.08) kind = 'workshop';
  return { ring: rectPoly(w, d, angleRad, cx, cy), kind, heightClass };
}

export function resolveWardBuildingKind(
  baseKind: CityBuildingKind,
  landUse: string | undefined,
  economy: CitySiteContext['settlement']['economy'],
  rng: Prng,
): CityBuildingKind {
  // Preserve distinctive fantasy / vernacular residential forms except in explicit craft/industrial/commercial wards
  if (
    baseKind !== 'residential' &&
    baseKind !== 'commercial' &&
    baseKind !== 'workshop'
  ) {
    return baseKind;
  }
  if (!landUse) return baseKind;
  const prod = economy.production ?? {};
  const sectors = economy.sectors ?? {};
  const hasOre = (prod.ore ?? 0) > 5 || (sectors.mining ?? 0) >= 0.08 || (sectors.metallurgy ?? 0) >= 0.08;
  const hasTimber = (prod.timber ?? 0) > 15 || (sectors.forestry ?? 0) >= 0.08;
  const hasLivestock = (prod.livestock ?? 0) > 5 || (prod.leatherwork ?? 0) > 1 || (sectors.livestock ?? 0) >= 0.08;
  const r = rng.next();

  if (landUse === 'artisanal') {
    // Genuine craft quarter: artisan workshops, forges, bakeries, brewhouses, kilns, and guild storefronts
    if (r < 0.34) return 'workshop';
    if (r < 0.44) return 'smithy';
    if (r < 0.51) return 'bakery';
    if (r < 0.57) return 'brewery';
    if (r < 0.63) return 'kiln';
    if (r < 0.74) return 'commercial';
    return 'residential';
  }
  if (landUse === 'industrial') {
    // Heavy outer industry & storage: warehouses, workshops, kilns, tanneries, forges/smelters, sawmills (economy-gated!)
    if (r < 0.24) return 'warehouse';
    if (r < 0.40) return 'workshop';
    if (r < 0.48) return 'kiln';
    if (r < 0.55 && hasLivestock) return 'tannery';
    if (r < 0.61 && hasOre) return 'smelter';
    if (r < 0.66 && hasTimber) return 'sawmill';
    if (r < 0.72) return 'smithy';
    return 'residential';
  }
  if (landUse === 'commercial') {
    if (r < 0.38) return 'commercial';
    if (r < 0.50) return 'warehouse';
    if (r < 0.57) return 'bakery';
    if (r < 0.63) return 'workshop';
    return 'residential';
  }
  if (landUse === 'maritime') {
    if (r < 0.30) return 'warehouse';
    if (r < 0.42) return 'commercial';
    if (r < 0.50) return 'workshop';
    return 'residential';
  }
  return baseKind;
}
