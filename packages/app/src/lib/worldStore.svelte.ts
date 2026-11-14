import {
  computeBoundsForAspect,
  MAP_ASPECT_PRESETS,
  type LandmassTemplate,
  type MapAspectId,
  type TileCoord,
} from '@fantasy-maps/core';
import {
  BUILT_IN_STYLES,
  CLEAN_ATLAS_STYLE,
  MapRenderer,
  type MapStyleSpec,
} from '@fantasy-maps/renderer';
import type { HitTestResult } from '@fantasy-maps/tiles';
import type { WorkerRequest, WorkerResponse, WorldSummary } from '../worker/protocol.js';
import {
  applyOverlayVisibility,
  pickCanvasInspectableSettlement,
  pickNextWorldSeed,
  projectLonLatToScreen,
  styleUsesTimeUniform,
} from './studioHelpers.js';

export class WorldStudioStore {
  readonly aspectPresets = MAP_ASPECT_PRESETS;

  isGenerating = $state(false);
  errorMessage = $state<string | null>(null);
  worldSeed = $state(2026);
  aspectPreset = $state<MapAspectId>('16:9');
  template = $state<LandmassTemplate>('continents');
  targetCellCount = $state(25000);
  polityCount = $state(8);
  settlementCount = $state(80);

  summary = $state<WorldSummary | null>(null);
  activeStyle = $state<MapStyleSpec>(structuredClone(CLEAN_ATLAS_STYLE));
  selectedHit = $state<HitTestResult | null>(null);

  centerLon = $state(0.0);
  centerLat = $state(41.0);
  cursorLon = $state(0.0);
  cursorLat = $state(41.0);
  zoom = $state(5.0);
  viewportWidth = $state(1440);
  viewportHeight = $state(900);

  hasAnimatedShader = $derived(styleUsesTimeUniform(this.activeStyle));

  inspectableCapitalScreen = $derived.by((): [number, number] | null => {
    if (!this.summary || this.summary.settlements.length === 0) return null;
    const cam = {
      centerLon: this.centerLon,
      centerLat: this.centerLat,
      zoom: this.zoom,
      widthPx: this.viewportWidth,
      heightPx: this.viewportHeight,
    };
    const target = pickCanvasInspectableSettlement(this.summary.settlements, cam);
    if (!target) return null;
    return projectLonLatToScreen(target.lon, target.lat, cam);
  });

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
    });
    this.syncCameraFromRenderer();
    this.generate();
  }

  syncCameraFromRenderer(): void {
    if (!this.renderer) return;
    this.centerLon = this.renderer.camera.centerLon;
    this.centerLat = this.renderer.camera.centerLat;
    this.zoom = this.renderer.camera.zoom;
    this.viewportWidth = this.renderer.camera.widthPx;
    this.viewportHeight = this.renderer.camera.heightPx;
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
        aspectPreset: this.aspectPreset,
        bounds: computeBoundsForAspect(this.aspectPreset),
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

  inspectAt(lon: number, lat: number): void {
    this.post({
      type: 'hitTest',
      requestId: this.nextRequestId++,
      lon,
      lat,
      zoom: this.zoom,
    });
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
