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
  /** Invoked whenever in-flight frame or RTT tile pending count changes. */
  onPendingTilesChange?: (pendingCount: number) => void;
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
  private readonly onPendingTilesChange: ((pendingCount: number) => void) | null;
  private visibleSymbols: Float32Array = new Float32Array(0);
  private pendingRenderRaf = 0;
  private lastSentW = 0;
  private lastSentH = 0;
  private lastSentDpr = 0;
  private lastFrameKey = '';
  private nextFrameSeq = 1;
  private latestSentSeq = 0;
  private latestAckedSeq = 0;
  private lastCameraFrameSeq = 0;
  private visibleSymbolsSeq = 0;
  private visibleSymbolsCameraKey = '';
  private lastPendingRttTiles = 0;
  private sceneDirty = true;
  private disposed = false;

  constructor(opts: StudioRendererClientOptions) {
    this.style = cloneStyle(opts.initialStyle);
    this.transport = opts.transport;
    this.onPendingTilesChange = opts.onPendingTilesChange ?? null;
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
    const frameSeq = this.allocateFrameSeq();
    this.transport.post({
      type: 'setStyle',
      frameSeq,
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
    const frameSeq = this.allocateFrameSeq();
    if (!ringLonLat || ringLonLat.length < 6) {
      this.transport.post({ type: 'setHighlightRing', frameSeq, coords: null });
    } else {
      const coords = new Float64Array(ringLonLat);
      this.transport.post({ type: 'setHighlightRing', frameSeq, coords }, [coords.buffer]);
    }
    this.scheduleWorkerFrame();
  }

  setLayerVisibility(layerId: string, visible: boolean): void {
    const layer = this.style.layers.find((l) => l.id === layerId);
    if (layer) layer.visible = visible;
    this.sceneDirty = true;
    const frameSeq = this.allocateFrameSeq();
    this.transport.post({ type: 'setLayerVisibility', frameSeq, layerId, visible });
    this.scheduleWorkerFrame();
  }

  /** Applies all layer visibility flags in a single `setVisibilityMask` worker message. */
  syncLayerVisibilities(resolveVisible: (layerId: string, baseVisible: boolean) => boolean): void {
    for (const layer of this.style.layers) {
      layer.visible = resolveVisible(layer.id, layer.visible !== false);
    }
    this.sceneDirty = true;
    const mask = encodeStyleVisibilityMask(this.style);
    const frameSeq = this.allocateFrameSeq();
    this.transport.post({ type: 'setVisibilityMask', frameSeq, lo: mask.lo, hi: mask.hi });
    this.scheduleWorkerFrame();
  }

  setLayerOpacity(layerId: string, opacity: number): void {
    const clamped = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1;
    const layer = this.style.layers.find((l) => l.id === layerId);
    if (layer) layer.opacity = clamped;
    this.sceneDirty = true;
    const frameSeq = this.allocateFrameSeq();
    this.transport.post({ type: 'setLayerOpacity', frameSeq, layerId, opacity: clamped });
    this.scheduleWorkerFrame();
  }

  /** Marks the map scene dirty (e.g. after world replacement or geometry invalidation). */
  markDirty(): void {
    this.sceneDirty = true;
  }

  /** Current effective pending work count (`> 0` while any sent frame is unacknowledged or RTT tiles remain). */
  pendingCount(): number {
    const inFlight = this.latestSentSeq > this.latestAckedSeq ? 1 : 0;
    return Math.max(inFlight, this.lastPendingRttTiles);
  }

  /** Records a worker `frameRendered` acknowledgement and returns the updated effective pending count. */
  acknowledgeFrame(frameSeq: number, pendingRttTiles: number): number {
    if (frameSeq > this.latestAckedSeq) {
      this.latestAckedSeq = frameSeq;
    }
    this.lastPendingRttTiles = Math.max(0, pendingRttTiles);
    return this.pendingCount();
  }

  /** Clears in-flight frame tracking after a worker error or crash. */
  resetPendingFrames(): void {
    this.latestAckedSeq = this.latestSentSeq;
    this.lastPendingRttTiles = 0;
  }

  /** Highest monotonic `frameSeq` dispatched to the worker so far. */
  getLatestSentSeq(): number {
    return this.latestSentSeq;
  }

  /** Highest monotonic `frameSeq` acknowledged by the worker so far. */
  getLatestAckedSeq(): number {
    return this.latestAckedSeq;
  }

  /** Receives the latest culled visible-symbol snapshot posted by `world.worker.ts`. */
  updateVisibleSymbols(snapshot: Float32Array, symbolsFrameSeq?: number): void {
    this.visibleSymbols = snapshot;
    const seq = symbolsFrameSeq ?? this.lastCameraFrameSeq;
    if (seq >= this.visibleSymbolsSeq) {
      this.visibleSymbolsSeq = seq;
      if (seq >= this.lastCameraFrameSeq) this.visibleSymbolsCameraKey = this.currentCameraKey();
    }
  }

  /** True when `visibleSymbols` reflects the current main-thread camera (no in-flight camera jump). */
  hasFreshVisibleSymbols(): boolean {
    if (this.lastCameraFrameSeq === 0) return true;
    return (
      this.visibleSymbolsSeq >= this.lastCameraFrameSeq &&
      this.visibleSymbolsCameraKey === this.currentCameraKey()
    );
  }

  syncHtmlFocusOverlay(element: HTMLElement): boolean {
    return this.htmlOverlay?.syncElement(element) ?? false;
  }

  setHtmlFocusOverlay(placement: HtmlOverlayPlacement | null): void {
    this.htmlOverlay?.setPlacement(placement);
  }

  queryVisibleSymbolAt(sx: number, sy: number, extraPadPx = 0): VisibleSymbolHit | null {
    if (!this.hasFreshVisibleSymbols()) return null;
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
      const frameSeq = this.allocateFrameSeq();
      this.transport.post({ type: 'resize', frameSeq, widthCssPx: cssW, heightCssPx: cssH, dpr });
    }
  }

  /** Renders the optional HTML focus overlay synchronously and dispatches a worker map frame. */
  renderFrame(_nowMs?: number): void {
    if (this.disposed) return;
    this.htmlOverlay?.render();
    this.dispatchRenderFrame();
  }

  /**
   * Dispatches the frame that shows a world just given to the page, at the camera now set for it.
   * The worker paints it at once and whole, ahead of anything else asked of it.
   * Returns the monotonic `frameSeq` assigned to this frame (or `0` if disposed).
   */
  renderFirstFrameOfWorld(): number {
    if (this.disposed) return 0;
    this.htmlOverlay?.render();
    this.sceneDirty = true;
    return this.dispatchRenderFrame(true);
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

  private allocateFrameSeq(): number {
    const seq = this.nextFrameSeq++;
    this.latestSentSeq = seq;
    this.onPendingTilesChange?.(this.pendingCount());
    return seq;
  }

  private currentCameraKey(): string {
    const cssW = Math.max(1, this.camera.widthPx);
    const cssH = Math.max(1, this.camera.heightPx);
    return `${this.camera.centerLon}|${this.camera.centerLat}|${this.camera.zoom}|${cssW}|${cssH}`;
  }

  private dispatchRenderFrame(firstOfWorld = false): number {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const cssW = Math.max(1, this.camera.widthPx);
    const cssH = Math.max(1, this.camera.heightPx);
    const frameKey = `${this.currentCameraKey()}|${dpr}`;
    if (!this.sceneDirty && frameKey === this.lastFrameKey) return this.latestSentSeq;
    this.sceneDirty = false;
    this.lastFrameKey = frameKey;
    if (cssW !== this.lastSentW || cssH !== this.lastSentH || dpr !== this.lastSentDpr) {
      this.lastSentW = cssW;
      this.lastSentH = cssH;
      this.lastSentDpr = dpr;
    }
    const frameSeq = this.allocateFrameSeq();
    this.lastCameraFrameSeq = frameSeq;
    this.transport.post({
      type: 'renderFrame',
      frameSeq,
      centerLon: this.camera.centerLon,
      centerLat: this.camera.centerLat,
      zoom: this.camera.zoom,
      widthCssPx: cssW,
      heightCssPx: cssH,
      dpr,
      ...(firstOfWorld ? { firstOfWorld: true as const } : {}),
    });
    return frameSeq;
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
