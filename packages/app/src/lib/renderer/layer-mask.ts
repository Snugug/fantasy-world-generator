import type { MapStyleSpec } from '../map-style/types.js';
import type { DrawnNameBox, VisibleSymbolHit } from './hit-types.js';

/** Exact 49-layer registry matching `fmg_worldgen::bakeoff_world_gpu::StudioLayerId` (0..48). */
export const STUDIO_LAYER_IDS = [
  'map-ocean',
  'landmass',
  'hypsometric-tint',
  'biomes',
  'polities',
  'provinces',
  'municipalities',
  'religions',
  'languages',
  'cultures',
  'land-use',
  'seismic-zones',
  'terrain',
  'city-ground',
  'city-rail-ground',
  'lakes',
  'rivers',
  'river-water',
  'river-bars',
  'city-water',
  'waterfalls',
  'municipality-borders',
  'province-borders',
  'borders',
  'fault-lines',
  'city-streets',
  'routes',
  'city-rail-tracks',
  'rails',
  'rail-services',
  'airships',
  'teleportation',
  'coastlines',
  'map-frame',
  'city-walls',
  'city-buildings',
  'city-details',
  'city-rail-details',
  'municipality-labels',
  'province-labels',
  'natural-landmarks',
  'volcanoes',
  'waterfall-labels',
  'country-labels',
  'cells',
  'city-labels',
  'city-micro-labels',
  'mines-quarries',
  'rural-sites',
] as const;

export const STUDIO_LAYER_INDEX: ReadonlyMap<string, number> = new Map(
  STUDIO_LAYER_IDS.map((id, idx) => [id, idx]),
);

/** Stride (`f32` count) of each entry in `BakeoffWebGl2GpuEngine::visible_symbols_snapshot()`. */
export const DRAWN_SYMBOL_STRIDE = 12;

interface SymbolHitClass {
  kind: VisibleSymbolHit['kind'];
  priority: number;
}

/** Encodes a `MapStyleSpec`'s layer visibility into the 64-bit `(lo, hi)` bitmask used by Rust. */
export function encodeStyleVisibilityMask(style: MapStyleSpec): { lo: number; hi: number } {
  let lo = 0;
  let hi = 0;
  for (const layer of style.layers) {
    if (!layer.visible) continue;
    const idx = STUDIO_LAYER_INDEX.get(layer.id);
    if (idx === undefined) continue;
    if (idx < 32) lo |= 1 << idx;
    else hi |= 1 << (idx - 32);
  }
  return { lo: lo >>> 0, hi: hi >>> 0 };
}

function classifySymbolHit(layerId: number, category: number): SymbolHitClass | null {
  const source = STUDIO_LAYER_IDS[layerId];
  if (!source) return null;
  if (source === 'country-labels') return { kind: 'realm', priority: 2 };
  if (source === 'city-labels') {
    // Capital stars (cat 14) & city names (cat 1..4) beat realm titles; non-capital dots (11..13) yield.
    return category >= 11 && category <= 13
      ? { kind: 'city', priority: 1 }
      : { kind: 'city', priority: 3 };
  }
  if (source === 'city-micro-labels') {
    return category === 20 ? { kind: 'ward', priority: 4 } : { kind: 'landmark', priority: 5 };
  }
  if (source === 'volcanoes') return { kind: 'volcano', priority: 3 };
  if (source === 'natural-landmarks') return { kind: 'natural-landmark', priority: 2 };
  if (source === 'rural-sites' || source === 'mines-quarries') {
    return { kind: 'rural-site', priority: 3 };
  }
  // Province, municipality, and waterfall labels are not direct symbol-hit targets; returning
  // `null` lets clicks fall through cleanly to terrain/subdivision/waterfall inspection.
  return null;
}

function collectLabeledCityKeys(snapshot: Float32Array): {
  entities: Set<number>;
  anchors: Set<string>;
} {
  const cityLayerId = STUDIO_LAYER_INDEX.get('city-labels') ?? -1;
  const entities = new Set<number>();
  const anchors = new Set<string>();
  for (let i = 0; i + DRAWN_SYMBOL_STRIDE <= snapshot.length; i += DRAWN_SYMBOL_STRIDE) {
    if (Math.round(snapshot[i + 9]!) !== cityLayerId) continue;
    if (Math.round(snapshot[i + 11]!) !== 0) continue;
    const entityId = Math.round(snapshot[i + 10]!);
    if (entityId > 0) entities.add(entityId);
    anchors.add(`${Math.round(snapshot[i + 4]! * 4)},${Math.round(snapshot[i + 5]! * 4)}`);
  }
  return { entities, anchors };
}

function isBareUnlabeledTownDot(
  source: string,
  symbolKind: number,
  category: number,
  entityId: number,
  anchorX: number,
  anchorY: number,
  labeledCities: { entities: Set<number>; anchors: Set<string> },
): boolean {
  // Match `c71a779d:extract-symbol-boxes.ts:89-95`: drop bare town/seat dots (cat 11..13) whose
  // text label was collision-culled; capital stars (cat 14) stay clickable on their own.
  if (source !== 'city-labels' || symbolKind !== 1 || category < 11 || category > 13) return false;
  if (entityId > 0 && labeledCities.entities.has(entityId)) return false;
  const anchorKey = `${Math.round(anchorX * 4)},${Math.round(anchorY * 4)}`;
  return !labeledCities.anchors.has(anchorKey);
}

/** Queries the latest Rust-culled visible drawn symbols synchronously on the main thread. */
export function queryVisibleSymbolFromSnapshot(
  snapshot: Float32Array,
  sx: number,
  sy: number,
  extraPadPx = 0,
): VisibleSymbolHit | null {
  const labeledCities = collectLabeledCityKeys(snapshot);
  let best: VisibleSymbolHit | null = null;
  let bestPriority = -1;
  let bestDistSq = Infinity;
  const pad = Math.max(0, extraPadPx);
  for (let i = 0; i + DRAWN_SYMBOL_STRIDE <= snapshot.length; i += DRAWN_SYMBOL_STRIDE) {
    const left = snapshot[i]! - pad;
    const top = snapshot[i + 1]! - pad;
    const right = snapshot[i + 2]! + pad;
    const bottom = snapshot[i + 3]! + pad;
    if (sx < left || sx > right || sy < top || sy > bottom) continue;
    const layerId = Math.round(snapshot[i + 9]!);
    const category = Math.round(snapshot[i + 8]!);
    const cls = classifySymbolHit(layerId, category);
    if (!cls || cls.priority < bestPriority) continue;
    const source = STUDIO_LAYER_IDS[layerId]!;
    const entityId = Math.round(snapshot[i + 10]!);
    const symbolKind = Math.round(snapshot[i + 11]!);
    const ax = snapshot[i + 4]!;
    const ay = snapshot[i + 5]!;
    if (isBareUnlabeledTownDot(source, symbolKind, category, entityId, ax, ay, labeledCities)) {
      continue;
    }
    const d2 = (sx - (left + right) * 0.5) ** 2 + (sy - (top + bottom) * 0.5) ** 2;
    if (cls.priority > bestPriority || d2 < bestDistSq) {
      bestPriority = cls.priority;
      bestDistSq = d2;
      best = { lon: snapshot[i + 6]!, lat: snapshot[i + 7]!, anchorScreenX: ax, anchorScreenY: ay, category, kind: cls.kind, source };
    }
  }
  return best;
}

/** Finds the drawn screen text box for a settlement/feature near `(lon, lat)`. */
export function findDrawnNameBoxFromSnapshot(
  snapshot: Float32Array,
  lon: number,
  lat: number,
): DrawnNameBox | null {
  let best: DrawnNameBox | null = null;
  let bestDistSq = 1e-4;
  for (let i = 0; i + DRAWN_SYMBOL_STRIDE <= snapshot.length; i += DRAWN_SYMBOL_STRIDE) {
    // Prefer text runs (`symbol_kind === 0`) over rank icon boxes.
    if (Math.round(snapshot[i + 11]!) !== 0) continue;
    const dLon = snapshot[i + 6]! - lon;
    const dLat = snapshot[i + 7]! - lat;
    const d2 = dLon * dLon + dLat * dLat;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      best = { left: snapshot[i]!, top: snapshot[i + 1]!, right: snapshot[i + 2]!, bottom: snapshot[i + 3]! };
    }
  }
  return best;
}
