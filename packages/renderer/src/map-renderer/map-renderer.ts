// `MapRenderer`.
import { ViewportCamera } from '../camera.js';
import { HtmlOverlayPass, type HtmlOverlayPlacement } from '../html-overlay-pass.js';
import type { MapStyleSpec, ShaderDiagnostic, StencilMode } from '../style-spec.js';
import { TileGpuCache, tileKey } from '../tile-cache.js';
import type {
  GlyphAtlasUpload,
  GpuTileEntry,
  MapRendererOptions,
  RawIndexedBuffers,
  TileUploadData,
  VisibleSymbolHit,
} from './extract-symbol-boxes.js';
import {
  type HighlightRingStyle,
  mapRendererDrawHighlightRing,
  mapRendererSetHighlightRing,
} from './highlight-ring.js';
import { mapRendererApplyProgramUniforms, mapRendererApplyStencilMode } from './map-renderer-apply-program-uniforms.js';
import {
  mapRendererDestroy,
  mapRendererDisposeGpuTile,
  mapRendererHandleContextRestored,
} from './map-renderer-destroy.js';
import {
  mapRendererCompileActiveStyle,
  mapRendererGetOrCompileProgram,
  mapRendererGetUniformLocationCached,
  mapRendererInitSharedGpuResources,
  mapRendererPatchTileLayers,
  mapRendererUploadGlyphAtlas,
} from './map-renderer-patch-tile-layers.js';
import { mapRendererQueryVisibleSymbolAt } from './map-renderer-query-visible-symbol-at.js';
import { type DrawnNameBox, mapRendererDrawnNameBoxAt } from './map-renderer-drawn-name-box.js';
import { mapRendererEnsureMrtFramebuffer } from './mrt-framebuffer.js';
import { mapRendererRenderFrame } from './map-renderer-render-frame.js';
import { mapRendererUploadTile } from './map-renderer-upload-tile.js';
import type { GeoBounds, TileCoord } from '@fantasy-maps/core';

export class MapRenderer {
  public readonly camera: ViewportCamera;
  gl: WebGL2RenderingContext;
  style: MapStyleSpec;
  layerPrograms = new Map<string, WebGLProgram>();
  postPrograms = new Map<string, WebGLProgram>();
  programCache = new Map<
    string,
    { program: WebGLProgram; diagnostic: ShaderDiagnostic | null }
  >();
  uniformLocCache = new WeakMap<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  dirtyUniforms = new WeakMap<WebGLProgram, Map<string, 1 | 2 | 3 | 4>>();
  tileCache: TileGpuCache<GpuTileEntry>;
  rawTileRetention = new Map<string, { tile: TileUploadData; pinned: boolean }>();
  lastAtlas: GlyphAtlasUpload | null = null;
  glyphAtlasTex: WebGLTexture | null = null;
  unitQuadVao: WebGLVertexArrayObject | null = null;
  unitQuadVbo: WebGLBuffer | null = null;
  mrtMsaaFbo: WebGLFramebuffer | null = null;
  mrtMsaaColorRb: WebGLRenderbuffer | null = null;
  mrtMsaaAuxRb: WebGLRenderbuffer | null = null;
  mrtMsaaDepthStencilRb: WebGLRenderbuffer | null = null;
  mrtMsaaSamples = 0;
  mrtFbo: WebGLFramebuffer | null = null;
  mrtColorTex: WebGLTexture | null = null;
  mrtAuxTex: WebGLTexture | null = null;
  mrtDepthStencilRb: WebGLRenderbuffer | null = null;
  pingPongFbo: WebGLFramebuffer | null = null;
  pingPongColorTex: WebGLTexture | null = null;
  mrtWidth = 0;
  mrtHeight = 0;
  pendingTiles = new Set<string>();
  planetRadiusMeters = 6_371_000;
  contextLost = false;
  htmlOverlayPass: HtmlOverlayPass | null = null;
  htmlFocusPlacement: HtmlOverlayPlacement | null = null;
  highlightRing: number[] | null = null;
  highlightStyle: HighlightRingStyle = {};
  highlightProgram: WebGLProgram | null = null;
  highlightVao: WebGLVertexArrayObject | null = null;
  highlightVbo: WebGLBuffer | null = null;
  readonly onContextLost: (e: Event) => void;
  readonly onContextRestored: () => void;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly options: MapRendererOptions,
  ) {
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      stencil: true,
      premultipliedAlpha: false,
    });
    if (!gl) throw new Error('WebGL2 is required by @fantasy-maps/renderer');
    this.gl = gl;
    this.style = structuredClone(options.initialStyle);
    this.camera = new ViewportCamera({
      centerLon: 4,
      centerLat: 46,
      zoom: 5,
      widthPx: canvas.clientWidth || canvas.width || 800,
      heightPx: canvas.clientHeight || canvas.height || 600,
    });

    this.tileCache = new TileGpuCache<GpuTileEntry>(384, (k, entry) => {
      this.rawTileRetention.delete(k);
      mapRendererDisposeGpuTile(this, entry);
    });
    this.initSharedGpuResources();
    const diags = this.compileActiveStyle();
    options.onShaderDiagnostics?.(diags);

    this.onContextLost = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
      this.htmlOverlayPass?.onContextLost();
    };
    this.onContextRestored = () => {
      mapRendererHandleContextRestored(this);
    };
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
  }

  private initSharedGpuResources(): void {
    return mapRendererInitSharedGpuResources(this);
  }

  getOrCompileProgram(
    passId: string,
    vertexSrc: string,
    fragmentSrc: string,
    fallbackVertexSrc: string,
    fallbackFragmentSrc: string,
  ): { program: WebGLProgram; diagnostic: ShaderDiagnostic | null } {
    return mapRendererGetOrCompileProgram(this, passId, vertexSrc, fragmentSrc, fallbackVertexSrc, fallbackFragmentSrc);
  }

  private compileActiveStyle(): ShaderDiagnostic[] {
    return mapRendererCompileActiveStyle(this);
  }

  getStyle(): MapStyleSpec {
    return structuredClone(this.style);
  }

  setStyle(nextStyle: MapStyleSpec): ShaderDiagnostic[] {
    this.style = structuredClone(nextStyle);
    const diagnostics = this.compileActiveStyle();
    this.options.onShaderDiagnostics?.(diagnostics);
    return diagnostics;
  }

  setPlanetRadiusMeters(radiusMeters: number): void {
    this.planetRadiusMeters = Math.max(100_000, radiusMeters);
  }

  /** Sets (or clears) a geographic ring `[lon0, lat0, ...]` drawn above streets/buildings and below labels. */
  setHighlightRing(ringLonLat: readonly number[] | null, style: HighlightRingStyle = {}): void {
    return mapRendererSetHighlightRing(this, ringLonLat, style);
  }

  drawHighlightRing(gl: WebGL2RenderingContext): void {
    return mapRendererDrawHighlightRing(this, gl);
  }

  getUniformLocationCached(
    prog: WebGLProgram,
    name: string,
  ): WebGLUniformLocation | null {
    return mapRendererGetUniformLocationCached(this, prog, name);
  }

  hasFreshTile(coord: TileCoord): boolean {
    return this.tileCache.hasFresh(coord);
  }

  getCachedTileCoords(): TileCoord[] {
    return this.tileCache.coords();
  }

  /**
   * Patches lazy polygon, line, and/or symbol GPU buffers onto an already-cached tile without
   * discarding or re-uploading any other layer geometry. Returns `true` if the tile was cached.
   */
  patchTileLayers(
    coord: TileCoord,
    patch: {
      polygons?: Record<string, RawIndexedBuffers>;
      lines?: Record<string, RawIndexedBuffers>;
      symbols?: Record<string, RawIndexedBuffers>;
    },
  ): boolean {
    return mapRendererPatchTileLayers(this, coord, patch);
  }

  /**
   * Attaches or replaces a single polygon layer VBO on an already-cached tile in place
   * (used for zero-cold-load lazy overlays like Religions/Languages/Seismic Zones without rebuilding terrain or cities).
   */
  patchTilePolygon(coord: TileCoord, source: string, raw: RawIndexedBuffers): boolean {
    return this.patchTileLayers(coord, { polygons: { [source]: raw } });
  }

  /**
   * Attaches or replaces a single line layer VBO on an already-cached tile in place
   * (used for zero-cold-load lazy overlays like Seismic Fault Lines).
   */
  patchTileLine(coord: TileCoord, source: string, raw: RawIndexedBuffers): boolean {
    return this.patchTileLayers(coord, { lines: { [source]: raw } });
  }

  /**
   * Attaches or replaces a single symbol layer VBO on an already-cached tile in place
   * (used for zero-cold-load lazy overlays like Volcanoes).
   */
  patchTileSymbol(coord: TileCoord, source: string, raw: RawIndexedBuffers): boolean {
    return this.patchTileLayers(coord, { symbols: { [source]: raw } });
  }

  pinTile(coord: TileCoord): void {
    this.tileCache.pin(coord);
    const k = tileKey(coord);
    const rec = this.rawTileRetention.get(k);
    if (rec) rec.pinned = true;
  }

  /**
   * Marks only cached tiles intersecting `bounds` stale (ready for regional user edits).
   */
  invalidateRegionKeepVisuals(bounds: GeoBounds): TileCoord[] {
    const affected = this.tileCache.markRegionStale(bounds);
    for (const c of affected) {
      this.pendingTiles.delete(tileKey(c));
    }
    return affected;
  }

  /** Releases any stale placeholder tiles that were not replaced. */
  purgeStaleTiles(): void {
    this.tileCache.purgeStale();
  }

  cancelTile(coord: TileCoord): void {
    this.pendingTiles.delete(tileKey(coord));
  }

  setLayerVisibility(layerId: string, visible: boolean): void {
    const layer = this.style.layers.find((l) => l.id === layerId);
    if (layer) layer.visible = visible;
  }

  setLayerOpacity(layerId: string, opacity: number): void {
    const layer = this.style.layers.find((l) => l.id === layerId);
    if (layer) layer.opacity = Math.max(0, Math.min(1, opacity));
  }

  syncHtmlFocusOverlay(element: HTMLElement): boolean {
    if (this.contextLost) return false;
    if (!this.htmlOverlayPass) {
      this.htmlOverlayPass = new HtmlOverlayPass(this.gl);
    }
    return this.htmlOverlayPass.syncElement(this.canvas, element);
  }

  setHtmlFocusOverlay(placement: HtmlOverlayPlacement | null): void {
    this.htmlFocusPlacement = placement;
  }

  uploadGlyphAtlas(atlas: GlyphAtlasUpload): void {
    return mapRendererUploadGlyphAtlas(this, atlas);
  }

  uploadTile(tile: TileUploadData, options?: { pinned?: boolean }): void {
    return mapRendererUploadTile(this, tile, options);
  }

  /**
   * Hit-tests only the symbols that are actually drawn on screen in the current viewport & style
   * (using the exact non-culled glyph/icon quads uploaded in each visible tile, shader zoom scales,
   * and zoom visibility cutoffs). Returns `null` if no visible clickable label is under `(sx, sy)`.
   */
  queryVisibleSymbolAt(sx: number, sy: number, extraPadPx: number = 0): VisibleSymbolHit | null {
    return mapRendererQueryVisibleSymbolAt(this, sx, sy, extraPadPx);
  }

  /** The screen box of the settlement name drawn for the place at `(lon, lat)`, if one is drawn. */
  drawnNameBoxAt(lon: number, lat: number): DrawnNameBox | null {
    return mapRendererDrawnNameBoxAt(this, lon, lat);
  }

  ensureMrtFramebuffer(width: number, height: number): void {
    return mapRendererEnsureMrtFramebuffer(this, width, height);
  }

  applyStencilMode(mode?: StencilMode): void {
    return mapRendererApplyStencilMode(this, mode);
  }

  applyProgramUniforms(
    prog: WebGLProgram,
    globals?: Record<string, number | number[]>,
    uniforms?: Record<string, number | number[]>,
  ): void {
    return mapRendererApplyProgramUniforms(this, prog, globals, uniforms);
  }

  renderFrame(nowMs: number = 0): void {
    return mapRendererRenderFrame(this, nowMs);
  }

  clearTiles(): void {
    this.pendingTiles.clear();
    this.rawTileRetention.clear();
    this.tileCache.clear();
  }

  destroy(): void {
    return mapRendererDestroy(this);
  }
}
