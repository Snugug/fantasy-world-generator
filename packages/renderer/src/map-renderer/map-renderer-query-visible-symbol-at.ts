// `mapRendererQueryVisibleSymbolAt`.
import type { TileCoord } from '@fantasy-maps/core';
import { tileKey } from '../tile-cache.js';
import {
  type DrawnSymbolBox,
  type GpuTileEntry,
  smoothstep01,
  type VisibleSymbolHit,
} from './extract-symbol-boxes.js';
import type { MapRenderer } from './map-renderer.js';

interface QuerySlot {
  gpu: GpuTileEntry;
  mat: Float32Array;
  clipMinX: number;
  clipMinY: number;
  clipMaxX: number;
  clipMaxY: number;
  clipped: boolean;
}

interface SymbolZoomScales {
  settlement: number;
  realm: number;
  micro: number;
  feature: number;
}

interface SymbolClassification {
  kind: VisibleSymbolHit['kind'];
  priority: number;
  scale: number;
  padPx: number;
}

function getOrComputeMatrix(
  self: MapRenderer,
  cache: Map<string, Float32Array>,
  coord: TileCoord,
): Float32Array {
  const key = tileKey(coord);
  let mat = cache.get(key);
  if (!mat) {
    mat = self.camera.computeTileMatrix(coord, 4096);
    cache.set(key, mat);
  }
  return mat;
}

function collectQuerySlots(
  self: MapRenderer,
  fbWidth: number,
  fbHeight: number,
  dpr: number,
): QuerySlot[] {
  const slots: QuerySlot[] = [];
  const seenExact = new Set<string>();
  const matrixByDataKey = new Map<string, Float32Array>();

  for (const coord of self.camera.visibleTiles(20)) {
    const coverage = self.tileCache.resolveCoverage(coord, 3);
    for (let ci = 0; ci < coverage.length; ci++) {
      const slot = coverage[ci]!;
      const mat = getOrComputeMatrix(self, matrixByDataKey, slot.dataCoord);
      if (slot.isExact) {
        const rk = tileKey(slot.dataCoord);
        if (seenExact.has(rk)) continue;
        seenExact.add(rk);
        slots.push({
          gpu: slot.entry,
          mat,
          clipMinX: -Infinity,
          clipMinY: -Infinity,
          clipMaxX: Infinity,
          clipMaxY: Infinity,
          clipped: false,
        });
      } else {
        const [scX, scY, scW, scH] = self.camera.computeTileScissorRect(
          slot.slotCoord,
          fbWidth,
          fbHeight,
        );
        if (scW <= 0 || scH <= 0) continue;
        slots.push({
          gpu: slot.entry,
          mat,
          clipMinX: scX / dpr,
          clipMaxX: (scX + scW) / dpr,
          clipMinY: (fbHeight - (scY + scH)) / dpr,
          clipMaxY: (fbHeight - scY) / dpr,
          clipped: true,
        });
      }
    }
  }
  return slots;
}

/** Matches SYMBOL_VERTEX_GLSL zoom visibility cutoffs, scales, and SDF/icon hit padding. */
function classifySymbolCategory(
  cat: number,
  zoom: number,
  scales: SymbolZoomScales,
): SymbolClassification | null {
  // Trim outer transparent SDF atlas pad so text hit boxes hug visible letters + halo;
  // analytical marker icons have no SDF text pad and get +3px comfort margin.
  const textPad = -2.0;
  const iconPad = 3.0;

  if (cat >= 4.5 && cat < 5.5) return { kind: 'realm', priority: 2, scale: scales.realm, padPx: textPad };
  if (cat >= 0.5 && cat < 4.5) {
    return zoom >= 14.5 ? null : { kind: 'city', priority: 3, scale: scales.settlement, padPx: textPad };
  }
  if (cat >= 10.5 && cat < 14.5) {
    if (zoom >= 11.0) return null;
    // Capital star beats realm text; tiny non-capital dots yield to overlapping realm text
    return { kind: 'city', priority: cat >= 13.5 ? 3 : 1, scale: scales.settlement, padPx: iconPad };
  }
  if (cat >= 19.5 && cat < 20.5) {
    return zoom < 14.0 ? null : { kind: 'ward', priority: 4, scale: scales.micro, padPx: textPad };
  }
  if (cat >= 20.5 && cat < 29.5) {
    return zoom < 15.0 ? null : { kind: 'landmark', priority: 5, scale: scales.micro, padPx: textPad };
  }
  if (cat >= 29.5 && cat < 31.5) return { kind: 'volcano', priority: 3, scale: scales.feature, padPx: textPad };
  if (cat >= 31.5 && cat < 39.5) return { kind: 'volcano', priority: 3, scale: scales.feature, padPx: iconPad };
  if (cat >= 39.5 && cat < 45.5) {
    return zoom < 6.5 || zoom >= 14.0 ? null : { kind: 'rural-site', priority: 3, scale: scales.feature, padPx: textPad };
  }
  if (cat >= 49.5 && cat < 55.5) {
    return zoom >= 14.0 ? null : { kind: 'rural-site', priority: 3, scale: scales.feature, padPx: iconPad };
  }
  if (cat >= 59.5 && cat < 63.5) {
    return zoom < 4.0 ? null : { kind: 'natural-landmark', priority: 2, scale: scales.feature, padPx: textPad };
  }
  if (cat >= 69.5 && cat < 73.5) return { kind: 'natural-landmark', priority: 2, scale: scales.feature, padPx: iconPad };
  return null;
}

function hitTestSymbolBox(
  box: DrawnSymbolBox,
  m: Float32Array,
  widthPx: number,
  heightPx: number,
  sx: number,
  sy: number,
  extraPadPx: number,
  cls: SymbolClassification,
): { anchorScreenX: number; anchorScreenY: number; dist: number } | null {
  const clipX = m[0]! * box.anchorX + m[4]! * box.anchorY + m[12]!;
  const clipY = m[1]! * box.anchorX + m[5]! * box.anchorY + m[13]!;
  const clipW = m[3]! * box.anchorX + m[7]! * box.anchorY + m[15]!;
  if (Math.abs(clipW) < 1e-6) return null;

  const anchorScreenX = ((clipX / clipW) * 0.5 + 0.5) * widthPx;
  const anchorScreenY = (0.5 - (clipY / clipW) * 0.5) * heightPx;
  const effectivePadPx = cls.padPx + extraPadPx;
  const left = anchorScreenX + box.minOffX * cls.scale - effectivePadPx;
  const right = anchorScreenX + box.maxOffX * cls.scale + effectivePadPx;
  const top = anchorScreenY + box.minOffY * cls.scale - effectivePadPx;
  const bottom = anchorScreenY + box.maxOffY * cls.scale + effectivePadPx;
  if (sx < left || sx > right || sy < top || sy > bottom) return null;

  const dist = Math.hypot(sx - (left + right) * 0.5, sy - (top + bottom) * 0.5);
  return { anchorScreenX, anchorScreenY, dist };
}

function computeSymbolZoomScales(zoom: number): SymbolZoomScales {
  // Exact zoom scales from SYMBOL_VERTEX_GLSL
  const settlement = 1.0 + (1.48 - 1.0) * smoothstep01(4.0, 12.0, zoom);
  return {
    settlement,
    realm: 1.0 + (1.38 - 1.0) * smoothstep01(3.5, 8.0, zoom),
    micro: 1.0 + (1.38 - 1.0) * smoothstep01(13.5, 18.0, zoom),
    feature: settlement,
  };
}

function getVisibleSymbolLayers(self: MapRenderer, zoom: number) {
  return self.style.layers.filter(
    (layer) =>
      layer.primitive === 'symbol' &&
      layer.visible !== false &&
      (layer.opacity ?? 1.0) > 0.01 &&
      (layer.minZoom === undefined || zoom >= layer.minZoom) &&
      (layer.maxZoom === undefined || zoom <= layer.maxZoom),
  );
}

/**
 * Hit-tests only the symbols that are actually drawn on screen in the current viewport & style
 * (using the exact non-culled glyph/icon quads uploaded in each visible tile, shader zoom scales,
 * and zoom visibility cutoffs). Returns `null` if no visible clickable label is under `(sx, sy)`.
 */
export function mapRendererQueryVisibleSymbolAt(
  self: MapRenderer,
  sx: number,
  sy: number,
  extraPadPx: number = 0,
): VisibleSymbolHit | null {
  const { zoom, widthPx, heightPx } = self.camera;
  if (widthPx <= 0 || heightPx <= 0) return null;

  const visibleSymbolLayers = getVisibleSymbolLayers(self, zoom);
  if (visibleSymbolLayers.length === 0) return null;

  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const fbWidth = self.canvas.width || Math.max(1, Math.round(widthPx * dpr));
  const fbHeight = self.canvas.height || Math.max(1, Math.round(heightPx * dpr));
  const slots = collectQuerySlots(self, fbWidth, fbHeight, dpr);
  if (slots.length === 0) return null;

  const scales = computeSymbolZoomScales(zoom);
  let best: VisibleSymbolHit | null = null;
  let bestPriority = -1;
  let bestDist = Infinity;

  for (const layer of visibleSymbolLayers) {
    for (let si = 0; si < slots.length; si++) {
      const slot = slots[si]!;
      if (
        slot.clipped &&
        (sx < slot.clipMinX || sx > slot.clipMaxX || sy < slot.clipMinY || sy > slot.clipMaxY)
      ) {
        continue;
      }
      const boxes = slot.gpu.symbols.get(layer.source)?.symbolBoxes;
      if (!boxes || boxes.length === 0) continue;

      for (let bi = 0; bi < boxes.length; bi++) {
        const box = boxes[bi]!;
        const cls = classifySymbolCategory(box.category, zoom, scales);
        if (!cls || cls.priority < bestPriority) continue;

        const hit = hitTestSymbolBox(box, slot.mat, widthPx, heightPx, sx, sy, extraPadPx, cls);
        if (!hit) continue;
        if (cls.priority > bestPriority || hit.dist < bestDist) {
          const [lon, lat] = self.camera.screenToLonLat(hit.anchorScreenX, hit.anchorScreenY);
          bestPriority = cls.priority;
          bestDist = hit.dist;
          best = {
            lon,
            lat,
            anchorScreenX: hit.anchorScreenX,
            anchorScreenY: hit.anchorScreenY,
            category: box.category,
            kind: cls.kind,
            source: layer.source,
          };
        }
      }
    }
  }

  return best;
}
