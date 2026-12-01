// `mapRendererQueryVisibleSymbolAt`, `mapRendererEnsureMrtFramebuffer`.
import { tileKey } from '../tile-cache.js';
import { type GpuTileEntry, smoothstep01, type VisibleSymbolHit } from './extract-symbol-boxes.js';
import type { MapRenderer } from './map-renderer.js';
import type { TileCoord } from '@fantasy-maps/core';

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
  const zoom = self.camera.zoom;
  const widthPx = self.camera.widthPx;
  const heightPx = self.camera.heightPx;
  if (widthPx <= 0 || heightPx <= 0) return null;

  const visibleSymbolLayers = self.style.layers.filter(
    (layer) =>
      layer.primitive === 'symbol' &&
      layer.visible !== false &&
      (layer.opacity ?? 1.0) > 0.01 &&
      (layer.minZoom === undefined || zoom >= layer.minZoom) &&
      (layer.maxZoom === undefined || zoom <= layer.maxZoom),
  );
  if (visibleSymbolLayers.length === 0) return null;

  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const fbWidth = self.canvas.width || Math.max(1, Math.round(widthPx * dpr));
  const fbHeight = self.canvas.height || Math.max(1, Math.round(heightPx * dpr));
  const visibleCoords = self.camera.visibleTiles(20);

  const matrixByDataKey = new Map<string, Float32Array>();
  const getTileMat = (c: TileCoord): Float32Array => {
    const k = tileKey(c);
    let m = matrixByDataKey.get(k);
    if (!m) {
      m = self.camera.computeTileMatrix(c, 4096);
      matrixByDataKey.set(k, m);
    }
    return m;
  };

  interface QuerySlot {
    gpu: GpuTileEntry;
    mat: Float32Array;
    clipMinX: number;
    clipMinY: number;
    clipMaxX: number;
    clipMaxY: number;
    clipped: boolean;
  }
  const slots: QuerySlot[] = [];
  const seenExact = new Set<string>();
  for (const coord of visibleCoords) {
    const coverage = self.tileCache.resolveCoverage(coord, 3);
    for (let ci = 0; ci < coverage.length; ci++) {
      const slot = coverage[ci]!;
      const mat = getTileMat(slot.dataCoord);
      if (slot.isExact) {
        const rk = tileKey(slot.dataCoord);
        if (!seenExact.has(rk)) {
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
        }
      } else {
        const [scX, scY, scW, scH] = self.camera.computeTileScissorRect(slot.slotCoord, fbWidth, fbHeight);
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
  if (slots.length === 0) return null;

  // Exact zoom scales from SYMBOL_VERTEX_GLSL
  const settlementScale = 1.0 + (1.48 - 1.0) * smoothstep01(4.0, 12.0, zoom);
  const realmScale = 1.0 + (1.38 - 1.0) * smoothstep01(3.5, 8.0, zoom);
  const microScale = 1.0 + (1.38 - 1.0) * smoothstep01(13.5, 18.0, zoom);
  const featureScale = settlementScale;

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
      const mesh = slot.gpu.symbols.get(layer.source);
      const boxes = mesh?.symbolBoxes;
      if (!boxes || boxes.length === 0) continue;
      const m = slot.mat;

      for (let bi = 0; bi < boxes.length; bi++) {
        const b = boxes[bi]!;
        const cat = b.category;
        let kind: VisibleSymbolHit['kind'] | null = null;
        let priority = 0;
        let scale = 1.0;
        let padPx = -2.0; // trim outer transparent SDF atlas pad so hit box hugs visible letters + halo

        if (cat >= 4.5 && cat < 5.5) {
          kind = 'realm';
          priority = 2;
          scale = realmScale;
        } else if (cat >= 0.5 && cat < 4.5) {
          if (zoom >= 14.5) continue; // macroShown = 1 - step(14.5, u_zoom)
          kind = 'city';
          priority = 3;
          scale = settlementScale;
        } else if (cat >= 10.5 && cat < 14.5) {
          if (zoom >= 11.0) continue; // iconShown = 1 - step(11.0, u_zoom)
          kind = 'city';
          // Capital star beats realm text; tiny non-capital dots yield to overlapping realm text
          priority = cat >= 13.5 ? 3 : 1;
          scale = settlementScale;
          padPx = 3.0; // analytical marker icon has no SDF text atlas pad
        } else if (cat >= 19.5 && cat < 20.5) {
          if (zoom < 14.0) continue; // wardShown = step(14.0, u_zoom)
          kind = 'ward';
          priority = 4;
          scale = microScale;
        } else if (cat >= 20.5 && cat < 29.5) {
          if (zoom < 15.0) continue; // landmarkShown = step(15.0, u_zoom)
          kind = 'landmark';
          priority = 5;
          scale = microScale;
        } else if (cat >= 29.5 && cat < 31.5) {
          kind = 'volcano';
          priority = 3;
          scale = featureScale;
        } else if (cat >= 31.5 && cat < 39.5) {
          kind = 'volcano';
          priority = 3;
          scale = featureScale;
          padPx = 3.0; // analytical volcano marker icon has no SDF text pad
        } else if (cat >= 39.5 && cat < 45.5) {
          if (zoom < 6.5 || zoom >= 14.0) continue; // ruralTextShown = step(6.5, u_zoom) * (1 - step(14.0, u_zoom))
          kind = 'rural-site';
          priority = 3;
          scale = featureScale;
        } else if (cat >= 49.5 && cat < 55.5) {
          if (zoom >= 14.0) continue; // ruralIconShown = 1 - step(14.0, u_zoom)
          kind = 'rural-site';
          priority = 3;
          scale = featureScale;
          padPx = 3.0; // analytical rural/mine marker icon has no SDF text pad
        } else if (cat >= 59.5 && cat < 63.5) {
          if (zoom < 4.0) continue; // matches naturalTextShown
          kind = 'natural-landmark';
          priority = 2;
          scale = featureScale;
        } else if (cat >= 69.5 && cat < 73.5) {
          kind = 'natural-landmark';
          priority = 2;
          scale = featureScale;
          padPx = 3.0; // analytical natural landmark marker icon has no SDF text pad
        } else {
          continue;
        }

        if (priority < bestPriority) continue;

        const clipX = m[0]! * b.anchorX + m[4]! * b.anchorY + m[12]!;
        const clipY = m[1]! * b.anchorX + m[5]! * b.anchorY + m[13]!;
        const clipW = m[3]! * b.anchorX + m[7]! * b.anchorY + m[15]!;
        if (Math.abs(clipW) < 1e-6) continue;
        const anchorScreenX = ((clipX / clipW) * 0.5 + 0.5) * widthPx;
        const anchorScreenY = (0.5 - (clipY / clipW) * 0.5) * heightPx;

        const effectivePadPx = padPx + extraPadPx;
        const left = anchorScreenX + b.minOffX * scale - effectivePadPx;
        const right = anchorScreenX + b.maxOffX * scale + effectivePadPx;
        const top = anchorScreenY + b.minOffY * scale - effectivePadPx;
        const bottom = anchorScreenY + b.maxOffY * scale + effectivePadPx;
        if (sx < left || sx > right || sy < top || sy > bottom) continue;

        const centerX = (left + right) * 0.5;
        const centerY = (top + bottom) * 0.5;
        const dist = Math.hypot(sx - centerX, sy - centerY);
        if (priority > bestPriority || dist < bestDist) {
          const [lon, lat] = self.camera.screenToLonLat(anchorScreenX, anchorScreenY);
          bestPriority = priority;
          bestDist = dist;
          best = {
            lon,
            lat,
            anchorScreenX,
            anchorScreenY,
            category: cat,
            kind,
            source: layer.source,
          };
        }
      }
    }
  }

  return best;
}

/** `MapRenderer.ensureMrtFramebuffer`. */
export function mapRendererEnsureMrtFramebuffer(self: MapRenderer, width: number, height: number): void {
  if (self.mrtFbo && self.mrtWidth === width && self.mrtHeight === height) return;
  const { gl } = self;
  if (self.mrtFbo) gl.deleteFramebuffer(self.mrtFbo);
  if (self.mrtColorTex) gl.deleteTexture(self.mrtColorTex);
  if (self.mrtAuxTex) gl.deleteTexture(self.mrtAuxTex);
  if (self.mrtDepthStencilRb) gl.deleteRenderbuffer?.(self.mrtDepthStencilRb);
  if (self.pingPongFbo) gl.deleteFramebuffer(self.pingPongFbo);
  if (self.pingPongColorTex) gl.deleteTexture(self.pingPongColorTex);

  const makeTex = () => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };

  self.mrtColorTex = makeTex();
  self.mrtAuxTex = makeTex();
  self.mrtFbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, self.mrtFbo);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    self.mrtColorTex,
    0,
  );
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT1,
    gl.TEXTURE_2D,
    self.mrtAuxTex,
    0,
  );

  const rb = gl.createRenderbuffer?.() ?? null;
  if (rb) {
    const renderbufferTarget = gl.RENDERBUFFER ?? 0x8d41;
    const depth24Stencil8 = gl.DEPTH24_STENCIL8 ?? 0x88f0;
    const depthStencilAttach = gl.DEPTH_STENCIL_ATTACHMENT ?? 0x821a;
    gl.bindRenderbuffer?.(renderbufferTarget, rb);
    gl.renderbufferStorage?.(renderbufferTarget, depth24Stencil8, width, height);
    gl.framebufferRenderbuffer?.(gl.FRAMEBUFFER, depthStencilAttach, renderbufferTarget, rb);
    gl.bindRenderbuffer?.(renderbufferTarget, null);
    self.mrtDepthStencilRb = rb;
  }

  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

  self.pingPongColorTex = makeTex();
  self.pingPongFbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, self.pingPongFbo);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    self.pingPongColorTex,
    0,
  );
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  self.mrtWidth = width;
  self.mrtHeight = height;
}
