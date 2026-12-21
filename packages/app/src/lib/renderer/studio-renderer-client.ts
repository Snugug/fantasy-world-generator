import type { MapStyleSpec } from '../map-style/types.js';
import { ViewportCamera } from './camera.js';
import type {
  DrawnNameBox,
  HighlightRingStyle,
  HtmlOverlayPlacement,
  MapRendererLike,
  VisibleSymbolHit,
} from './hit-types.js';
import { HtmlFocusOverlay } from './html-focus-overlay.js';
import {
  encodeStyleVisibilityMask,
  findDrawnNameBoxFromSnapshot,
  queryVisibleSymbolFromSnapshot,
} from './layer-mask.js';

export interface StudioRendererTransport {
  post(message: unknown, transfer?: Transferable[]): void;
  captureRgba(): Promise<{ width: number; height: number; rgba: Uint8Array }>;
}

export interface StudioRendererClientOptions {
  /** Canvas transferred to `world.worker.ts` as an `OffscreenCanvas` for pure-Rust WebGL2 rendering. */
  renderCanvas: HTMLCanvasElement;
  /** Optional transparent `<canvas content="drawable">` overlay for native Chrome 157+ HTML-in-Canvas. */
  htmlOverlayCanvas?: HTMLCanvasElement | null;
  initialStyle: MapStyleSpec;
  transport: StudioRendererTransport;
}

/**
 * Main-thread thin proxy for the pure-Rust/WASM GPU-First WebGL2 engine running inside
 * `world.worker.ts` on an `OffscreenCanvas`. Zero TypeScript in the render path:
 * - Owns pure-Mercator `ViewportCamera` for synchronous UI projection (`lonLatToScreen`, gestures)
 * - Streams coalesced 60 fps camera/style/visibility/highlight commands to `world.worker.ts`
 * - Answers `queryVisibleSymbolAt` & `drawnNameBoxAt` synchronously from Rust's culled snapshot
 * - Optionally drives the tiny transparent `HtmlFocusOverlay` when HTML-in-Canvas is active
 */
export class StudioRendererClient implements MapRendererLike {
  readonly camera: ViewportCamera;
  private style: MapStyleSpec;
  private readonly transport: StudioRendererTransport;
  private readonly htmlOverlay: HtmlFocusOverlay | null;
  private visibleSymbols: Float32Array = new Float32Array(0);
  private pendingRenderRaf = 0;
  private lastSentW = 0;
  private lastSentH = 0;
  private lastSentDpr = 0;
  private lastFrameKey = '';
  private sceneDirty = true;
  private disposed = false;

  constructor(opts: StudioRendererClientOptions) {
    this.style = cloneStyle(opts.initialStyle);
    this.transport = opts.transport;
    const cssW = Math.max(1, opts.renderCanvas.clientWidth || opts.renderCanvas.width || 800);
    const cssH = Math.max(1, opts.renderCanvas.clientHeight || opts.renderCanvas.height || 600);
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    this.camera = new ViewportCamera({
      centerLon: 0,
      centerLat: 0,
      zoom: 2,
      widthPx: cssW,
      heightPx: cssH,
    });
    this.lastSentW = cssW;
    this.lastSentH = cssH;
    this.lastSentDpr = dpr;

    this.htmlOverlay = opts.htmlOverlayCanvas ? new HtmlFocusOverlay(opts.htmlOverlayCanvas) : null;

    if (typeof opts.renderCanvas.transferControlToOffscreen === 'function') {
      const offscreen = opts.renderCanvas.transferControlToOffscreen();
      const mask = encodeStyleVisibilityMask(this.style);
      this.transport.post(
        {
          type: 'attachCanvas',
          canvas: offscreen,
          widthCssPx: cssW,
          heightCssPx: cssH,
          dpr,
          styleId: this.style.id,
          visibilityMaskLo: mask.lo,
          visibilityMaskHi: mask.hi,
        },
        [offscreen],
      );
    }
  }

  getStyle(): MapStyleSpec {
    return this.style;
  }

  setStyle(nextStyle: MapStyleSpec): void {
    this.style = cloneStyle(nextStyle);
    this.sceneDirty = true;
    const mask = encodeStyleVisibilityMask(this.style);
    this.transport.post({
      type: 'setStyle',
      styleId: this.style.id,
      visibilityMaskLo: mask.lo,
      visibilityMaskHi: mask.hi,
    });
    this.scheduleWorkerFrame();
  }

  setPlanetRadiusMeters(radiusMeters: number): void {
    this.sceneDirty = true;
    this.transport.post({ type: 'setPlanetRadiusMeters', radiusMeters });
  }

  setHighlightRing(ringLonLat: readonly number[] | null, _style?: HighlightRingStyle): void {
    this.sceneDirty = true;
    if (!ringLonLat || ringLonLat.length < 6) {
      this.transport.post({ type: 'setHighlightRing', coords: null });
    } else {
      const coords = new Float64Array(ringLonLat);
      this.transport.post({ type: 'setHighlightRing', coords }, [coords.buffer]);
    }
    this.scheduleWorkerFrame();
  }

  setLayerVisibility(layerId: string, visible: boolean): void {
    const layer = this.style.layers.find((l) => l.id === layerId);
    if (layer) layer.visible = visible;
    this.sceneDirty = true;
    this.transport.post({ type: 'setLayerVisibility', layerId, visible });
    this.scheduleWorkerFrame();
  }

  /** Applies all layer visibility flags in a single `setVisibilityMask` worker message. */
  syncLayerVisibilities(resolveVisible: (layerId: string, baseVisible: boolean) => boolean): void {
    for (const layer of this.style.layers) {
      layer.visible = resolveVisible(layer.id, layer.visible !== false);
    }
    this.sceneDirty = true;
    const mask = encodeStyleVisibilityMask(this.style);
    this.transport.post({ type: 'setVisibilityMask', lo: mask.lo, hi: mask.hi });
    this.scheduleWorkerFrame();
  }

  setLayerOpacity(layerId: string, opacity: number): void {
    const layer = this.style.layers.find((l) => l.id === layerId);
    if (layer) layer.opacity = opacity;
    this.sceneDirty = true;
    this.scheduleWorkerFrame();
  }

  /** Marks the map scene dirty (e.g. after world replacement or geometry invalidation). */
  markDirty(): void {
    this.sceneDirty = true;
  }

  /** Receives the latest culled visible-symbol snapshot posted by `world.worker.ts`. */
  updateVisibleSymbols(snapshot: Float32Array): void {
    this.visibleSymbols = snapshot;
  }

  syncHtmlFocusOverlay(element: HTMLElement): boolean {
    return this.htmlOverlay?.syncElement(element) ?? false;
  }

  setHtmlFocusOverlay(placement: HtmlOverlayPlacement | null): void {
    this.htmlOverlay?.setPlacement(placement);
  }

  queryVisibleSymbolAt(sx: number, sy: number, extraPadPx = 0): VisibleSymbolHit | null {
    return queryVisibleSymbolFromSnapshot(this.visibleSymbols, sx, sy, extraPadPx);
  }

  drawnNameBoxAt(lon: number, lat: number): DrawnNameBox | null {
    return findDrawnNameBoxFromSnapshot(this.visibleSymbols, lon, lat);
  }

  /** Updates viewport dimensions in worker + optional HTML focus overlay canvas. */
  resizeViewport(cssW: number, cssH: number, dpr: number): void {
    this.camera.resize(cssW, cssH);
    if (cssW !== this.lastSentW || cssH !== this.lastSentH || dpr !== this.lastSentDpr) {
      this.lastSentW = cssW;
      this.lastSentH = cssH;
      this.lastSentDpr = dpr;
      this.transport.post({ type: 'resize', widthCssPx: cssW, heightCssPx: cssH, dpr });
    }
  }

  /** Renders the optional HTML focus overlay synchronously and dispatches a worker map frame. */
  renderFrame(_nowMs?: number): void {
    if (this.disposed) return;
    this.htmlOverlay?.render();
    this.dispatchRenderFrame();
  }

  /** Requests an RGBA8 top-down framebuffer capture from the worker (for E2E verification). */
  captureRgba(): Promise<{ width: number; height: number; rgba: Uint8Array }> {
    return this.transport.captureRgba();
  }

  destroy(): void {
    this.disposed = true;
    if (this.pendingRenderRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.pendingRenderRaf);
      this.pendingRenderRaf = 0;
    }
    this.htmlOverlay?.destroy();
  }

  private scheduleWorkerFrame(): void {
    if (this.disposed) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.dispatchRenderFrame();
      return;
    }
    if (this.pendingRenderRaf) return;
    this.pendingRenderRaf = requestAnimationFrame(() => {
      this.pendingRenderRaf = 0;
      if (!this.disposed) this.dispatchRenderFrame();
    });
  }

  private dispatchRenderFrame(): void {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const cssW = Math.max(1, this.camera.widthPx);
    const cssH = Math.max(1, this.camera.heightPx);
    const frameKey = `${this.camera.centerLon}|${this.camera.centerLat}|${this.camera.zoom}|${cssW}|${cssH}|${dpr}`;
    if (!this.sceneDirty && frameKey === this.lastFrameKey) return;
    this.sceneDirty = false;
    this.lastFrameKey = frameKey;
    if (cssW !== this.lastSentW || cssH !== this.lastSentH || dpr !== this.lastSentDpr) {
      this.lastSentW = cssW;
      this.lastSentH = cssH;
      this.lastSentDpr = dpr;
    }
    this.transport.post({
      type: 'renderFrame',
      centerLon: this.camera.centerLon,
      centerLat: this.camera.centerLat,
      zoom: this.camera.zoom,
      widthCssPx: cssW,
      heightCssPx: cssH,
      dpr,
    });
  }
}

function cloneStyle(style: MapStyleSpec): MapStyleSpec {
  return {
    ...style,
    backgroundColor: [...style.backgroundColor] as [number, number, number, number],
    globals: style.globals ? { ...style.globals } : undefined,
    layers: style.layers.map((l) => ({ ...l, uniforms: l.uniforms ? { ...l.uniforms } : undefined })),
    postProcess: style.postProcess?.map((p) => ({ ...p, uniforms: p.uniforms ? { ...p.uniforms } : undefined })),
  };
}
