import {
  clampLat,
  CLIMATE_BAND_PRESETS,
  computeWorldBounds,
  DEFAULT_MAP_WIDTH_KM,
  DEFAULT_TARGET_CELL_COUNT,
  MAP_ASPECT_PRESETS,
  resolveAspectId,
  type ClimateBandId,
  type LandmassTemplate,
  type MapFormatId,
  type MapOrientation,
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
  parseStudioUrlParams,
  pickCanvasInspectableSettlement,
  pickNextWorldSeed,
  projectLonLatToScreen,
  serializeStudioUrlParams,
  styleUsesTimeUniform,
  type CameraBookmark,
  type DistanceUnit,
  type TemperatureUnit,
} from './studioHelpers.js';

export class WorldStudioStore {
  readonly aspectPresets = MAP_ASPECT_PRESETS;
  readonly climatePresets = CLIMATE_BAND_PRESETS;

  isGenerating = $state(false);
  errorMessage = $state<string | null>(null);

  worldSeed = $state(2026);
  seedLocked = $state(false);
  template = $state<LandmassTemplate>('continents');
  formatId = $state<MapFormatId>('16:9');
  orientation = $state<MapOrientation>('landscape');
  aspectPreset = $derived(resolveAspectId(this.formatId, this.orientation));

  mapWidthKm = $state(DEFAULT_MAP_WIDTH_KM);
  climateBand = $state<ClimateBandId>('temperate');
  temperatureOffsetC = $state(0);

  distanceUnit = $state<DistanceUnit>('metric');
  tempUnit = $state<TemperatureUnit>('celsius');

  targetCellCount = $state(DEFAULT_TARGET_CELL_COUNT);
  polityCount = $state(8);
  settlementCount = $state(80);

  summary = $state<WorldSummary | null>(null);
  activeStyle = $state<MapStyleSpec>(structuredClone(CLEAN_ATLAS_STYLE));
  hoveredHit = $state<HitTestResult | null>(null);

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
    const target = pickCanvasInspectableSettlement(this.summary.settlements, cam, 360);
    if (!target) return null;
    return projectLonLatToScreen(target.lon, target.lat, cam);
  });

  private worker: Worker;
  private renderer: MapRenderer | null = null;
  private nextRequestId = 1;
  private tileEpoch = 1;

  private pendingInitialCamera: CameraBookmark | null = null;
  private hasCameraBookmark = false;
  private urlSyncTimer: ReturnType<typeof setTimeout> | null = null;

  private hitTestInFlight = false;
  private pendingHitCoords: { lon: number; lat: number } | null = null;
  private tileRequestQueue: TileCoord[] = [];
  private queuedTileKeys = new Set<string>();
  private inFlightTiles = 0;
  private static readonly MAX_CONCURRENT_TILE_REQUESTS = 2;

  constructor() {
    this.init();
    this.worker = new Worker(new URL('../worker/world.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) =>
      this.handleWorkerMessage(ev.data);
  }

  init(): void {
    if (typeof window === 'undefined') return;
    const parsed = parseStudioUrlParams(window.location.search);

    if (parsed.seed !== undefined) this.worldSeed = parsed.seed;
    if (parsed.seedLocked !== undefined) this.seedLocked = parsed.seedLocked;
    if (parsed.template !== undefined) this.template = parsed.template;
    if (parsed.formatId !== undefined) this.formatId = parsed.formatId;
    if (parsed.orientation !== undefined) this.orientation = parsed.orientation;
    if (parsed.mapWidthKm !== undefined) this.mapWidthKm = parsed.mapWidthKm;
    if (parsed.climateBand !== undefined) this.climateBand = parsed.climateBand;
    if (parsed.temperatureOffsetC !== undefined) this.temperatureOffsetC = parsed.temperatureOffsetC;
    if (parsed.distanceUnit !== undefined) this.distanceUnit = parsed.distanceUnit;
    if (parsed.tempUnit !== undefined) this.tempUnit = parsed.tempUnit;
    if (parsed.targetCellCount !== undefined) this.targetCellCount = parsed.targetCellCount;

    if (parsed.styleId !== undefined) {
      const preset = BUILT_IN_STYLES.find((s) => s.id === parsed.styleId);
      if (preset) {
        this.activeStyle = structuredClone(preset);
      }
    }

    if (parsed.camera) {
      this.pendingInitialCamera = { ...parsed.camera };
      this.hasCameraBookmark = true;
      this.centerLon = parsed.camera.lon;
      this.centerLat = parsed.camera.lat;
      this.cursorLon = parsed.camera.lon;
      this.cursorLat = parsed.camera.lat;
      this.zoom = parsed.camera.z;
    }
  }

  attachCanvas(canvas: HTMLCanvasElement): void {
    this.renderer = new MapRenderer(canvas, {
      initialStyle: $state.snapshot(this.activeStyle) as MapStyleSpec,
      onRequestTile: (coord) => this.requestTile(coord),
    });
    if (this.pendingInitialCamera) {
      this.renderer.camera.centerAt(
        this.pendingInitialCamera.lon,
        this.pendingInitialCamera.lat,
        this.pendingInitialCamera.z,
      );
    }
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

  onCameraMoved(): void {
    this.syncCameraFromRenderer();
    if (this.hasCameraBookmark) {
      this.scheduleUrlSync();
    }
  }

  toggleSeedLock(): void {
    this.seedLocked = !this.seedLocked;
    this.syncUrlState();
  }

  randomizeAndGenerate(): void {
    if (!this.seedLocked) {
      this.worldSeed = pickNextWorldSeed(this.worldSeed);
    }
    this.generate();
  }

  generateNewMap(): void {
    this.randomizeAndGenerate();
  }

  setTemplate(tpl: LandmassTemplate): void {
    if (this.template === tpl && this.summary) return;
    this.template = tpl;
    this.generate();
  }

  setFormatId(fmt: MapFormatId): void {
    if (this.formatId === fmt && this.summary) return;
    this.formatId = fmt;
    this.generate();
  }

  setOrientation(orient: MapOrientation): void {
    if (this.orientation === orient && this.summary) return;
    this.orientation = orient;
    this.generate();
  }

  setClimateBand(band: ClimateBandId): void {
    this.climateBand = band;
    this.generate();
  }

  setTemperatureOffsetC(offsetC: number): void {
    this.temperatureOffsetC = offsetC;
    this.generate();
  }

  setDistanceUnit(unit: DistanceUnit): void {
    this.distanceUnit = unit;
    this.syncUrlState();
  }

  setTempUnit(unit: TemperatureUnit): void {
    this.tempUnit = unit;
    this.syncUrlState();
  }

  generate(): void {
    const parsedSeed = Number(this.worldSeed);
    this.worldSeed =
      Number.isFinite(parsedSeed) && parsedSeed >= 0 ? Math.trunc(parsedSeed) >>> 0 : 2026;

    if (!this.pendingInitialCamera) {
      this.hasCameraBookmark = false;
    }

    this.hitTestInFlight = false;
    this.pendingHitCoords = null;
    this.tileRequestQueue = [];
    this.queuedTileKeys.clear();
    this.inFlightTiles = 0;
    this.isGenerating = true;
    this.errorMessage = null;
    this.tileEpoch++;

    const bounds = computeWorldBounds({
      aspect: this.aspectPreset,
      mapWidthKm: this.mapWidthKm,
      climateBand: this.climateBand,
    });

    this.post({ type: 'cancelBelowZoom', minEpoch: this.tileEpoch });
    this.post({
      type: 'generate',
      requestId: this.nextRequestId++,
      worldSeed: this.worldSeed,
      params: {
        template: this.template,
        aspectPreset: this.aspectPreset,
        formatId: this.formatId,
        orientation: this.orientation,
        mapWidthKm: this.mapWidthKm,
        climateBand: this.climateBand,
        temperatureOffsetC: this.temperatureOffsetC,
        bounds,
        targetCellCount: this.targetCellCount,
        polityCount: this.polityCount,
        settlementCount: this.settlementCount,
      },
    });
  }

  private requestTile(coord: TileCoord): void {
    const key = `${coord.z}/${coord.x}/${coord.y}`;
    if (this.queuedTileKeys.has(key)) return;
    this.queuedTileKeys.add(key);
    this.tileRequestQueue.push(coord);
    this.pumpTileQueue();
  }

  private pumpTileQueue(): void {
    if (this.isGenerating) return;
    const targetZ = Math.max(0, Math.floor(this.zoom));
    while (
      this.inFlightTiles < WorldStudioStore.MAX_CONCURRENT_TILE_REQUESTS &&
      this.tileRequestQueue.length > 0
    ) {
      let bestIdx = this.tileRequestQueue.length - 1;
      let bestDist = Infinity;
      for (let i = this.tileRequestQueue.length - 1; i >= 0; i--) {
        const d = Math.abs(this.tileRequestQueue[i]!.z - targetZ);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
          if (d === 0) break;
        }
      }
      const [coord] = this.tileRequestQueue.splice(bestIdx, 1);
      if (!coord) break;
      this.queuedTileKeys.delete(`${coord.z}/${coord.x}/${coord.y}`);
      this.inFlightTiles++;
      this.post({
        type: 'requestTile',
        requestId: this.nextRequestId++,
        epoch: this.tileEpoch,
        coord,
      });
    }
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
    this.syncUrlState();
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
    if (!this.summary) {
      this.pendingHitCoords = { lon, lat };
      return;
    }
    if (this.hitTestInFlight) {
      this.pendingHitCoords = { lon, lat };
      return;
    }
    this.dispatchHitTest(lon, lat);
  }

  private dispatchHitTest(lon: number, lat: number): void {
    this.hitTestInFlight = true;
    this.post({
      type: 'hitTest',
      requestId: this.nextRequestId++,
      lon,
      lat,
      zoom: this.zoom,
    });
  }

  centerAndBookmarkAt(lon: number, lat: number): void {
    const safeLon = Math.max(-180, Math.min(180, lon));
    const safeLat = clampLat(lat);
    if (this.renderer) {
      this.renderer.camera.centerLon = safeLon;
      this.renderer.camera.centerLat = safeLat;
      this.syncCameraFromRenderer();
      this.renderer.renderFrame(performance.now());
    } else {
      this.centerLon = safeLon;
      this.centerLat = safeLat;
    }
    this.cursorLon = safeLon;
    this.cursorLat = safeLat;
    this.hasCameraBookmark = true;
    this.inspectAt(safeLon, safeLat);
    this.syncUrlState();
  }

  private scheduleUrlSync(): void {
    if (typeof window === 'undefined') return;
    if (this.urlSyncTimer !== null) {
      clearTimeout(this.urlSyncTimer);
    }
    this.urlSyncTimer = setTimeout(() => {
      this.urlSyncTimer = null;
      this.syncUrlState();
    }, 150);
  }

  syncUrlState(): void {
    if (typeof window === 'undefined') return;
    if (this.urlSyncTimer !== null) {
      clearTimeout(this.urlSyncTimer);
      this.urlSyncTimer = null;
    }
    const serialized = serializeStudioUrlParams({
      seed: this.worldSeed,
      seedLocked: this.seedLocked,
      template: this.template,
      formatId: this.formatId,
      orientation: this.orientation,
      mapWidthKm: this.mapWidthKm,
      climateBand: this.climateBand,
      temperatureOffsetC: this.temperatureOffsetC,
      styleId: this.activeStyle.id,
      distanceUnit: this.distanceUnit,
      tempUnit: this.tempUnit,
      targetCellCount: this.targetCellCount,
      camera: this.hasCameraBookmark
        ? {
            lat: this.centerLat,
            lon: this.centerLon,
            z: this.zoom,
          }
        : undefined,
    });
    window.history.replaceState(null, '', `?${serialized}`);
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
      this.hitTestInFlight = false;
      this.inFlightTiles = 0;
      this.errorMessage = msg.message;
      return;
    }

    if (msg.type === 'generated') {
      this.isGenerating = false;
      this.summary = msg.summary;
      if (this.renderer) {
        this.renderer.clearTiles();
        this.renderer.uploadGlyphAtlas(msg.summary.glyphAtlas);
        if (this.pendingInitialCamera) {
          const cam = this.pendingInitialCamera;
          this.pendingInitialCamera = null;
          this.renderer.camera.centerLon = cam.lon;
          this.renderer.camera.centerLat = clampLat(cam.lat);
          this.renderer.camera.zoom = cam.z;
        } else {
          this.renderer.camera.fitBounds(msg.summary.meta.bounds, 24);
        }
        this.syncCameraFromRenderer();
      }

      const initialHover = this.pendingHitCoords ?? {
        lon: this.centerLon,
        lat: this.centerLat,
      };
      this.pendingHitCoords = null;
      this.cursorLon = initialHover.lon;
      this.cursorLat = initialHover.lat;
      this.inspectAt(initialHover.lon, initialHover.lat);

      if (this.renderer) {
        this.renderer.renderFrame(performance.now());
      }
      this.syncUrlState();
      return;
    }

    if (msg.type === 'tile') {
      if (msg.epoch < this.tileEpoch) return;
      this.inFlightTiles = Math.max(0, this.inFlightTiles - 1);
      if (this.renderer) {
        this.renderer.uploadTile(msg.payload);
        this.renderer.renderFrame(performance.now());
      }
      this.pumpTileQueue();
      return;
    }

    if (msg.type === 'hitResult') {
      this.hoveredHit = msg.result;
      this.hitTestInFlight = false;
      if (this.pendingHitCoords && this.summary) {
        const next = this.pendingHitCoords;
        this.pendingHitCoords = null;
        this.dispatchHitTest(next.lon, next.lat);
      }
    }
  }
}
