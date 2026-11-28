import {
  clampLat,
  CLIMATE_BAND_PRESETS,
  DEFAULT_MAP_WIDTH_KM,
  DEFAULT_TARGET_CELL_COUNT,
  DEFAULT_TRANSPORT_TECH,
  DEFAULT_WORLD_TONE,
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
  type TransportTechParams,
  type WorldTone,
} from '@fantasy-maps/core';
import {
  CLEAN_ATLAS_STYLE,
  MapRenderer,
  type MapStyleSpec,
  type ViewportInsets,
} from '@fantasy-maps/renderer';
import type { HitTestResult } from '@fantasy-maps/tiles';
import type {
  WorkerGenerationMode,
  WorkerRequest,
  WorkerResponse,
  WorldSummary,
} from '../worker/protocol.js';
import {
  applyProgress,
  markMadeBefore,
  cellBucket,
  failProgress,
  recordTimings,
  startProgress,
  tickProgress,
  weightsFromTimings,
  type ProgressState,
} from './loading-progress.js';
import { markLoad, measureLoad } from './perf-marks.js';
import {
  STREET_A11Y_MIN_ZOOM,
  cityItemFeature,
  type CityItemRef,
  type CityA11yCacheEntry,
  type MapA11yFeature,
} from './map-a11y/model.js';
import { generatedAction, incompleteAfter, mustHoldRequest } from './staged-world.js';
import {
  computeOverviewTiles,
  computePrefetchCandidates,
  pickBestTileIndex,
  tileCoordKey,
} from './tile-scheduler.js';
import { WorkerHost } from './worker-host.js';
import {
  applyOverlayVisibility,
  applyTransportTechToStyle,
  DEFAULT_TRAVEL_SPEEDS_KMH,
  effectiveLayerVisibility,
  isOverlayChecked,
  MAX_TRAVEL_SPEED_KMH,
  MIN_TRAVEL_SPEED_KMH,
  pickCanvasInspectableSettlement,
  pickNextWorldSeed,
  projectLonLatToScreen,
  styleUsesTimeUniform,
  type DistanceUnit,
  type TemperatureUnit,
  type TravelMode,
  type TravelSpeedsKmh,
} from './studioHelpers.js';
import { renderedWorldFingerprint, resolveInitialCamera } from './persistence/camera-restore.js';
import {
  perfStageTimingsSlice,
  uiPanelsSlice,
  uiTravelSpeedsSlice,
  uiUnitsSlice,
  viewCameraSlice,
  viewStyleSlice,
  worldRecipeSlice,
  worldSettingsSlice,
  type AtlasTab,
  type WorldSettings,
} from './persistence/slices/index.js';
import { replaySteps } from './persistence/replay.js';
import {
  builtSettingsOf,
  generateRequestFor,
  pendingRequestFor,
  recipeCacheKey,
  recordPipelineRequest,
  retryRequest,
  type PipelineRequestBody,
} from './persistence/recipe.js';
import {
  loadStyleWithOverrides,
  mirrorStudioToSlices,
  recordLayerVisibility,
  worldSettingsOf,
} from './persistence/studio-session.svelte.js';

export interface MapViewReturnEntry {
  lon: number;
  lat: number;
  zoom: number;
  featureId: string | null;
  label: string;
  kind: 'world' | 'realm' | 'city';
}

export class WorldStudioStore {
  readonly aspectPresets = MAP_ASPECT_PRESETS;
  readonly climatePresets = CLIMATE_BAND_PRESETS;

  isGenerating = $state(false);
  errorMessage = $state<string | null>(null);
  /**
   * The request whose world is shown but whose rail, airships and teleportation are still being
   * planned (see lib/staged-world.ts), or null. The finished world follows in a second reply.
   */
  incompleteRequestId = $state<number | null>(null);
  /** False while the world shown still lacks its rail, airships and teleportation. */
  worldComplete = $derived(this.incompleteRequestId === null);
  /** True while a world is being generated or finished: requests that change the world wait. */
  worldBusy = $derived(this.isGenerating || this.incompleteRequestId !== null);
  /** A world-changing request made while the world was unfinished; sent when it is finished. */
  private heldPipelineRequest: { req: PipelineRequestBody; record: boolean } | null = null;

  /** Loading progress of the latest pipeline request; null when nothing is loading. */
  progress = $state.raw<ProgressState | null>(null);
  loadingVisible = $derived(this.progress !== null);

  atlasExpanded = $state(typeof window !== 'undefined' ? window.innerWidth >= 768 : true);
  layersExpanded = $state(false);
  atlasTab = $state<AtlasTab>('geography');

  worldSeed = $state(2026);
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
  travelSpeedsKmh = $state<TravelSpeedsKmh>({ ...DEFAULT_TRAVEL_SPEEDS_KMH });

  targetCellCount = $state(DEFAULT_TARGET_CELL_COUNT);
  polityCount = $state(8);
  settlementCount = $state<SettlementCountParam>('auto');
  transportTech = $state<TransportTechParams>({ ...DEFAULT_TRANSPORT_TECH });
  worldTone = $state<WorldTone>(DEFAULT_WORLD_TONE);

  summary = $state<WorldSummary | null>(null);
  activeStyle = $state<MapStyleSpec>(structuredClone(CLEAN_ATLAS_STYLE));
  hoveredHit = $state<HitTestResult | null>(null);
  /**
   * The place the inspector shows: where the map was last clicked (or the town whose name or marker
   * was clicked), or the feature last focused from the keyboard. Null while the inspector is closed.
   */
  inspected = $state.raw<{ lon: number; lat: number; hit: HitTestResult; feature: MapA11yFeature | null } | null>(null);
  private inspectRequest = $state.raw<{ requestId: number; lon: number; lat: number; feature: MapA11yFeature | null } | null>(null);

  /**
   * The inspector is open, or opening (its place is being looked up). Escape and Space treat both
   * alike: otherwise an Escape pressed while a place is looked up would step out of the map layer,
   * and the inspector would then open on a place no longer focused.
   */
  get inspectorShown(): boolean {
    return this.inspected !== null || this.inspectRequest !== null;
  }
  focusedFeature = $state.raw<MapA11yFeature | null>(null);
  liveAnnouncement = $state('');
  cityA11yVersion = $state(0);
  viewReturnStack = $state.raw<MapViewReturnEntry[]>([]);
  activeStreetSettlementId = $state<number | null>(null);
  pendingEnterSettlementId = $state<number | null>(null);
  pendingFocusFeatureId = $state<string | null>(null);
  suppressNextFocusCenterId = $state<string | null>(null);

  centerLon = $state(0.0);
  centerLat = $state(41.0);
  cursorLon = $state(0.0);
  cursorLat = $state(41.0);
  zoom = $state(5.0);
  viewportWidth = $state(1440);
  viewportHeight = $state(900);

  hasAnimatedShader = $derived(styleUsesTimeUniform(this.activeStyle));

  /**
   * The settings the shown (or loading) world was built with. Changing a setting never rebuilds
   * the world (owner 2026-11-24: generating is too slow to run on every change); `regenerate`
   * applies the changes, and `needsRegenerate` says some are waiting.
   */
  builtSettings = $state.raw<WorldSettings | null>(null);
  /** The transport the shown world was built with (its layers and inspector follow it, not unapplied settings). */
  builtTransportTech = $derived(this.builtSettings?.transportTech ?? this.transportTech);
  needsRegenerate = $derived(
    this.builtSettings !== null && pendingRequestFor(this.builtSettings, worldSettingsOf(this)) !== null,
  );

  inspectableCapitalScreen = $derived.by((): [number, number] | null => {
    if (!this.summary || this.summary.settlements.length === 0) return null;
    const cam = {
      centerLon: this.centerLon,
      centerLat: this.centerLat,
      zoom: this.zoom,
      widthPx: this.viewportWidth,
      heightPx: this.viewportHeight,
    };
    const safeLeft = this.atlasExpanded ? 368 : 28;
    const target = pickCanvasInspectableSettlement(this.summary.settlements, cam, safeLeft);
    if (!target) return null;
    return projectLonLatToScreen(target.lon, target.lat, cam);
  });

  private worker: WorkerHost;
  private renderer: MapRenderer | null = null;
  private nextRequestId = 1;
  private tileEpoch = 1;
  private worldSeq = 0;
  private religionsOverlayRequestedWorldSeq = 0;
  private languagesOverlayRequestedWorldSeq = 0;
  private culturesOverlayRequestedWorldSeq = 0;
  private provincesOverlayRequestedWorldSeq = 0;
  private municipalitiesOverlayRequestedWorldSeq = 0;
  private volcanoesOverlayRequestedWorldSeq = 0;
  private seismicOverlayRequestedWorldSeq = 0;

  private pendingInitialCamera: { lon: number; lat: number; zoom: number } | null = null;
  /** Fingerprint of the world currently on screen; null until the first world arrives. */
  private renderedFingerprint: string | null = null;
  /** Viewport-derived atlas default, used until the user toggles the atlas panel. */
  private atlasViewportDefault = true;

  private hitTestInFlight = false;
  private minValidHitRequestId = 0;
  private pendingHitCoords: { lon: number; lat: number } | null = null;
  private tileRequestQueue: TileCoord[] = [];
  private queuedTileKeys = new Set<string>();
  private inFlightVisibleCoords = new Map<string, TileCoord>();
  private inFlightTiles = 0;
  pendingTileCount = $state(0);
  private static readonly MAX_CONCURRENT_TILE_REQUESTS = 8;
  private prefetchQueue: TileCoord[] = [];
  private queuedPrefetchKeys = new Set<string>();
  private inFlightPrefetchKeys = new Set<string>();
  private static readonly MAX_CONCURRENT_PREFETCH_REQUESTS = 2;
  private prefetchTimer: ReturnType<typeof setTimeout> | null = null;
  private overviewTileKeys = new Set<string>();
  private hasStalePlaceholderTiles = false;
  private prewarmedSettlementIds = new Set<number>();
  private tileRenderRafId: number | null = null;
  private cityA11yCache = new Map<number, CityA11yCacheEntry>();
  private cityA11yInFlight = new Set<number>();
  private renderScheduler: (() => void) | null = null;

  /** requestId of the latest generate/rescale/climate/rotate; older pipeline replies are ignored. */
  private activePipelineRequestId = 0;
  private lastPipelineRequest: Extract<WorkerRequest, { type: WorkerGenerationMode }> | null = null;
  private firstTilesTimer: ReturnType<typeof setTimeout> | null = null;
  /** requestIds of restore-replay edits already posted after the restore generate, in order. */
  private replayRequestIds: number[] = [];
  private static readonly FIRST_TILES_TIMEOUT_MS = 10_000;
  private awaitingFirstPaint = false;
  private workerReadyMarked = false;
  /** A world that finished before the canvas was attached; attachCanvas applies it. */
  private generatedBeforeCanvas: Extract<WorkerResponse, { type: 'generated' }> | null = null;
  private resolveWorkerStarted: () => void = () => {};
  /**
   * Resolves on the worker's first reply. Chrome needs an idle main thread to start
   * a worker, so optional main-thread work (template previews) waits for this.
   */
  readonly workerStarted = new Promise<void>((resolve) => (this.resolveWorkerStarted = resolve));

  constructor() {
    this.init();
    mirrorStudioToSlices(this, this.atlasViewportDefault);
    this.worker = new WorkerHost(
      () => new Worker(new URL('../worker/world.worker.ts', import.meta.url), { type: 'module' }),
      {
        onMessage: (msg) => this.handleWorkerMessage(msg),
        onCrash: (message) => this.handleWorkerCrash(message),
      },
    );
    // Start now so generation overlaps mount and WebGL setup; attachCanvas applies the result.
    this.restoreWorld();
  }

  init(): void {
    if (typeof window === 'undefined') return;

    const world = worldSettingsSlice.value;
    this.worldSeed = world.seed;
    this.template = world.template;
    this.formatId = world.formatId;
    this.orientation = world.orientation;
    this.rotationQuarterTurns = world.rotationQuarterTurns;
    this.mapWidthKm = world.mapWidthKm;
    this.climateBand = world.climateBand;
    this.temperatureOffsetC = world.temperatureOffsetC;
    this.targetCellCount = world.targetCellCount;
    this.polityCount = world.polityCount;
    this.settlementCount = world.settlementCount;
    this.transportTech = { ...world.transportTech };
    this.worldTone = world.worldTone;

    const units = uiUnitsSlice.value;
    this.distanceUnit = units.distanceUnit;
    this.tempUnit = units.tempUnit;
    this.travelSpeedsKmh = { ...uiTravelSpeedsSlice.value };

    const panels = uiPanelsSlice.value;
    this.atlasViewportDefault = window.innerWidth >= 768;
    this.atlasExpanded = panels.atlasExpanded ?? this.atlasViewportDefault;
    this.layersExpanded = panels.layersExpanded;
    this.atlasTab = panels.atlasTab;

    this.activeStyle = loadStyleWithOverrides(viewStyleSlice.value.activeStyleId) ?? this.activeStyle;

    // The camera belongs to the world as built, which may be behind settings not yet applied.
    const camera = resolveInitialCamera(viewCameraSlice.value, builtSettingsOf(worldRecipeSlice.value) ?? world);
    if (camera) {
      this.pendingInitialCamera = camera;
      this.centerLon = camera.lon;
      this.centerLat = camera.lat;
      this.cursorLon = camera.lon;
      this.cursorLat = camera.lat;
      this.zoom = camera.zoom;
    }
  }

  /** Saves the on-screen camera against the world it belongs to. */
  private saveCamera(): void {
    if (this.renderedFingerprint === null || this.isGenerating) return;
    viewCameraSlice.set({
      lon: this.centerLon,
      lat: this.centerLat,
      zoom: this.zoom,
      worldFingerprint: this.renderedFingerprint,
    });
  }

  computeVisibleInsets(): ViewportInsets {
    if (this.viewportWidth < 768) {
      return { top: 56, right: 16, bottom: 136, left: 16 };
    }
    return {
      top: 24,
      right: this.layersExpanded ? 356 : 28,
      bottom: this.atlasExpanded ? 56 : 140,
      left: this.atlasExpanded ? 380 : 28,
    };
  }

  attachCanvas(canvas: HTMLCanvasElement): void {
    this.renderer = new MapRenderer(canvas, {
      initialStyle: applyTransportTechToStyle(
        $state.snapshot(this.activeStyle) as MapStyleSpec,
        this.builtTransportTech,
      ),
      onRequestTile: (coord) => this.requestTile(coord),
    });
    if (this.pendingInitialCamera) {
      this.renderer.camera.centerAt(
        this.pendingInitialCamera.lon,
        this.pendingInitialCamera.lat,
        this.pendingInitialCamera.zoom,
      );
    }
    if (this.summary) {
      this.renderer.setPlanetRadiusMeters(this.summary.meta.planetRadiusMeters);
    }
    this.syncCameraFromRenderer();
    const early = this.generatedBeforeCanvas;
    if (early) {
      this.generatedBeforeCanvas = null;
      this.handleWorkerMessage(early);
    }
  }

  /**
   * Rebuilds the saved world: generate from the recipe base, then replay its edits in the same
   * overlay run. Settings changed since and not yet applied stay waiting for `regenerate`.
   * Without a usable recipe, generates from the settings.
   */
  private restoreWorld(): void {
    const recipe = worldRecipeSlice.value;
    const built = builtSettingsOf(recipe);
    if (!recipe || !built) {
      this.generate();
      return;
    }
    // The worker keeps finished worlds: the saved one is opened if it is there (`generated`), and
    // rebuilt from its recipe if not (`cacheMiss`, then `replayRecipe`).
    this.worker.restartIfCrashed();
    this.replayRequestIds = [];
    this.preparePipelineTransition();
    const requestId = this.nextRequestId++;
    this.activePipelineRequestId = requestId;
    this.lastPipelineRequest = null;
    this.builtSettings = built;
    const { weights, hasHistory } = weightsFromTimings(perfStageTimingsSlice.value, cellBucket(this.targetCellCount));
    this.progress = startProgress(requestId, 'generate', weights, performance.now(), hasHistory);
    this.post({ type: 'restore', requestId, cacheKey: recipeCacheKey(recipe) });
  }

  /** Rebuilds the saved world from its recipe: its base generate, then its edits in the same overlay run. */
  private replayRecipe(): void {
    const recipe = worldRecipeSlice.value;
    const built = builtSettingsOf(recipe);
    if (!recipe || !built) {
      this.generate();
      return;
    }
    const [base, ...edits] = replaySteps(recipe);
    this.postPipeline(base, false);
    this.builtSettings = built;
    // Posted now so the worker applies them before anything the user does next.
    edits.forEach((edit, i) => {
      const requestId = this.nextRequestId++;
      this.replayRequestIds.push(requestId);
      // The last step's world is the one shown: kept by the worker under the recipe.
      this.post({ ...edit, requestId, ...(i === edits.length - 1 ? { cacheKey: recipeCacheKey(recipe) } : {}) });
    });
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
    if (this.zoom < STREET_A11Y_MIN_ZOOM && this.activeStreetSettlementId !== null) {
      this.activeStreetSettlementId = null;
      this.pendingEnterSettlementId = null;
      this.pendingFocusFeatureId = null;
    }
    this.pruneOffscreenTileRequests();
    this.cancelPendingPrefetch();
    this.prewarmVisibleSettlements();
    this.saveCamera();
    this.ensureVisibleCityA11y();
  }

  /** Picks a new seed; the world is rebuilt with it on `regenerate`. */
  randomizeSeed(): void {
    this.worldSeed = pickNextWorldSeed(this.worldSeed);
  }

  commitSeed(): void {
    const parsedSeed = Number(this.worldSeed);
    this.worldSeed = Number.isFinite(parsedSeed) && parsedSeed >= 0 ? Math.trunc(parsedSeed) >>> 0 : 2026;
  }

  setTemplate(tpl: LandmassTemplate): void {
    this.template = tpl;
  }

  setFormatId(fmt: MapFormatId): void {
    this.formatId = fmt;
  }

  rotateMap(): void {
    this.rotationQuarterTurns = ((this.rotationQuarterTurns + 1) % 4) as 0 | 1 | 2 | 3;
    this.orientation = this.rotationQuarterTurns % 2 === 1 ? 'portrait' : 'landscape';
  }

  setMapWidthKm(widthKm: number): void {
    this.mapWidthKm = Math.round(
      Math.max(MIN_MAP_WIDTH_KM, Math.min(MAX_MAP_WIDTH_KM, Number(widthKm) || DEFAULT_MAP_WIDTH_KM)),
    );
  }

  setClimateBand(band: ClimateBandId): void {
    this.climateBand = band;
  }

  setTemperatureOffsetC(offsetC: number): void {
    this.temperatureOffsetC = offsetC;
  }

  setDistanceUnit(unit: DistanceUnit): void {
    this.distanceUnit = unit;
  }

  setTempUnit(unit: TemperatureUnit): void {
    this.tempUnit = unit;
  }

  setPolityCount(n: number): void {
    this.polityCount = n;
  }

  setSettlementCount(c: SettlementCountParam): void {
    this.settlementCount = c;
  }

  setTransportTech(mode: keyof TransportTechParams, on: boolean): void {
    this.transportTech = { ...this.transportTech, [mode]: on };
  }

  setWorldTone(tone: WorldTone): void {
    this.worldTone = tone;
  }

  /**
   * Applies the settings changed since the world was built: the in-place edit where only the
   * width, the climate or the rotation changed, else a full generate. With nothing waiting it
   * generates the world afresh. The camera stays where it is unless the land itself moves (a new
   * seed, template, format, rotation or width).
   */
  regenerate(): void {
    this.commitSeed();
    const wanted = worldSettingsOf(this);
    const built = this.builtSettings;
    const req = (built && pendingRequestFor(built, wanted)) ?? generateRequestFor(wanted);
    if (req.type === 'generate') {
      const landMoves =
        !built ||
        (['seed', 'template', 'formatId', 'rotationQuarterTurns', 'mapWidthKm'] as const).some(
          (k) => built[k] !== wanted[k],
        );
      this.pendingInitialCamera =
        landMoves || !this.summary ? null : { lon: this.centerLon, lat: this.centerLat, zoom: this.zoom };
    } else if (req.type === 'rotate') {
      this.pendingInitialCamera = null;
    }
    this.syncRendererTransportLayers();
    this.postPipeline(req);
  }

  private syncRendererTransportLayers(): void {
    if (!this.renderer) return;
    for (const layer of this.activeStyle.layers) {
      this.renderer.setLayerVisibility(
        layer.id,
        effectiveLayerVisibility(layer.id, layer.visible !== false, this.builtTransportTech),
      );
    }
    this.requestRender();
  }

  setTravelSpeedKmh(mode: TravelMode, kmh: number): void {
    if (!Number.isFinite(kmh)) return;
    const v = Math.min(MAX_TRAVEL_SPEED_KMH, Math.max(MIN_TRAVEL_SPEED_KMH, kmh));
    this.travelSpeedsKmh = { ...this.travelSpeedsKmh, [mode]: v };
  }

  resetTravelSpeeds(): void {
    this.travelSpeedsKmh = { ...DEFAULT_TRAVEL_SPEEDS_KMH };
  }

  /** Starts a pipeline request: resets tile/hit state, starts progress, posts with a fresh requestId. */
  private postPipeline(
    req: PipelineRequestBody,
    record = true,
  ): void {
    if (mustHoldRequest({ activeRequestId: this.activePipelineRequestId, incompleteRequestId: this.incompleteRequestId })) {
      // The latest request wins; it is sent once the world shown is finished.
      this.heldPipelineRequest = { req, record };
      return;
    }
    if (record) {
      worldRecipeSlice.set(
        recordPipelineRequest(worldRecipeSlice.value, req, worldSettingsOf(this)),
      );
      this.builtSettings = worldSettingsOf(this);
    }
    // A fresh worker has no world to edit: rebuild it from the recipe, which holds this edit.
    if (this.worker.restartIfCrashed() && req.type !== 'generate') {
      this.restoreWorld();
      return;
    }
    this.replayRequestIds = [];
    this.preparePipelineTransition();
    const requestId = this.nextRequestId++;
    // A world to be shown is kept by the worker under its recipe, for the next time the studio opens.
    const recipeNow = worldRecipeSlice.value;
    const cacheKey = recipeNow && !req.deferBuild ? { cacheKey: recipeCacheKey(recipeNow) } : {};
    const full = { ...req, requestId, ...cacheKey } as Extract<WorkerRequest, { type: WorkerGenerationMode }>;
    this.activePipelineRequestId = requestId;
    this.lastPipelineRequest = full;
    const { weights, hasHistory } = weightsFromTimings(
      perfStageTimingsSlice.value,
      cellBucket(this.targetCellCount),
    );
    this.progress = startProgress(requestId, req.type, weights, performance.now(), hasHistory);
    this.post(full);
    if (req.type === 'generate') markLoad('generate-posted');
  }

  /** Re-posts the last pipeline request (after an error). */
  retryGeneration(): void {
    // A crashed worker lost its world: rebuild the recorded one (postPipeline restarts the worker).
    if (this.worker.crashed) {
      this.restoreWorld();
      return;
    }
    const retry = retryRequest(this.lastPipelineRequest);
    if (!retry) {
      this.generate();
      return;
    }
    this.postPipeline(retry.req, retry.record);
  }

  /** Hides a failed loading overlay without retrying. */
  dismissProgress(): void {
    this.awaitingFirstPaint = false;
    this.clearFirstTilesTimer();
    this.progress = null;
  }

  /** Advances the progress bar with the clock between worker events. */
  tickProgress(): void {
    if (!this.progress) return;
    const next = tickProgress(this.progress, performance.now());
    if (next !== this.progress) this.progress = next;
  }

  private clearFirstTilesTimer(): void {
    if (this.firstTilesTimer !== null) {
      clearTimeout(this.firstTilesTimer);
      this.firstTilesTimer = null;
    }
  }

  private startFirstTiles(): void {
    if (!this.progress) return;
    const requestId = this.progress.requestId;
    this.progress = applyProgress(
      this.progress,
      { requestId, stage: 'first-tiles', phase: 'start', elapsedMs: 0 },
      performance.now(),
    );
    this.clearFirstTilesTimer();
    this.firstTilesTimer = setTimeout(
      () => this.finishFirstTiles(true),
      WorldStudioStore.FIRST_TILES_TIMEOUT_MS,
    );
    this.maybeFinishFirstTiles();
  }

  private maybeFinishFirstTiles(): void {
    if (this.firstTilesTimer === null || this.awaitingFirstPaint) return;
    if (this.tileRequestQueue.length === 0 && this.inFlightTiles === 0) this.finishFirstTiles(false);
  }

  /** Marks an awaited post-generation paint frame as rendered and finishes first-tiles when idle. */
  notifyPaintRendered(): void {
    if (!this.awaitingFirstPaint) return;
    this.awaitingFirstPaint = false;
    this.maybeFinishFirstTiles();
  }

  private finishFirstTiles(timedOut: boolean): void {
    this.awaitingFirstPaint = false;
    this.clearFirstTilesTimer();
    const p = this.progress;
    if (!p || p.error !== null) return;
    const now = performance.now();
    const elapsedMs = p.currentStartedAt !== null ? now - p.currentStartedAt : 0;
    const done = applyProgress(
      p,
      { requestId: p.requestId, stage: 'first-tiles', phase: 'end', elapsedMs },
      now,
    );
    const durations = { ...done.actualMs };
    // A timeout is not a real measurement; keep it out of the ETA history.
    if (timedOut) delete durations['first-tiles'];
    else markLoad('first-tiles');
    perfStageTimingsSlice.set(
      recordTimings(perfStageTimingsSlice.value, cellBucket(this.targetCellCount), durations),
    );
    this.progress = null;
  }

  private resetTileQueues(): void {
    this.tileRequestQueue = [];
    this.queuedTileKeys.clear();
    this.inFlightVisibleCoords.clear();
    this.inFlightTiles = 0;
    this.pendingTileCount = 0;
    this.cancelPendingPrefetch();
    this.inFlightPrefetchKeys.clear();
    this.prewarmedSettlementIds.clear();
    if (this.tileRenderRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.tileRenderRafId);
      this.tileRenderRafId = null;
    }
  }

  private cancelPendingPrefetch(): void {
    if (this.prefetchTimer !== null) {
      clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    if (this.prefetchQueue.length > 0) {
      this.prefetchQueue = [];
      this.queuedPrefetchKeys.clear();
    }
  }

  private updateOverviewTiles(bounds: GeoBounds): void {
    const { tiles } = computeOverviewTiles(bounds, 4);
    this.overviewTileKeys = new Set(tiles.map(tileCoordKey));
  }

  private pruneOffscreenTileRequests(): void {
    if (!this.renderer || (this.tileRequestQueue.length === 0 && this.inFlightVisibleCoords.size === 0)) {
      return;
    }
    const visKeys = new Set(this.renderer.camera.visibleTiles(20).map(tileCoordKey));
    const kept: TileCoord[] = [];
    const cancelled: TileCoord[] = [];
    for (const c of this.tileRequestQueue) {
      const k = tileCoordKey(c);
      if (visKeys.has(k)) {
        kept.push(c);
      } else {
        this.queuedTileKeys.delete(k);
        this.renderer.cancelTile(c);
        cancelled.push(c);
      }
    }
    for (const [k, c] of this.inFlightVisibleCoords.entries()) {
      if (!visKeys.has(k)) {
        this.inFlightVisibleCoords.delete(k);
        this.renderer.cancelTile(c);
        cancelled.push(c);
      }
    }
    if (cancelled.length > 0) {
      this.tileRequestQueue = kept;
      this.inFlightTiles = this.inFlightVisibleCoords.size;
      this.pendingTileCount = this.tileRequestQueue.length + this.inFlightTiles;
      this.post({ type: 'cancelTiles', epoch: this.tileEpoch, coords: cancelled });
      this.pumpTileQueue();
    }
  }

  private scheduleIdlePrefetch(): void {
    if (
      this.isGenerating ||
      !this.summary ||
      !this.renderer ||
      this.tileRequestQueue.length > 0 ||
      this.inFlightTiles > 0 ||
      this.prefetchTimer !== null
    ) {
      return;
    }
    this.prefetchTimer = setTimeout(() => {
      this.prefetchTimer = null;
      if (
        this.isGenerating ||
        !this.summary ||
        !this.renderer ||
        this.tileRequestQueue.length > 0 ||
        this.inFlightTiles > 0
      ) {
        return;
      }
      const visible = this.renderer.camera.visibleTiles(20);
      const candidates = computePrefetchCandidates(
        visible,
        this.summary.meta.bounds,
        this.centerLon,
        this.centerLat,
        8,
      );
      for (const c of candidates) {
        const k = tileCoordKey(c);
        if (
          this.renderer.hasFreshTile(c) ||
          this.queuedTileKeys.has(k) ||
          this.inFlightVisibleCoords.has(k) ||
          this.queuedPrefetchKeys.has(k) ||
          this.inFlightPrefetchKeys.has(k)
        ) {
          continue;
        }
        this.queuedPrefetchKeys.add(k);
        this.prefetchQueue.push(c);
      }
      this.pumpPrefetchQueue();
    }, 120);
  }

  private pumpPrefetchQueue(): void {
    if (this.isGenerating || this.tileRequestQueue.length > 0 || this.inFlightTiles > 0) return;
    while (
      this.inFlightPrefetchKeys.size < WorldStudioStore.MAX_CONCURRENT_PREFETCH_REQUESTS &&
      this.prefetchQueue.length > 0
    ) {
      const coord = this.prefetchQueue.shift();
      if (!coord) break;
      const k = tileCoordKey(coord);
      this.queuedPrefetchKeys.delete(k);
      if (this.renderer?.hasFreshTile(coord) || this.inFlightVisibleCoords.has(k)) continue;
      this.inFlightPrefetchKeys.add(k);
      this.post({
        type: 'requestTile',
        requestId: this.nextRequestId++,
        epoch: this.tileEpoch,
        coord,
        priority: 'prefetch',
      });
    }
  }

  private prewarmSettlement(settlementId: number): void {
    if (this.isGenerating || !this.summary || this.prewarmedSettlementIds.has(settlementId)) return;
    this.prewarmedSettlementIds.add(settlementId);
    this.post({
      type: 'prewarmSettlement',
      epoch: this.tileEpoch,
      settlementId,
    });
  }

  private prewarmVisibleSettlements(): void {
    if (this.isGenerating || !this.summary || !this.renderer || this.zoom < 9) return;
    const cam = this.renderer.camera;
    let bestId = -1;
    let bestDistSq = Infinity;
    const cx = cam.widthPx * 0.5;
    const cy = cam.heightPx * 0.5;
    for (const s of this.summary.settlements) {
      if (this.prewarmedSettlementIds.has(s.id)) continue;
      const [sx, sy] = cam.lonLatToScreen(s.lon, s.lat);
      if (sx < -64 || sx > cam.widthPx + 64 || sy < -64 || sy > cam.heightPx + 64) continue;
      const d2 = (sx - cx) ** 2 + (sy - cy) ** 2;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestId = s.id;
      }
    }
    if (bestId >= 0) this.prewarmSettlement(bestId);
  }

  /**
   * The finished form of the world already shown has arrived: its tiles seamlessly replace the
   * ones on screen where the camera stands (no black flash!), and any request held meanwhile is sent.
   */
  private finishShownWorld(summary: WorldSummary): void {
    markLoad('world-complete');
    this.worldSeq++;
    this.summary = summary;
    this.updateOverviewTiles(summary.meta.bounds);
    // Tiles and hit tests asked of the unfinished world are no longer wanted.
    this.hitTestInFlight = false;
    this.minValidHitRequestId = this.nextRequestId;
    this.resetTileQueues();
    this.tileEpoch++;
    this.post({ type: 'cancelBelowZoom', minEpoch: this.tileEpoch });
    this.ensureReligionsOverlayLoaded();
    this.ensureLanguagesOverlayLoaded();
    this.ensureCulturesOverlayLoaded();
    this.ensureProvincesOverlayLoaded();
    this.ensureMunicipalitiesOverlayLoaded();
    if (this.renderer) {
      // Keep previous world tiles visible as seamless placeholders while fresh railway tiles stream in.
      this.hasStalePlaceholderTiles = true;
      this.renderer.invalidateTilesKeepVisuals();
      this.renderer.uploadGlyphAtlas(summary.glyphAtlas);
      this.renderer.renderFrame(performance.now());
    }
    this.inspectAt(this.cursorLon, this.cursorLat);
    this.maybeFinishFirstTiles();
    const held = this.heldPipelineRequest;
    this.heldPipelineRequest = null;
    if (held) this.postPipeline(held.req, held.record);
  }

  private preparePipelineTransition(): void {
    this.awaitingFirstPaint = false;
    this.clearFirstTilesTimer();
    this.hitTestInFlight = false;
    this.minValidHitRequestId = this.nextRequestId;
    this.pendingHitCoords = null;
    this.pendingCityItem = null;
    this.closeInspector();
    this.resetTileQueues();
    this.focusedFeature = null;
    this.viewReturnStack = [];
    this.activeStreetSettlementId = null;
    this.pendingEnterSettlementId = null;
    this.pendingFocusFeatureId = null;
    this.suppressNextFocusCenterId = null;
    this.cityA11yCache.clear();
    this.cityA11yInFlight.clear();
    this.cityA11yVersion++;
    this.isGenerating = true;
    this.errorMessage = null;
    this.tileEpoch++;
    this.post({ type: 'cancelBelowZoom', minEpoch: this.tileEpoch });
  }

  generate(): void {
    const parsedSeed = Number(this.worldSeed);
    this.worldSeed =
      Number.isFinite(parsedSeed) && parsedSeed >= 0 ? Math.trunc(parsedSeed) >>> 0 : 2026;

    this.postPipeline(generateRequestFor(worldSettingsOf(this)));
  }

  /**
   * Invalidates cached tiles overlapping `bounds` (GPU + IndexedDB) without flashing black.
   * Hook for future regional user-specific edits (heightmap sculpting, border/culture painting, routes).
   */
  invalidateTileRegion(bounds: GeoBounds): void {
    this.post({ type: 'invalidateRegion', bounds });
    if (this.renderer) {
      this.hasStalePlaceholderTiles = true;
      this.renderer.invalidateRegionKeepVisuals(bounds);
      this.requestRender();
    }
  }

  /**
   * Invalidates a settlement's synthesized geometry and overlapping tiles across worker pool, GPU,
   * and IndexedDB. Hook for future city copy-on-edit (wards, streets, buildings, landmarks).
   */
  invalidateSettlementGeometry(settlementId: number, bounds?: GeoBounds): void {
    this.prewarmedSettlementIds.delete(settlementId);
    this.cityA11yCache.delete(settlementId);
    this.cityA11yVersion++;
    this.post({ type: 'invalidateSettlement', settlementId, bounds });
    if (this.renderer && bounds) {
      this.hasStalePlaceholderTiles = true;
      this.renderer.invalidateRegionKeepVisuals(bounds);
      this.requestRender();
    }
  }

  private requestTile(coord: TileCoord): void {
    const key = tileCoordKey(coord);
    if (this.queuedTileKeys.has(key) || this.inFlightVisibleCoords.has(key)) return;
    // If already in-flight as a background prefetch, promote it to visible without duplicating work.
    if (this.inFlightPrefetchKeys.has(key)) {
      this.inFlightVisibleCoords.set(key, coord);
      this.inFlightTiles = this.inFlightVisibleCoords.size;
      this.pendingTileCount = this.tileRequestQueue.length + this.inFlightTiles;
      return;
    }
    this.queuedTileKeys.add(key);
    this.tileRequestQueue.push(coord);
    this.pendingTileCount = this.tileRequestQueue.length + this.inFlightTiles;
    this.cancelPendingPrefetch();
    this.pumpTileQueue();
  }

  private pumpTileQueue(): void {
    if (this.isGenerating) return;
    const targetZ = Math.max(0, Math.floor(this.zoom));
    if (this.tileRequestQueue.length > 0 || this.inFlightVisibleCoords.size > 0) {
      // Prune queued and in-flight tiles at obsolete zooms after rapid wheel zoom
      const kept: TileCoord[] = [];
      const cancelled: TileCoord[] = [];
      for (const c of this.tileRequestQueue) {
        if (c.z === targetZ) {
          kept.push(c);
        } else {
          this.queuedTileKeys.delete(tileCoordKey(c));
          this.renderer?.cancelTile(c);
          cancelled.push(c);
        }
      }
      for (const [k, c] of this.inFlightVisibleCoords.entries()) {
        if (c.z !== targetZ) {
          this.inFlightVisibleCoords.delete(k);
          this.renderer?.cancelTile(c);
          cancelled.push(c);
        }
      }
      this.tileRequestQueue = kept;
      this.inFlightTiles = this.inFlightVisibleCoords.size;
      if (cancelled.length > 0) {
        this.post({ type: 'cancelTiles', epoch: this.tileEpoch, coords: cancelled });
      }
    }
    while (
      this.inFlightTiles < WorldStudioStore.MAX_CONCURRENT_TILE_REQUESTS &&
      this.tileRequestQueue.length > 0
    ) {
      const bestIdx = pickBestTileIndex(
        this.tileRequestQueue,
        targetZ,
        this.centerLon,
        this.centerLat,
      );
      if (bestIdx < 0) break;
      const [coord] = this.tileRequestQueue.splice(bestIdx, 1);
      if (!coord) break;
      const k = tileCoordKey(coord);
      this.queuedTileKeys.delete(k);
      this.inFlightVisibleCoords.set(k, coord);
      this.inFlightTiles = this.inFlightVisibleCoords.size;
      this.post({
        type: 'requestTile',
        requestId: this.nextRequestId++,
        epoch: this.tileEpoch,
        coord,
        priority: 'visible',
      });
    }
    this.pendingTileCount = this.tileRequestQueue.length + this.inFlightTiles;
  }

  selectBuiltInStyle(styleId: string): void {
    const next = loadStyleWithOverrides(styleId);
    if (!next) return;
    this.activeStyle = next;
    viewStyleSlice.update((v) => {
      v.activeStyleId = styleId;
    });
    if (this.renderer) {
      this.renderer.setStyle(applyTransportTechToStyle(next, this.builtTransportTech));
      this.ensureReligionsOverlayLoaded();
      this.ensureLanguagesOverlayLoaded();
      this.ensureCulturesOverlayLoaded();
      this.ensureProvincesOverlayLoaded();
      this.ensureMunicipalitiesOverlayLoaded();
      this.requestRender();
    }
  }

  private collectOrderedCachedTileCoords(): TileCoord[] {
    if (!this.renderer) return [];
    const cached = this.renderer.getCachedTileCoords();
    const cachedByKey = new Map<string, TileCoord>();
    for (const c of cached) cachedByKey.set(tileCoordKey(c), c);

    // Order visible tiles first so on-screen tiles patch in the very first batch
    const ordered: TileCoord[] = [];
    const seen = new Set<string>();
    for (const v of this.renderer.camera.visibleTiles(20)) {
      const k = tileCoordKey(v);
      if (cachedByKey.has(k) && !seen.has(k)) {
        seen.add(k);
        ordered.push(cachedByKey.get(k)!);
      }
    }
    for (const [k, c] of cachedByKey) {
      if (!seen.has(k)) ordered.push(c);
    }
    return ordered;
  }

  /**
   * Lazily triggers Religions, Volcanoes, and Seismic Zones overlay compilation & cached-tile
   * patching only when enabled (or reloaded with them persisted ON). Cold loads pay 0 ms when off.
   */
  private ensureReligionsOverlayLoaded(): void {
    if (!this.summary || !this.renderer) return;
    if (
      isOverlayChecked(this.activeStyle, 'religions') &&
      this.religionsOverlayRequestedWorldSeq !== this.worldSeq
    ) {
      this.religionsOverlayRequestedWorldSeq = this.worldSeq;
      this.post({
        type: 'enableReligionsOverlay',
        epoch: this.tileEpoch,
        coords: this.collectOrderedCachedTileCoords(),
      });
    }
    if (
      this.summary.hasTectonics &&
      isOverlayChecked(this.activeStyle, 'volcanoes') &&
      this.volcanoesOverlayRequestedWorldSeq !== this.worldSeq
    ) {
      this.volcanoesOverlayRequestedWorldSeq = this.worldSeq;
      this.post({
        type: 'enableVolcanoesOverlay',
        epoch: this.tileEpoch,
        coords: this.collectOrderedCachedTileCoords(),
      });
    }
    if (
      this.summary.hasTectonics &&
      isOverlayChecked(this.activeStyle, 'seismic-zones') &&
      this.seismicOverlayRequestedWorldSeq !== this.worldSeq
    ) {
      this.seismicOverlayRequestedWorldSeq = this.worldSeq;
      this.post({
        type: 'enableSeismicOverlay',
        epoch: this.tileEpoch,
        coords: this.collectOrderedCachedTileCoords(),
      });
    }
  }

  /**
   * Lazily triggers Languages overlay GeoJSON compilation & cached-tile patching only when the
   * user enables the overlay (or reloads with it persisted ON). Cold loads pay 0 ms when off.
   */
  private ensureLanguagesOverlayLoaded(): void {
    if (!this.summary || !this.renderer) return;
    if (!isOverlayChecked(this.activeStyle, 'languages')) return;
    if (this.languagesOverlayRequestedWorldSeq === this.worldSeq) return;
    this.languagesOverlayRequestedWorldSeq = this.worldSeq;

    const cached = this.renderer.getCachedTileCoords();
    const cachedByKey = new Map<string, TileCoord>();
    for (const c of cached) cachedByKey.set(tileCoordKey(c), c);

    // Order visible tiles first so on-screen tiles patch in the very first batch
    const ordered: TileCoord[] = [];
    const seen = new Set<string>();
    for (const v of this.renderer.camera.visibleTiles(20)) {
      const k = tileCoordKey(v);
      if (cachedByKey.has(k) && !seen.has(k)) {
        seen.add(k);
        ordered.push(cachedByKey.get(k)!);
      }
    }
    for (const [k, c] of cachedByKey) {
      if (!seen.has(k)) ordered.push(c);
    }

    this.post({ type: 'enableLanguagesOverlay', epoch: this.tileEpoch, coords: ordered });
  }

  private collectOrderedCachedCoords(): TileCoord[] {
    if (!this.renderer) return [];
    const cached = this.renderer.getCachedTileCoords();
    const cachedByKey = new Map<string, TileCoord>();
    for (const c of cached) cachedByKey.set(tileCoordKey(c), c);

    // Order visible tiles first so on-screen tiles patch in the very first batch
    const ordered: TileCoord[] = [];
    const seen = new Set<string>();
    for (const v of this.renderer.camera.visibleTiles(20)) {
      const k = tileCoordKey(v);
      if (cachedByKey.has(k) && !seen.has(k)) {
        seen.add(k);
        ordered.push(cachedByKey.get(k)!);
      }
    }
    for (const [k, c] of cachedByKey) {
      if (!seen.has(k)) ordered.push(c);
    }
    return ordered;
  }

  /**
   * Lazily triggers Cultures overlay GeoJSON compilation & cached-tile patching only when the
   * user enables the overlay (or reloads with it persisted ON). Cold loads pay 0 ms when off.
   */
  private ensureCulturesOverlayLoaded(): void {
    if (!this.summary || !this.renderer) return;
    if (!isOverlayChecked(this.activeStyle, 'cultures')) return;
    if (this.culturesOverlayRequestedWorldSeq === this.worldSeq) return;
    this.culturesOverlayRequestedWorldSeq = this.worldSeq;
    this.post({
      type: 'enableCulturesOverlay',
      epoch: this.tileEpoch,
      coords: this.collectOrderedCachedCoords(),
    });
  }

  /**
   * Lazily triggers Provinces overlay GeoJSON compilation & cached-tile patching only when the
   * user enables the overlay (or reloads with it persisted ON). Cold loads pay 0 ms when off.
   */
  private ensureProvincesOverlayLoaded(): void {
    if (!this.summary || !this.renderer) return;
    if (!isOverlayChecked(this.activeStyle, 'provinces')) return;
    if (this.provincesOverlayRequestedWorldSeq === this.worldSeq) return;
    this.provincesOverlayRequestedWorldSeq = this.worldSeq;
    this.post({
      type: 'enableProvincesOverlay',
      epoch: this.tileEpoch,
      coords: this.collectOrderedCachedCoords(),
    });
  }

  /**
   * Lazily triggers Municipalities overlay GeoJSON compilation & cached-tile patching only when
   * enabled (or persisted ON). Cold loads pay 0 ms when off.
   */
  private ensureMunicipalitiesOverlayLoaded(): void {
    if (!this.summary || !this.renderer) return;
    if (!isOverlayChecked(this.activeStyle, 'municipalities')) return;
    if (this.municipalitiesOverlayRequestedWorldSeq === this.worldSeq) return;
    this.municipalitiesOverlayRequestedWorldSeq = this.worldSeq;
    this.post({
      type: 'enableMunicipalitiesOverlay',
      epoch: this.tileEpoch,
      coords: this.collectOrderedCachedCoords(),
    });
  }

  toggleOverlay(overlayId: string, visible: boolean): void {
    const mutatedLayerIds = applyOverlayVisibility(this.activeStyle, overlayId, visible);
    recordLayerVisibility(this.activeStyle, mutatedLayerIds);
    if (
      visible &&
      (overlayId === 'religions' || overlayId === 'volcanoes' || overlayId === 'seismic-zones')
    ) {
      this.ensureReligionsOverlayLoaded();
    }
    if (overlayId === 'languages' && visible) {
      this.ensureLanguagesOverlayLoaded();
    }
    if (overlayId === 'cultures' && visible) {
      this.ensureCulturesOverlayLoaded();
    }
    if (overlayId === 'provinces' && visible) {
      this.ensureProvincesOverlayLoaded();
    }
    if (overlayId === 'municipalities' && visible) {
      this.ensureMunicipalitiesOverlayLoaded();
    }
    if (this.renderer && mutatedLayerIds.length > 0) {
      for (const lid of mutatedLayerIds) {
        const layer = this.activeStyle.layers.find((l) => l.id === lid);
        if (layer) {
          this.renderer.setLayerVisibility(
            lid,
            effectiveLayerVisibility(lid, layer.visible !== false, this.transportTech),
          );
        }
      }
      this.requestRender();
    }
  }

  toggleLayer(layerId: string, visible: boolean): void {
    const layer = this.activeStyle.layers.find((l) => l.id === layerId);
    if (!layer) return;
    layer.visible = visible;
    recordLayerVisibility(this.activeStyle, [layerId]);
    if (
      visible &&
      (layerId === 'religions' ||
        layerId === 'volcanoes' ||
        layerId === 'seismic-zones' ||
        layerId === 'fault-lines')
    ) {
      this.ensureReligionsOverlayLoaded();
    }
    if (layerId === 'languages' && visible) {
      this.ensureLanguagesOverlayLoaded();
    }
    if (layerId === 'cultures' && visible) {
      this.ensureCulturesOverlayLoaded();
    }
    if (
      (layerId === 'provinces' || layerId === 'province-borders' || layerId === 'province-labels') &&
      visible
    ) {
      this.ensureProvincesOverlayLoaded();
    }
    if (
      (layerId === 'municipalities' ||
        layerId === 'municipality-borders' ||
        layerId === 'municipality-labels') &&
      visible
    ) {
      this.ensureMunicipalitiesOverlayLoaded();
    }
    if (this.renderer) {
      this.renderer.setLayerVisibility(
        layerId,
        effectiveLayerVisibility(layerId, visible, this.transportTech),
      );
      this.requestRender();
    }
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

  /** Opens the inspector on the place at `lon`, `lat` (once the worker has looked it up). */
  inspectPlace(lon: number, lat: number, feature: MapA11yFeature | null = null): void {
    if (!this.summary) return;
    const requestId = this.nextRequestId++;
    this.inspectRequest = { requestId, lon, lat, feature };
    // Never the place before under the new place's name: closed until the new place is looked up.
    if (this.inspected && (this.inspected.lon !== lon || this.inspected.lat !== lat)) this.inspected = null;
    this.post({ type: 'hitTest', requestId, lon, lat, zoom: this.zoom });
  }

  private pendingCityItem: { settlementId: number; item: CityItemRef } | null = null;

  /**
   * Zooms to a ward or an institution of a town and opens the inspector on it (the inspector's ward
   * and institution buttons). The town's street-level details are fetched first where they are not
   * loaded yet. Keyboard focus follows to the item on the map.
   */
  goToCityItem(settlementId: number, item: CityItemRef): void {
    const cached = this.cityA11yCache.get(settlementId);
    if (!cached) {
      this.pendingCityItem = { settlementId, item };
      this.ensureCityA11y(settlementId);
      return;
    }
    this.pendingCityItem = null;
    const cityName = this.summary?.settlements.find((s) => s.id === settlementId)?.name ?? '';
    const feature = cityItemFeature(settlementId, cityName, cached, item);
    if (!feature) return;
    this.activateMapFeature(feature);
    this.pendingFocusFeatureId = feature.id;
  }

  closeInspector(): void {
    this.inspectRequest = null;
    this.inspected = null;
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
      this.requestRender();
    } else {
      this.centerLon = safeLon;
      this.centerLat = safeLat;
    }
    this.cursorLon = safeLon;
    this.cursorLat = safeLat;
    this.inspectAt(safeLon, safeLat);
    this.saveCamera();
  }

  /** Registers an external paint scheduler (such as canvas.requestPaint in HTML-in-Canvas mode). */
  setRenderScheduler(fn: (() => void) | null): void {
    this.renderScheduler = fn;
  }

  private requestRender(): void {
    if (this.renderScheduler) {
      this.renderScheduler();
    } else {
      this.renderer?.renderFrame(performance.now());
    }
  }

  /** Coalesces rapid parallel tile arrivals into one WebGL frame per display refresh. */
  private scheduleTileRender(flushNow: boolean = false): void {
    if (this.renderScheduler) {
      this.renderScheduler();
      return;
    }
    if (flushNow || typeof requestAnimationFrame !== 'function') {
      if (this.tileRenderRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.tileRenderRafId);
        this.tileRenderRafId = null;
      }
      this.renderer?.renderFrame(performance.now());
      return;
    }
    if (this.tileRenderRafId !== null) return;
    this.tileRenderRafId = requestAnimationFrame(() => {
      this.tileRenderRafId = null;
      this.renderer?.renderFrame(performance.now());
    });
  }

  /** Returns the reactive street-level accessibility cache keyed by settlement ID. */
  getCityA11yMap(): ReadonlyMap<number, CityA11yCacheEntry> {
    void this.cityA11yVersion;
    return this.cityA11yCache;
  }

  /** Returns cached street-level accessibility details for a single settlement, if loaded. */
  getCityA11y(settlementId: number): CityA11yCacheEntry | undefined {
    void this.cityA11yVersion;
    return this.cityA11yCache.get(settlementId);
  }

  /** Requests street-level ward and landmark metadata for a settlement when not cached or in flight. */
  ensureCityA11y(settlementId: number): void {
    if (!this.summary || this.isGenerating) return;
    if (this.cityA11yCache.has(settlementId) || this.cityA11yInFlight.has(settlementId)) return;
    this.cityA11yInFlight.add(settlementId);
    this.post({
      type: 'requestCityA11y',
      requestId: this.nextRequestId++,
      epoch: this.tileEpoch,
      settlementId,
    });
  }

  /** Prefetches street-level accessibility details for settlements visible near the viewport at street zoom. */
  ensureVisibleCityA11y(): void {
    if (!this.summary || !this.renderer || this.zoom < STREET_A11Y_MIN_ZOOM) return;
    const cam = this.renderer.camera;
    const margin = 120;
    for (const s of this.summary.settlements) {
      const [sx, sy] = cam.lonLatToScreen(s.lon, s.lat);
      if (
        sx >= -margin &&
        sx <= cam.widthPx + margin &&
        sy >= -margin &&
        sy <= cam.heightPx + margin
      ) {
        this.ensureCityA11y(s.id);
      }
    }
  }

  private commitFocusedFeature(
    feature: MapA11yFeature,
    lon: number,
    lat: number,
    announcement: string | null,
  ): void {
    this.focusedFeature = feature;
    this.cursorLon = lon;
    this.cursorLat = lat;
    this.inspectAt(lon, lat);
    // A feature reached from the keyboard is inspected as a clicked one is.
    this.inspectPlace(lon, lat, feature);
    this.saveCamera();
    if (announcement !== null) {
      this.liveAnnouncement = announcement;
    }
    this.ensureVisibleCityA11y();
    this.requestRender();
  }

  /** Restores a saved camera viewport position and zoom (e.g., when cancelling location search). */
  restoreCameraView(lon: number, lat: number, zoom: number): void {
    const safeLon = Math.max(-180, Math.min(180, lon));
    const safeLat = clampLat(lat);
    if (this.renderer) {
      this.renderer.camera.centerAt(safeLon, safeLat, zoom);
      this.syncCameraFromRenderer();
    } else {
      this.centerLon = safeLon;
      this.centerLat = safeLat;
      this.zoom = zoom;
    }
    this.saveCamera();
    this.requestRender();
  }

  /** Centers the map on a semantic feature without changing zoom and updates focus/inspector state. */
  focusMapFeature(feature: MapA11yFeature, options: { announce?: boolean } = {}): void {
    const safeLon = Math.max(-180, Math.min(180, feature.lon));
    const safeLat = clampLat(feature.lat);
    if (this.renderer) {
      this.renderer.camera.centerAtInInsets(safeLon, safeLat, this.computeVisibleInsets());
      this.syncCameraFromRenderer();
    } else {
      this.centerLon = safeLon;
      this.centerLat = safeLat;
    }
    const announcement =
      options.announce !== false ? `Centered on ${feature.name}, ${feature.subtitle}.` : null;
    this.commitFocusedFeature(feature, safeLon, safeLat, announcement);
  }

  private completeCityEntry(settlementId: number, settlementName: string): void {
    const cached = this.cityA11yCache.get(settlementId);
    const wards = cached?.wards ?? [];
    const landmarks = cached?.landmarks ?? [];
    const sortedWards = [...wards].sort((a, b) => a.name.localeCompare(b.name));
    const sortedLandmarks = [...landmarks].sort((a, b) =>
      a.localizedLabel.localeCompare(b.localizedLabel),
    );
    const firstId =
      sortedWards[0] !== undefined
        ? `ward-${settlementId}-${sortedWards[0].id}`
        : sortedLandmarks[0] !== undefined
          ? `landmark-${settlementId}-${sortedLandmarks[0].institutionId}`
          : null;
    this.pendingFocusFeatureId = firstId;
    if (wards.length === 0 && landmarks.length === 0) {
      this.liveAnnouncement = `Zoomed to ${settlementName} at zoom ${this.zoom.toFixed(1)}.`;
    } else {
      this.liveAnnouncement = `Entered ${settlementName}: ${wards.length} wards, ${landmarks.length} landmarks.`;
    }
  }

  /** Consumes any pending camera-centering suppression for a programmatically restored feature focus. */
  consumeSuppressFocusCenter(featureId: string): boolean {
    const match =
      this.suppressNextFocusCenterId !== null && this.suppressNextFocusCenterId === featureId;
    this.suppressNextFocusCenterId = null;
    return match;
  }

  /** Consumes and returns the pending feature ID to focus once street-level controls mount. */
  consumePendingFocusFeatureId(): string | null {
    const next = this.pendingFocusFeatureId;
    this.pendingFocusFeatureId = null;
    return next;
  }

  /** Frames a realm or zooms into a city, ward, or landmark when activated via click or Enter. */
  activateMapFeature(feature: MapA11yFeature): void {
    const returnFeatureId = this.focusedFeature?.id ?? feature.id;
    const inStreetView =
      this.zoom >= STREET_A11Y_MIN_ZOOM && this.activeStreetSettlementId !== null;
    const topReturn = this.viewReturnStack.at(-1);
    const shouldPushReturn =
      feature.kind === 'realm' || feature.kind === 'city'
        ? !topReturn || topReturn.featureId !== returnFeatureId
        : !topReturn ||
          topReturn.featureId !== returnFeatureId ||
          Math.abs(topReturn.zoom - this.zoom) >= 0.25;
    if (shouldPushReturn) {
      this.viewReturnStack = [
        ...this.viewReturnStack,
        {
          lon: this.centerLon,
          lat: this.centerLat,
          zoom: this.zoom,
          featureId: returnFeatureId,
          label: inStreetView ? 'city street view' : 'world view',
          kind: inStreetView ? 'city' : 'world',
        },
      ];
    }

    const safeLon = Math.max(-180, Math.min(180, feature.lon));
    const safeLat = clampLat(feature.lat);
    const insets = this.computeVisibleInsets();
    if (this.renderer) {
      if (feature.kind === 'realm') {
        this.renderer.camera.fitBoundsInInsets(feature.bounds, insets);
      } else {
        const minZoomByKind = { city: 15, ward: 16.5, landmark: 17.5 } as const;
        this.renderer.camera.centerAtInInsets(
          safeLon,
          safeLat,
          insets,
          Math.max(this.renderer.camera.zoom, minZoomByKind[feature.kind]),
        );
      }
      this.syncCameraFromRenderer();
    }

    if (feature.kind === 'city') {
      this.prewarmSettlement(feature.settlementId);
      this.pendingEnterSettlementId = null;
      this.pendingFocusFeatureId = null;
      this.activeStreetSettlementId = feature.settlementId;
      this.ensureCityA11y(feature.settlementId);
      this.commitFocusedFeature(feature, safeLon, safeLat, null);
      if (this.cityA11yCache.has(feature.settlementId)) {
        this.completeCityEntry(feature.settlementId, feature.name);
      } else {
        this.pendingEnterSettlementId = feature.settlementId;
        this.liveAnnouncement = `Zoomed to ${feature.name}. Loading districts and landmarks…`;
      }
      return;
    }

    if (feature.kind === 'realm') {
      if (this.zoom < STREET_A11Y_MIN_ZOOM) {
        this.activeStreetSettlementId = null;
        this.pendingEnterSettlementId = null;
        this.pendingFocusFeatureId = null;
      }
    } else {
      this.activeStreetSettlementId = feature.settlementId;
    }

    const announcement =
      feature.kind === 'realm'
        ? `Framed realm ${feature.name}.`
        : `Zoomed to ${feature.name} at zoom ${this.zoom.toFixed(1)}.`;
    this.commitFocusedFeature(feature, safeLon, safeLat, announcement);
  }

  /** Steps back out of the current map drill-down or clears focus, returning the target feature ID to focus. */
  stepBackFromMapView(): { focusFeatureId: string | null } | null {
    if (this.viewReturnStack.length > 0) {
      const nextStack = this.viewReturnStack.slice(0, -1);
      const prev = this.viewReturnStack[this.viewReturnStack.length - 1]!;
      this.viewReturnStack = nextStack;
      if (this.renderer) {
        this.renderer.camera.centerAt(prev.lon, prev.lat, prev.zoom);
        this.syncCameraFromRenderer();
      } else {
        this.centerLon = prev.lon;
        this.centerLat = prev.lat;
        this.zoom = prev.zoom;
      }
      if (prev.zoom < STREET_A11Y_MIN_ZOOM) {
        this.activeStreetSettlementId = null;
        this.pendingEnterSettlementId = null;
        this.pendingFocusFeatureId = null;
      }
      this.suppressNextFocusCenterId = prev.featureId;
      this.cursorLon = this.centerLon;
      this.cursorLat = this.centerLat;
      this.inspectAt(this.centerLon, this.centerLat);
      this.saveCamera();
      this.liveAnnouncement = `Returned to ${prev.label} (zoom ${this.zoom.toFixed(1)}).`;
      this.requestRender();
      return { focusFeatureId: prev.featureId };
    }

    if (this.zoom >= STREET_A11Y_MIN_ZOOM || this.activeStreetSettlementId !== null) {
      const fallbackId =
        this.focusedFeature &&
        (this.focusedFeature.kind === 'ward' || this.focusedFeature.kind === 'landmark')
          ? `city-${this.focusedFeature.settlementId}`
          : (this.focusedFeature?.id ?? null);
      this.activeStreetSettlementId = null;
      this.pendingEnterSettlementId = null;
      this.pendingFocusFeatureId = null;
      this.resetViewByKeyboard();
      this.suppressNextFocusCenterId = fallbackId;
      return { focusFeatureId: fallbackId };
    }

    if (this.focusedFeature !== null) {
      this.clearFocusedFeature();
      this.liveAnnouncement = 'Cleared map selection.';
      return { focusFeatureId: null };
    }

    return null;
  }

  /** Clears the active map feature focus badge and schedules a repaint. */
  clearFocusedFeature(): void {
    if (this.focusedFeature === null) return;
    this.focusedFeature = null;
    this.requestRender();
  }

  /** Pans the viewport via keyboard controls, inspects the new center, and announces the direction. */
  panByKeyboard(dxPx: number, dyPx: number, directionLabel: string): void {
    if (!this.renderer) return;
    this.renderer.camera.panPixels(dxPx, dyPx);
    this.onCameraMoved();
    this.cursorLon = this.centerLon;
    this.cursorLat = this.centerLat;
    this.inspectAt(this.centerLon, this.centerLat);
    this.liveAnnouncement = `Panned map ${directionLabel} (${this.centerLon.toFixed(1)}°, ${this.centerLat.toFixed(1)}°).`;
    this.requestRender();
  }

  /** Zooms the viewport around the center of the visible inset area and announces the zoom level. */
  zoomByKeyboard(deltaZoom: number): void {
    if (!this.renderer) return;
    const insets = this.computeVisibleInsets();
    const anchorX = insets.left + (this.viewportWidth - insets.left - insets.right) * 0.5;
    const anchorY = insets.top + (this.viewportHeight - insets.top - insets.bottom) * 0.5;
    this.renderer.camera.zoomAtScreenPoint(deltaZoom, anchorX, anchorY);
    this.onCameraMoved();
    this.liveAnnouncement = `Zoom level ${this.zoom.toFixed(1)}.`;
    this.requestRender();
  }

  /** Resets the viewport to frame the full world bounds within visible insets. */
  resetViewByKeyboard(): void {
    this.viewReturnStack = [];
    this.activeStreetSettlementId = null;
    this.pendingEnterSettlementId = null;
    this.pendingFocusFeatureId = null;
    this.suppressNextFocusCenterId = null;
    if (!this.renderer || !this.summary) return;
    this.renderer.camera.fitBoundsInInsets(this.summary.meta.bounds, this.computeVisibleInsets());
    this.onCameraMoved();
    this.liveAnnouncement = 'Reset map view to full world.';
    this.requestRender();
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

  getRenderer(): MapRenderer | null {
    return this.renderer;
  }

  private post(req: WorkerRequest): void {
    this.worker.post(req);
  }

  /** The worker died mid-request: show the error state (Retry restarts it) instead of hanging. */
  private handleWorkerCrash(message: string): void {
    this.resolveWorkerStarted();
    this.replayRequestIds = [];
    this.awaitingFirstPaint = false;
    this.clearFirstTilesTimer();
    if (this.progress) this.progress = failProgress(this.progress, message);
    this.isGenerating = false;
    // A world being finished is lost with the worker: the studio is free to build one again.
    this.incompleteRequestId = null;
    this.heldPipelineRequest = null;
    this.hitTestInFlight = false;
    this.resetTileQueues();
    this.cityA11yInFlight.clear();
    this.worldSeq++;
    this.religionsOverlayRequestedWorldSeq = 0;
    this.languagesOverlayRequestedWorldSeq = 0;
    this.culturesOverlayRequestedWorldSeq = 0;
    this.provincesOverlayRequestedWorldSeq = 0;
    this.municipalitiesOverlayRequestedWorldSeq = 0;
    this.volcanoesOverlayRequestedWorldSeq = 0;
    this.seismicOverlayRequestedWorldSeq = 0;
    this.errorMessage = message;
  }

  private handleWorkerMessage(msg: WorkerResponse): void {
    if (!this.workerReadyMarked) {
      // First reply of any kind: the worker module has loaded and is running.
      this.workerReadyMarked = true;
      markLoad('worker-ready');
      this.resolveWorkerStarted();
    }
    if (msg.type === 'progress') {
      // Stages of finishing a world already shown are not part of the loading overlay's run.
      if (msg.requestId === this.incompleteRequestId) {
        if (msg.stage === 'transport-networks') markLoad(`stage:${msg.stage}:${msg.phase}`);
        return;
      }
      markLoad(`stage:${msg.stage}:${msg.phase}`);
      if (msg.phase === 'end') {
        measureLoad(`stage:${msg.stage}`, `stage:${msg.stage}:start`, `stage:${msg.stage}:end`);
      }
      if (this.progress && msg.requestId === this.activePipelineRequestId) {
        this.progress = applyProgress(this.progress, msg, performance.now());
      }
      return;
    }

    if (msg.type === 'error') {
      // A superseded pipeline request failing must not end the one still running.
      if (this.isGenerating && msg.requestId !== this.activePipelineRequestId) return;
      if (msg.requestId === this.activePipelineRequestId) this.replayRequestIds = [];
      if (this.progress && msg.requestId === this.activePipelineRequestId) {
        this.clearFirstTilesTimer();
        this.progress = failProgress(this.progress, msg.message);
      }
      this.isGenerating = false;
      // Finishing the world shown failed: it stays as shown, and the studio is free again.
      if (msg.requestId === this.incompleteRequestId) {
        this.incompleteRequestId = null;
        this.heldPipelineRequest = null;
      }
      this.hitTestInFlight = false;
      this.resetTileQueues();
      this.cityA11yInFlight.clear();
      this.errorMessage = msg.message;
      this.maybeFinishFirstTiles();
      return;
    }

    if (msg.type === 'madeBefore') {
      if (this.progress) this.progress = markMadeBefore(this.progress, msg.requestId, performance.now());
      return;
    }

    if (msg.type === 'cacheMiss') {
      if (msg.requestId === this.activePipelineRequestId) this.replayRecipe();
      return;
    }

    if (msg.type === 'generated' || msg.type === 'replayed') {
      if (msg.requestId !== this.activePipelineRequestId) return;
      const nextReplay = this.replayRequestIds.shift();
      if (nextReplay !== undefined) {
        // Intermediate restore step: keep the same overlay run going for the next edit.
        this.activePipelineRequestId = nextReplay;
        if (this.progress) this.progress = { ...this.progress, requestId: nextReplay };
        return;
      }
      // Only non-final replay steps defer their build, so a final step always sends `generated`.
      if (msg.type === 'replayed') return;
      if (!this.renderer) {
        // Before the canvas exists only the newest reply matters: a finished world replaces the unfinished one.
        this.generatedBeforeCanvas = msg;
        return;
      }
      const staged = { activeRequestId: this.activePipelineRequestId, incompleteRequestId: this.incompleteRequestId };
      const action = generatedAction(msg, staged);
      if (action === 'ignore') return;
      this.incompleteRequestId = incompleteAfter(msg, action, staged);
      if (action === 'finish') {
        this.finishShownWorld(msg.summary);
        return;
      }
      markLoad('generated');
      this.worldSeq++;
      const prevBounds = this.summary ? { ...this.summary.meta.bounds } : null;
      this.isGenerating = false;
      this.summary = msg.summary;
      this.updateOverviewTiles(msg.summary.meta.bounds);
      this.hasStalePlaceholderTiles = false;

      // The world's own rotation, unless a rotation not yet applied is waiting.
      if (this.builtSettings?.rotationQuarterTurns === this.rotationQuarterTurns) {
        if (msg.summary.meta.params.rotationQuarterTurns !== undefined) {
          this.rotationQuarterTurns = msg.summary.meta.params.rotationQuarterTurns;
        }
        if (msg.summary.meta.params.orientation !== undefined) {
          this.orientation = msg.summary.meta.params.orientation;
        }
      }
      if (
        this.builtSettings?.worldTone === this.worldTone &&
        msg.summary.meta.params.worldTone !== undefined
      ) {
        this.worldTone = msg.summary.meta.params.worldTone;
      }

      if (this.renderer) {
        this.renderer.clearTiles();
        this.renderer.setPlanetRadiusMeters(msg.summary.meta.planetRadiusMeters);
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
          this.renderer.camera.zoom = cam.zoom;
        } else {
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
        this.ensureReligionsOverlayLoaded();
        this.ensureLanguagesOverlayLoaded();
        this.ensureCulturesOverlayLoaded();
        this.ensureProvincesOverlayLoaded();
        this.ensureMunicipalitiesOverlayLoaded();
        this.ensureVisibleCityA11y();
        this.awaitingFirstPaint = this.renderScheduler !== null;
        this.requestRender();
      }
      this.renderedFingerprint = renderedWorldFingerprint(msg.summary.meta, this.builtSettings ?? worldSettingsOf(this));
      this.saveCamera();
      this.startFirstTiles();
      return;
    }

    if (msg.type === 'tile') {
      if (msg.epoch < this.tileEpoch) return;
      const key = tileCoordKey(msg.payload.coord);
      const wasVisible = this.inFlightVisibleCoords.delete(key);
      this.inFlightPrefetchKeys.delete(key);
      this.inFlightTiles = this.inFlightVisibleCoords.size;

      const pinned = this.overviewTileKeys.has(key);
      if (this.renderer) {
        this.renderer.uploadTile(msg.payload, { pinned });
        if (msg.priority !== 'prefetch' || wasVisible) {
          const allVisibleSettled = this.tileRequestQueue.length === 0 && this.inFlightTiles === 0;
          this.scheduleTileRender(allVisibleSettled && this.firstTilesTimer !== null);
        }
      }
      this.pumpTileQueue();
      this.pendingTileCount = this.tileRequestQueue.length + this.inFlightTiles;
      if (this.tileRequestQueue.length === 0 && this.inFlightTiles === 0) {
        if (this.hasStalePlaceholderTiles && this.renderer) {
          this.hasStalePlaceholderTiles = false;
          this.renderer.purgeStaleTiles();
        }
        this.maybeFinishFirstTiles();
        if (this.prefetchQueue.length > 0) {
          this.pumpPrefetchQueue();
        } else {
          this.scheduleIdlePrefetch();
        }
      }
      return;
    }

    if (msg.type === 'tilePolygonPatch') {
      if (msg.epoch < this.tileEpoch) return;
      if (this.renderer?.patchTilePolygon(msg.coord, msg.source, msg.buffer)) {
        this.scheduleTileRender();
      }
      return;
    }

    if (msg.type === 'tileLayerPatch') {
      if (msg.epoch < this.tileEpoch) return;
      if (
        this.renderer?.patchTileLayers(msg.coord, {
          polygons: msg.polygons,
          lines: msg.lines,
          symbols: msg.symbols,
        })
      ) {
        this.scheduleTileRender();
      }
      return;
    }

    if (msg.type === 'tileLinePatch') {
      if (msg.epoch < this.tileEpoch) return;
      if (this.renderer?.patchTileLine(msg.coord, msg.source, msg.buffer)) {
        this.scheduleTileRender();
      }
      return;
    }

    if (msg.type === 'tileSymbolPatch') {
      if (msg.epoch < this.tileEpoch) return;
      if (this.renderer?.patchTileSymbol(msg.coord, msg.source, msg.buffer)) {
        this.scheduleTileRender();
      }
      return;
    }

    if (msg.type === 'cityA11y') {
      if (msg.epoch < this.tileEpoch) return;
      this.cityA11yInFlight.delete(msg.settlementId);
      this.cityA11yCache.set(msg.settlementId, {
        wards: msg.wards,
        landmarks: msg.landmarks,
      });
      this.cityA11yVersion++;
      if (this.pendingCityItem?.settlementId === msg.settlementId) {
        this.goToCityItem(msg.settlementId, this.pendingCityItem.item);
      }
      if (
        this.pendingEnterSettlementId === msg.settlementId &&
        this.zoom >= STREET_A11Y_MIN_ZOOM
      ) {
        this.pendingEnterSettlementId = null;
        const settlementName =
          this.summary?.settlements.find((s) => s.id === msg.settlementId)?.name ?? 'settlement';
        this.completeCityEntry(msg.settlementId, settlementName);
      }
      return;
    }

    if (msg.type === 'hitResult') {
      if (this.inspectRequest && msg.requestId === this.inspectRequest.requestId) {
        const { lon, lat, feature } = this.inspectRequest;
        this.inspectRequest = null;
        this.inspected = { lon, lat, hit: msg.result, feature };
        return;
      }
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
