// `DrawnNameBox`, `mapRendererDrawnNameBoxAt`.
import { smoothstep01 } from './extract-symbol-boxes.js';
import type { MapRenderer } from './map-renderer.js';

/** A drawn label's box on screen, CSS px. */
export interface DrawnNameBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** How near (CSS px) a drawn label's anchor must project to the place for the label to be its own. */
const ANCHOR_MATCH_PX = 1.5;

/**
 * The screen box of the settlement name (city text, categories 1..4) drawn for the place at
 * `(lon, lat)` in the tiles on screen, wherever the label placement put it; null when no name is
 * drawn there (culled, hidden layer or tile not loaded).
 */
export function mapRendererDrawnNameBoxAt(self: MapRenderer, lon: number, lat: number): DrawnNameBox | null {
  const cam = self.camera;
  const [px, py] = cam.lonLatToScreen(lon, lat);
  if (cam.zoom >= 14.5 || !Number.isFinite(px) || !Number.isFinite(py)) return null;
  const sources = new Set(
    self.style.layers
      .filter((l) => l.primitive === 'symbol' && l.visible !== false && (l.opacity ?? 1) > 0.01)
      .map((l) => l.source),
  );
  // Matches SYMBOL_VERTEX_GLSL's settlement scale and the hit test's trimmed SDF pad.
  const scale = 1.0 + 0.48 * smoothstep01(4.0, 12.0, cam.zoom);
  const pad = -2.0;
  for (const coord of cam.visibleTiles(20)) {
    for (const slot of self.tileCache.resolveCoverage(coord, 3)) {
      const m = cam.computeTileMatrix(slot.dataCoord, 4096);
      for (const [source, mesh] of slot.entry.symbols) {
        if (!sources.has(source)) continue;
        for (const b of mesh.symbolBoxes ?? []) {
          if (b.category < 0.5 || b.category >= 4.5) continue;
          const w = m[3]! * b.anchorX + m[7]! * b.anchorY + m[15]!;
          const ax = (((m[0]! * b.anchorX + m[4]! * b.anchorY + m[12]!) / w) * 0.5 + 0.5) * cam.widthPx;
          const ay = (0.5 - ((m[1]! * b.anchorX + m[5]! * b.anchorY + m[13]!) / w) * 0.5) * cam.heightPx;
          if (Math.hypot(ax - px, ay - py) > ANCHOR_MATCH_PX) continue;
          return {
            left: ax + b.minOffX * scale - pad,
            top: ay + b.minOffY * scale - pad,
            right: ax + b.maxOffX * scale + pad,
            bottom: ay + b.maxOffY * scale + pad,
          };
        }
      }
    }
  }
  return null;
}
