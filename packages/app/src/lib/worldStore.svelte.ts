import type { LandmassTemplate, TileCoord } from '@fantasy-maps/core';
import {
  BUILT_IN_STYLES,
  CLEAN_ATLAS_STYLE,
  getLayerShaderSource,
  MapRenderer,
  type MapStyleSpec,
  type ShaderDiagnostic,
} from '@fantasy-maps/renderer';
import type { HitTestResult } from '@fantasy-maps/tiles';
import type { WorkerRequest, WorkerResponse, WorldSummary } from '../worker/protocol.js';
import {
  applyCustomShaderToStyle,
  applyOverlayVisibility,
  pickNextWorldSeed,
  resetShaderTargetInStyle,
  styleUsesTimeUniform,
} from './studioHelpers.js';

export class WorldStudioStore {
  isGenerating = $state(false);
  errorMessage = $state<string | null>(null);
  worldSeed = $state(2026);
  template = $state<LandmassTemplate>('continent');
  targetCellCount = $state(8000);
  polityCount = $state(7);
  settlementCount = $state(60);

  summary = $state<WorldSummary | null>(null);
  activeStyle = $state<MapStyleSpec>(structuredClone(CLEAN_ATLAS_STYLE));
  shaderDiagnostics = $state<ShaderDiagnostic[]>([]);
  selectedHit = $state<HitTestResult | null>(null);
  showShaderStudio = $state(false);

  centerLon = $state(4.0);
  centerLat = $state(46.0);
  cursorLon = $state(4.0);
  cursorLat = $state(46.0);
  zoom = $state(5.0);

  hasAnimatedShader = $derived(styleUsesTimeUniform(this.activeStyle));

  private worker: Worker;
  private renderer: MapRenderer | null = null;
  private nextRequestId = 1;
  private tileEpoch = 1;

  constructor() {
    this.worker = new Worker(new URL('../worker/world.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) =>
      this.handleWorkerMessage(ev.data);
  }

  attachCanvas(canvas: HTMLCanvasElement): void {
    this.renderer = new MapRenderer(canvas, {
      initialStyle: $state.snapshot(this.activeStyle) as MapStyleSpec,
      onRequestTile: (coord) => this.requestTile(coord),
      onShaderDiagnostics: (diags) => {
        this.shaderDiagnostics = diags;
      },
    });
    this.syncCameraFromRenderer();
    this.generate();
  }

  syncCameraFromRenderer(): void {
    if (!this.renderer) return;
    this.centerLon = this.renderer.camera.centerLon;
    this.centerLat = this.renderer.camera.centerLat;
    this.zoom = this.renderer.camera.zoom;
  }

  generateNewMap(): void {
    this.worldSeed = pickNextWorldSeed(this.worldSeed);
    this.selectedHit = null;
    this.generate();
  }

  generate(): void {
    const parsedSeed = Number(this.worldSeed);
    this.worldSeed = Number.isFinite(parsedSeed) ? Math.trunc(parsedSeed) : 2026;
    this.selectedHit = null;
    this.isGenerating = true;
    this.errorMessage = null;
    this.tileEpoch++;
    this.post({ type: 'cancelBelowZoom', minEpoch: this.tileEpoch });
    this.post({
      type: 'generate',
      requestId: this.nextRequestId++,
      worldSeed: this.worldSeed,
      params: {
        template: this.template,
        targetCellCount: this.targetCellCount,
        polityCount: this.polityCount,
        settlementCount: this.settlementCount,
      },
    });
  }

  private requestTile(coord: TileCoord): void {
    this.post({
      type: 'requestTile',
      requestId: this.nextRequestId++,
      epoch: this.tileEpoch,
      coord,
    });
  }

  selectBuiltInStyle(styleId: string): void {
    const preset = BUILT_IN_STYLES.find((s) => s.id === styleId);
    if (!preset) return;
    const next = structuredClone(preset);
    this.activeStyle = next;
    if (this.renderer) {
      this.renderer.setStyle(next);
      this.renderer.renderFrame(performance.now());
    }
  }

  toggleOverlay(overlayId: string, visible: boolean): void {
    const mutatedLayerIds = applyOverlayVisibility(this.activeStyle, overlayId, visible);
    if (this.renderer && mutatedLayerIds.length > 0) {
      for (const lid of mutatedLayerIds) {
        const layer = this.activeStyle.layers.find((l) => l.id === lid);
        if (layer) {
          this.renderer.setLayerVisibility(lid, layer.visible !== false);
        }
      }
      this.renderer.renderFrame(performance.now());
    }
  }

  toggleLayer(layerId: string, visible: boolean): void {
    const layer = this.activeStyle.layers.find((l) => l.id === layerId);
    if (!layer) return;
    layer.visible = visible;
    this.renderer?.setLayerVisibility(layerId, visible);
    this.renderer?.renderFrame(performance.now());
  }

  getShaderSource(targetId: string): string {
    const current = $state.snapshot(this.activeStyle) as MapStyleSpec;
    return getLayerShaderSource(current, targetId)?.fragment ?? '';
  }

  applyCustomFragmentShader(targetId: string, glsl: string): void {
    const current = $state.snapshot(this.activeStyle) as MapStyleSpec;
    const next = applyCustomShaderToStyle(current, targetId, glsl);
    this.activeStyle = next;
    if (this.renderer) {
      this.renderer.setStyle(next);
      this.renderer.renderFrame(performance.now());
    }
  }

  applyCustomLayerFragmentShader(layerId: string, glsl: string): void {
    this.applyCustomFragmentShader(layerId, glsl);
  }

  resetShaderTarget(targetId: string): string {
    const current = $state.snapshot(this.activeStyle) as MapStyleSpec;
    const next = resetShaderTargetInStyle(current, targetId);
    this.activeStyle = next;
    this.shaderDiagnostics = [];
    if (this.renderer) {
      this.renderer.setStyle(next);
      this.renderer.renderFrame(performance.now());
    }
    const resolved = getLayerShaderSource(next, targetId) ?? getLayerShaderSource(next, 'terrain');
    return resolved?.fragment ?? '';
  }

  inspectAt(lon: number, lat: number): void {
    this.post({
      type: 'hitTest',
      requestId: this.nextRequestId++,
      lon,
      lat,
      zoom: this.zoom,
    });
  }

  inspectFirstCapital(): void {
    const cap =
      this.summary?.settlements.find((s) => s.administrativeTier === 'capital') ??
      this.summary?.settlements[0];
    if (!cap) return;
    if (this.renderer) {
      this.renderer.camera.centerLon = cap.lon;
      this.renderer.camera.centerLat = cap.lat;
      this.renderer.camera.zoom = 9;
      this.syncCameraFromRenderer();
      this.renderer.renderFrame(performance.now());
    }
    this.inspectAt(cap.lon, cap.lat);
  }

  getRenderer(): MapRenderer | null {
    return this.renderer;
  }

  private post(req: WorkerRequest): void {
    this.worker.postMessage(req);
  }

  private handleWorkerMessage(msg: WorkerResponse): void {
    if (msg.type === 'error') {
      this.isGenerating = false;
      this.errorMessage = msg.message;
      return;
    }

    if (msg.type === 'generated') {
      this.isGenerating = false;
      this.summary = msg.summary;
      if (this.renderer) {
        this.renderer.clearTiles();
        this.renderer.uploadGlyphAtlas(msg.summary.glyphAtlas);
        this.renderer.camera.fitBounds(msg.summary.meta.bounds, 24);
        this.syncCameraFromRenderer();
        this.renderer.renderFrame(performance.now());
      }
      return;
    }

    if (msg.type === 'tile') {
      if (msg.epoch < this.tileEpoch || !this.renderer) return;
      this.renderer.uploadTile(msg.payload);
      this.renderer.renderFrame(performance.now());
      return;
    }

    if (msg.type === 'hitResult') {
      this.selectedHit = msg.result;
    }
  }
}
