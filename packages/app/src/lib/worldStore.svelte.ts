import {
  clampLat,
  CLIMATE_BAND_PRESETS,
  computeWorldBounds,
  DEFAULT_MAP_WIDTH_KM,
  DEFAULT_TARGET_CELL_COUNT,
  lonLatToMercatorNormalized,
  MAP_ASPECT_PRESETS,
  MAX_MAP_WIDTH_KM,
  mercatorNormalizedToLonLat,
  MIN_MAP_WIDTH_KM,
  resolveAspectId,
  type ClimateBandId,
  type GeoBounds,
  type LandmassTemplate,
  type MapFormatId,
  type MapOrientation,
  type SettlementCountParam,
  type TileCoord,
} from '@fantasy-maps/core';
import {
  BUILT_IN_STYLES,
  CLEAN_ATLAS_STYLE,
  MapRenderer,
  type MapStyleSpec,
  type ViewportInsets,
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

  atlasExpanded = $state(typeof window !== 'undefined' ? window.innerWidth >= 768 : true);
  layersExpanded = $state(false);

  worldSeed = $state(2026);
  seedLocked = $state(false);
  template = $state<LandmassTemplate>('continents');
  formatId = $state<MapFormatId>('16:9');
  orientation = $state<MapOrientation>('landscape');
  rotationQuarterTurns = $state<0 | 1 | 2 | 3>(0);
  aspectPreset = $derived(resolveAspectId(this.formatId, this.orientation));

  mapWidthKm = $state(DEFAULT_MAP_WIDTH_KM);
  climateBand = $state<ClimateBandId>('temperate');
  temperatureOffsetC = $state(0);

  distanceUnit = $state<DistanceUnit>('metric');
  tempUnit = $state<TemperatureUnit>('celsius');

  targetCellCount = $state(DEFAULT_TARGET_CELL_COUNT);
  polityCount = $state(8);
  settlementCount = $state<SettlementCountParam>('auto');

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
    const safeLeft = this.atlasExpanded ? 344 : 28;
    const target = pickCanvasInspectableSettlement(this.summary.settlements, cam, safeLeft);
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
  private minValidHitRequestId = 0;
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
    if (parsed.rotationQuarterTurns !== undefined) {
      this.rotationQuarterTurns = parsed.rotationQuarterTurns;
      this.orientation = parsed.rotationQuarterTurns % 2 === 1 ? 'portrait' : 'landscape';
    } else if (parsed.orientation !== undefined) {
      this.orientation = parsed.orientation;
      this.rotationQuarterTurns = parsed.orientation === 'portrait' ? 1 : 0;
    }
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

  computeVisibleInsets(): ViewportInsets {
    if (this.viewportWidth < 768) {
      return { top: 56, right: 16, bottom: 136, left: 16 };
    }
    return {
      top: 24,
      right: this.layersExpanded ? 332 : 28,
      bottom: this.atlasExpanded ? 56 : 140,
      left: this.atlasExpanded ? 360 : 28,
    };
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
    this.pendingInitialCamera = null;
    this.hasCameraBookmark = false;
    this.generate();
  }

  generateNewMap(): void {
    this.randomizeAndGenerate();
  }

  commitSeed(): void {
    if (this.seedLocked) return;
    const parsedSeed = Number(this.worldSeed);
    const normalized =
      Number.isFinite(parsedSeed) && parsedSeed >= 0 ? Math.trunc(parsedSeed) >>> 0 : 2026;
    this.worldSeed = normalized;
    if (this.summary && this.summary.meta.worldSeed === normalized && !this.isGenerating) {
      return;
    }
    this.pendingInitialCamera = null;
    this.hasCameraBookmark = false;
    this.generate();
  }

  setTemplate(tpl: LandmassTemplate): void {
    if (this.template === tpl && this.summary) return;
    this.template = tpl;
    this.pendingInitialCamera = null;
    this.hasCameraBookmark = false;
    this.generate();
  }

  setFormatId(fmt: MapFormatId): void {
    if (this.formatId === fmt && this.summary) return;
    this.formatId = fmt;
    this.pendingInitialCamera = null;
    this.hasCameraBookmark = false;
    this.generate();
  }

  rotateMap(): void {
    this.rotationQuarterTurns = ((this.rotationQuarterTurns + 1) % 4) as 0 | 1 | 2 | 3;
    this.orientation = this.rotationQuarterTurns % 2 === 1 ? 'portrait' : 'landscape';
    this.pendingInitialCamera = null;
    this.hasCameraBookmark = false;

    if (!this.summary) {
      this.generate();
      return;
    }

    this.preparePipelineTransition();
    this.post({
      type: 'rotate',
      requestId: this.nextRequestId++,
      quarterTurnsCw: 1,
    });
  }

  setMapWidthKm(widthKm: number): void {
    const clamped = Math.round(
      Math.max(MIN_MAP_WIDTH_KM, Math.min(MAX_MAP_WIDTH_KM, Number(widthKm) || DEFAULT_MAP_WIDTH_KM)),
    );
    this.mapWidthKm = clamped;
    if (!this.summary) {
      this.generate();
      return;
    }

    this.preparePipelineTransition();
    this.post({
      type: 'rescale',
      requestId: this.nextRequestId++,
      mapWidthKm: clamped,
    });
  }

  setClimateBand(band: ClimateBandId): void {
    if (this.climateBand === band && this.summary) return;
    this.climateBand = band;
    if (!this.summary) {
      this.generate();
      return;
    }

    this.preparePipelineTransition();
    this.post({
      type: 'recomputeClimate',
      requestId: this.nextRequestId++,
      climateBand: this.climateBand,
      temperatureOffsetC: this.temperatureOffsetC,
    });
  }

  setTemperatureOffsetC(offsetC: number): void {
    if (this.temperatureOffsetC === offsetC && this.summary) return;
    this.temperatureOffsetC = offsetC;
    if (!this.summary) {
      this.generate();
      return;
    }

    this.preparePipelineTransition();
    this.post({
      type: 'recomputeClimate',
      requestId: this.nextRequestId++,
      climateBand: this.climateBand,
      temperatureOffsetC: this.temperatureOffsetC,
    });
  }

  setDistanceUnit(unit: DistanceUnit): void {
    this.distanceUnit = unit;
    this.syncUrlState();
  }

  setTempUnit(unit: TemperatureUnit): void {
    this.tempUnit = unit;
    this.syncUrlState();
  }

  private preparePipelineTransition(): void {
    this.hitTestInFlight = false;
    this.minValidHitRequestId = this.nextRequestId;
    this.pendingHitCoords = null;
    this.tileRequestQueue = [];
    this.queuedTileKeys.clear();
    this.inFlightTiles = 0;
    this.isGenerating = true;
    this.errorMessage = null;
    this.tileEpoch++;
    this.post({ type: 'cancelBelowZoom', minEpoch: this.tileEpoch });
  }

  generate(): void {
    const parsedSeed = Number(this.worldSeed);
    this.worldSeed =
      Number.isFinite(parsedSeed) && parsedSeed >= 0 ? Math.trunc(parsedSeed) >>> 0 : 2026;

    if (!this.pendingInitialCamera) {
      this.hasCameraBookmark = false;
    }

    this.preparePipelineTransition();

    const bounds = computeWorldBounds({
      aspect: this.aspectPreset,
      mapWidthKm: this.mapWidthKm,
      climateBand: this.climateBand,
    });

    this.post({
      type: 'generate',
      requestId: this.nextRequestId++,
      worldSeed: this.worldSeed,
      params: {
        template: this.template,
        aspectPreset: this.aspectPreset,
        formatId: this.formatId,
        orientation: this.orientation,
        rotationQuarterTurns: this.rotationQuarterTurns,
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

  private remapCameraAcrossBounds(oldBounds: GeoBounds, newBounds: GeoBounds): void {
    if (!this.renderer) return;
    const [oldNx0, oldNy1] = lonLatToMercatorNormalized(oldBounds.minLon, oldBounds.minLat);
    const [oldNx1, oldNy0] = lonLatToMercatorNormalized(oldBounds.maxLon, oldBounds.maxLat);
    const [newNx0, newNy1] = lonLatToMercatorNormalized(newBounds.minLon, newBounds.minLat);
    const [newNx1, newNy0] = lonLatToMercatorNormalized(newBounds.maxLon, newBounds.maxLat);

    const oldSpanX = Math.max(1e-9, oldNx1 - oldNx0);
    const oldSpanY = Math.max(1e-9, oldNy1 - oldNy0);
    const newSpanX = Math.max(1e-9, newNx1 - newNx0);
    const newSpanY = Math.max(1e-9, newNy1 - newNy0);

    const [camNx, camNy] = lonLatToMercatorNormalized(
      this.renderer.camera.centerLon,
      this.renderer.camera.centerLat,
    );
    const relU = (camNx - oldNx0) / oldSpanX;
    const relV = (camNy - oldNy0) / oldSpanY;

    const nextNx = Math.min(1, Math.max(0, newNx0 + relU * newSpanX));
    const nextNy = Math.min(1 - 1e-7, Math.max(1e-7, newNy0 + relV * newSpanY));
    const [nextLon, nextLat] = mercatorNormalizedToLonLat(nextNx, nextNy);
    const zoomDelta = Math.log2(oldSpanX / newSpanX);

    this.renderer.camera.centerAt(
      nextLon,
      nextLat,
      Math.max(1, Math.min(20, this.renderer.camera.zoom + zoomDelta)),
    );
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
      rotationQuarterTurns: this.rotationQuarterTurns,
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
      const prevBounds = this.summary ? { ...this.summary.meta.bounds } : null;
      this.isGenerating = false;
      this.summary = msg.summary;

      if (msg.summary.meta.params.rotationQuarterTurns !== undefined) {
        this.rotationQuarterTurns = msg.summary.meta.params.rotationQuarterTurns;
      }
      if (msg.summary.meta.params.orientation !== undefined) {
        this.orientation = msg.summary.meta.params.orientation;
      }

      if (this.renderer) {
        this.renderer.clearTiles();
        this.renderer.uploadGlyphAtlas(msg.summary.glyphAtlas);

        const isNonDestructiveReframe =
          (msg.mode === 'rescale' || msg.mode === 'recomputeClimate') && prevBounds !== null;

        if (isNonDestructiveReframe && prevBounds) {
          this.remapCameraAcrossBounds(prevBounds, msg.summary.meta.bounds);
        } else if (this.pendingInitialCamera) {
          const cam = this.pendingInitialCamera;
          this.pendingInitialCamera = null;
          this.renderer.camera.centerLon = cam.lon;
          this.renderer.camera.centerLat = clampLat(cam.lat);
          this.renderer.camera.zoom = cam.z;
        } else {
          this.hasCameraBookmark = false;
          this.renderer.camera.fitBoundsInInsets(
            msg.summary.meta.bounds,
            this.computeVisibleInsets(),
          );
        }
        this.syncCameraFromRenderer();
      }

      const hoverTarget = this.pendingHitCoords ?? {
        lon: this.centerLon,
        lat: this.centerLat,
      };
      this.pendingHitCoords = null;
      this.cursorLon = hoverTarget.lon;
      this.cursorLat = hoverTarget.lat;
      this.inspectAt(hoverTarget.lon, hoverTarget.lat);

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
      if (msg.requestId >= this.minValidHitRequestId) {
        this.hoveredHit = msg.result;
      }
      this.hitTestInFlight = false;
      if (this.pendingHitCoords && this.summary) {
        const next = this.pendingHitCoords;
        this.pendingHitCoords = null;
        this.dispatchHitTest(next.lon, next.lat);
      }
    }
  }
}
