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

function classifySymbolKind(layerId: number, category: number): VisibleSymbolHit['kind'] | null {
  const source = STUDIO_LAYER_IDS[layerId];
  if (!source) return null;
  if (source === 'country-labels' || source === 'province-labels' || source === 'municipality-labels') {
    return 'realm';
  }
  if (source === 'city-labels') return 'city';
  if (source === 'city-micro-labels') return category === 20 ? 'ward' : 'landmark';
  if (source === 'volcanoes') return 'volcano';
  if (source === 'natural-landmarks' || source === 'waterfall-labels') return 'natural-landmark';
  if (source === 'rural-sites' || source === 'mines-quarries') return 'rural-site';
  return null;
}

/** Queries the latest Rust-culled visible drawn symbols synchronously on the main thread. */
export function queryVisibleSymbolFromSnapshot(
  snapshot: Float32Array,
  sx: number,
  sy: number,
  extraPadPx = 0,
): VisibleSymbolHit | null {
  let best: VisibleSymbolHit | null = null;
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
    const kind = classifySymbolKind(layerId, category);
    if (!kind) continue;
    const cx = (left + right) * 0.5;
    const cy = (top + bottom) * 0.5;
    const d2 = (sx - cx) ** 2 + (sy - cy) ** 2;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      best = {
        lon: snapshot[i + 6]!,
        lat: snapshot[i + 7]!,
        anchorScreenX: snapshot[i + 4]!,
        anchorScreenY: snapshot[i + 5]!,
        category,
        kind,
        source: STUDIO_LAYER_IDS[layerId]!,
      };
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
      best = {
        left: snapshot[i]!,
        top: snapshot[i + 1]!,
        right: snapshot[i + 2]!,
        bottom: snapshot[i + 3]!,
      };
    }
  }
  return best;
}
