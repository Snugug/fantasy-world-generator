// `MonotonicPointSourceInput`, `applyMonotonicIconZooms`.
import { lonLatToMercatorNormalized } from '@fantasy-maps/core';
import { settlementZoomScale } from './point-label-placement.js';
import type { BBoxItem } from './symbol-gpu-buffers.js';
import { BoxCollisionIndex } from '../spatial-index/bbox-index.js';

export interface MonotonicPointSourceInput {
  name: string;
  collection: GeoJSON.FeatureCollection;
}

interface CandidatePoint {
  sourceIndex: number;
  featureIndex: number;
  nx: number;
  ny: number;
  baseMinZoom: number;
  layerRank: number;
  priority: number;
  baseRadPx: number;
  appearZoom: number;
}

const TILE_CSS_PX = 512;
const MAX_SOLVE_ZOOM = 14;

function resolvePointIconMetrics(
  props: Record<string, unknown> | null | undefined,
): { baseMinZoom: number; halfIcon: number; priority: number } | null {
  const name = typeof props?.name === 'string' ? props.name : '';
  if (!name) return null;

  const category = Number(props?.category ?? 1);
  if ((category >= 4.5 && category < 7.5) || (category >= 19.5 && category < 29.5)) {
    return null;
  }

  const isVolcano = category >= 29.5 && category < 34.5;
  const isRuralSite = category >= 39.5 && category < 45.5;
  const isNaturalFeature = category >= 59.5 && category < 63.5;

  const baseMinZoom =
    props?.minZoom !== undefined
      ? Math.max(0, Math.floor(Number(props.minZoom)))
      : isRuralSite
        ? 4
        : isNaturalFeature
          ? 3
          : isVolcano || category >= 4
            ? 0
            : 4;

  const iconSize = isVolcano
    ? 12.8
    : isNaturalFeature
      ? 12.8
      : isRuralSite
        ? 13.0
        : category >= 4
          ? 14.0
          : category === 3
            ? 13.2
            : category === 2
              ? 12.5
              : 12.0;

  return {
    baseMinZoom,
    halfIcon: iconSize * 0.5,
    priority: Number(props?.priority ?? category),
  };
}

function collectMonotonicCandidates(
  sources: ReadonlyArray<MonotonicPointSourceInput>,
): CandidatePoint[] {
  const candidates: CandidatePoint[] = [];
  for (let si = 0; si < sources.length; si++) {
    const features = sources[si]!.collection.features;
    for (let fi = 0; fi < features.length; fi++) {
      const f = features[fi]!;
      if (f.geometry?.type !== 'Point') continue;
      const coords = f.geometry.coordinates;
      const lon = coords[0];
      const lat = coords[1];
      if (lon === undefined || lat === undefined || !Number.isFinite(lon) || !Number.isFinite(lat)) {
        continue;
      }
      const metrics = resolvePointIconMetrics(f.properties);
      if (!metrics) continue;
      const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
      candidates.push({
        sourceIndex: si,
        featureIndex: fi,
        nx,
        ny,
        baseMinZoom: metrics.baseMinZoom,
        layerRank: si,
        priority: metrics.priority,
        baseRadPx: metrics.halfIcon * 0.88 + 0.5,
        appearZoom: MAX_SOLVE_ZOOM + 1,
      });
    }
  }
  // Tie-break order among candidates eligible at the same zoom `z`:
  // 1. Earlier baseMinZoom first (features waiting from an earlier zoom enter as soon as room opens)
  // 2. Declared layer order (`city-labels` -> `volcanoes` -> `natural-landmarks` -> `mines-quarries` -> `rural-sites`)
  // 3. Feature priority descending
  // 4. Deterministic index tie-break
  candidates.sort((a, b) => {
    if (a.baseMinZoom !== b.baseMinZoom) return a.baseMinZoom - b.baseMinZoom;
    if (a.layerRank !== b.layerRank) return a.layerRank - b.layerRank;
    if (a.priority !== b.priority) return b.priority - a.priority;
    return a.featureIndex - b.featureIndex;
  });
  return candidates;
}

function solveMonotonicAppearZooms(candidates: CandidatePoint[]): void {
  const placed: CandidatePoint[] = [];
  let unplaced: CandidatePoint[] = candidates;

  for (let z = 0; z <= MAX_SOLVE_ZOOM && unplaced.length > 0; z++) {
    const worldPx = TILE_CSS_PX * 2 ** z;
    const scale = settlementZoomScale(z);
    const tree = new BoxCollisionIndex();
    if (placed.length > 0) {
      const existingBoxes: BBoxItem[] = new Array(placed.length);
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]!;
        const x = p.nx * worldPx;
        const y = p.ny * worldPx;
        const r = p.baseRadPx * scale;
        existingBoxes[i] = { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r };
      }
      tree.load(existingBoxes);
    }

    const stillUnplaced: CandidatePoint[] = [];
    for (let i = 0; i < unplaced.length; i++) {
      const c = unplaced[i]!;
      if (c.baseMinZoom > z) {
        stillUnplaced.push(c);
        continue;
      }
      const x = c.nx * worldPx;
      const y = c.ny * worldPx;
      const r = c.baseRadPx * scale;
      const box: BBoxItem = { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r };
      if (tree.collides(box)) {
        stillUnplaced.push(c);
      } else {
        c.appearZoom = z;
        tree.insert(box);
        placed.push(c);
      }
    }
    unplaced = stillUnplaced;
  }
}

/**
 * Computes a globally consistent, strictly zoom-monotonic `appearZoom` (`minZoom`) for every
 * point icon across all point symbol sources (`city-labels`, `volcanoes`, `natural-landmarks`,
 * `mines-quarries`, `rural-sites`).
 *
 * Invariant:
 * - Once an icon becomes visible at zoom `z = appearZoom`, it is NEVER culled at any zoom `z' > z`
 *   (no higher-priority neighbor popping in later, no text label erasing an icon, and no
 *   cross-tile buffer asymmetry).
 * - Because screen distance doubles (`2x`) each zoom while `settlementZoomScale(z)` grows by
 *   at most `1.08x`, any two icons accepted at `<= z` remain strictly collision-free at all `z' >= z`.
 */
export function applyMonotonicIconZooms(
  sources: ReadonlyArray<MonotonicPointSourceInput>,
): Map<string, GeoJSON.FeatureCollection> {
  const candidates = collectMonotonicCandidates(sources);
  solveMonotonicAppearZooms(candidates);

  // Clone each source collection with stamped `minZoom` = monotonic `appearZoom` + `iconMonotonic: 1`
  const appearBySource: Array<Map<number, number>> = sources.map(() => new Map<number, number>());
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    appearBySource[c.sourceIndex]!.set(c.featureIndex, c.appearZoom);
  }

  const out = new Map<string, GeoJSON.FeatureCollection>();
  for (let si = 0; si < sources.length; si++) {
    const src = sources[si]!;
    const appearMap = appearBySource[si]!;
    const clonedFeatures: GeoJSON.Feature[] = src.collection.features.map((f, fi) => {
      const appearZoom = appearMap.get(fi);
      if (appearZoom === undefined) return f;
      return {
        ...f,
        properties: {
          ...(f.properties ?? {}),
          minZoom: appearZoom,
          iconMonotonic: 1,
        },
      };
    });
    out.set(src.name, { type: 'FeatureCollection', features: clonedFeatures });
  }
  return out;
}
