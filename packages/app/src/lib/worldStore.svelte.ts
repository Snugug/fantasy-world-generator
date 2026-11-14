import type { LandmassTemplate, TileCoord } from '@fantasy-maps/core';
import {
  BUILT_IN_STYLES,
  FANTASY_PARCHMENT_STYLE,
  MapRenderer,
  type MapStyleSpec,
  type ShaderDiagnostic,
} from '@fantasy-maps/renderer';
import type { HitTestResult } from '@fantasy-maps/tiles';
import type { WorkerRequest, WorkerResponse, WorldSummary } from '../worker/protocol.js';

export class WorldStudioStore {
  isGenerating = $state(false);
  errorMessage = $state<string | null>(null);
  worldSeed = $state(2026);
  template = $state<LandmassTemplate>('continent');
  targetCellCount = $state(8000);
  polityCount = $state(7);
  settlementCount = $state(60);

  summary = $state<WorldSummary | null>(null);
  activeStyle = $state<MapStyleSpec>(structuredClone(FANTASY_PARCHMENT_STYLE));
  shaderDiagnostics = $state<ShaderDiagnostic[]>([]);
  selectedHit = $state<HitTestResult | null>(null);

  cursorLon = $state(4.0);
  cursorLat = $state(46.0);
  zoom = $state(5.0);

  private worker: Worker;
  private renderer: MapRenderer | null = null;
  private nextRequestId = 1;
  private tileEpoch = 1;

  constructor() {
    this.worker = new Worker(new URL('../worker/world.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => this.handleWorkerMessage(ev.data);
  }

  attachCanvas(canvas: HTMLCanvasElement): void {
    this.renderer = new MapRenderer(canvas, {
      initialStyle: $state.snapshot(this.activeStyle) as MapStyleSpec,
      onRequestTile: (coord) => this.requestTile(coord),
      onShaderDiagnostics: (diags) => {
        this.shaderDiagnostics = diags;
      },
    });
    this.generate();
  }

  generate(): void {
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

  toggleLayer(layerId: string, visible: boolean): void {
    const layer = this.activeStyle.layers.find((l) => l.id === layerId);
    if (!layer) return;
    layer.visible = visible;
    this.renderer?.setLayerVisibility(layerId, visible);
    this.renderer?.renderFrame(performance.now());
  }

  applyCustomLayerFragmentShader(layerId: string, glsl: string): void {
    const next = structuredClone($state.snapshot(this.activeStyle)) as MapStyleSpec;
    const target = next.layers.find((l) => l.id === layerId);
    if (!target) return;
    target.fragmentShader = glsl;
    this.activeStyle = next;
    if (this.renderer) {
      this.renderer.setStyle(next);
      this.renderer.renderFrame(performance.now());
    }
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
    const cap = this.summary?.settlements.find((s) => s.administrativeTier === 'capital') ?? this.summary?.settlements[0];
    if (!cap) return;
    if (this.renderer) {
      this.renderer.camera.centerLon = cap.lon;
      this.renderer.camera.centerLat = cap.lat;
      this.renderer.camera.zoom = 9;
      this.zoom = 9;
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
        this.zoom = this.renderer.camera.zoom;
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
