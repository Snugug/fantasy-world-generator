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
  formatTierLabel,
  type CityItemRef,
  type CityA11yCacheEntry,
  type MapA11yFeature,
} from './map-a11y/model.js';
import { generatedAction, incompleteAfter, mustHoldRequest } from './staged-world.js';
import {
  crashProgress,
  nextHeld,
  retryPlan,
  routePipelineReply,
  type HeldRequest,
} from './pipeline-replies.js';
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
  worldCurrentSaveSlice,
  worldNameSlice,
  worldRecipeSlice,
  worldSettingsSlice,
  WORLD_NAME_MAX,
  type AtlasTab,
  type WorldRecipe,
  type WorldSettings,
} from './persistence/slices/index.js';
import { replaySteps } from './persistence/replay.js';
import {
  builtSettingsOf,
  generateRequestFor,
  keptWorldKey,
  pendingRequestFor,
  recipeCacheKey,
  recordPipelineRequest,
  type PipelineRequestBody,
} from './persistence/recipe.js';
import {
  loadStyleWithOverrides,
  mirrorStudioToSlices,
  recordLayerVisibility,
  worldSettingsOf,
} from './persistence/studio-session.svelte.js';
import { reactiveSlice } from './persistence/svelte.svelte.js';
import { SESSION_CHANNEL_NAME } from './persistence/session-channel.js';
import {
  buildSave,
  parseSave,
  saveFileName,
  serializeSave,
  withSaveIdentity,
  type WorldSave,
} from './saves/format.js';
import { BUILD_GENERATOR_FINGERPRINT, generatorFingerprint } from './saves/generator-version.js';
import {
  browserHasSaves,
  createSaveStore,
  NoSuchSaveError,
  type SaveEntry,
  type SaveRef,
  type SaveStore,
} from './saves/opfs-store.js';
import {
  CallOrder,
  deferredSaveStore,
  downloadText,
  hasUnsavedChanges,
  linkedSave,
  opensWithVersionNotice,
  settingsForLoad,
  versionNoticeAfter,
  worldNameOnStart,
} from './saves/studio-saves.js';

/** Shown when a loaded save was made by a different generator than the one running. */
export const VERSION_NOTICE = 'Older generator used, world may differ';

/** Shown while no world has been built yet: there is nothing to save. */
export const NO_WORLD_TO_SAVE = 'There is no world to save yet.';
export const SAVES_UNAVAILABLE = "Saving isn't available in this browser";
const WAIT_TO_SAVE = 'Wait for the world to finish before saving it.';
/** Shown on Save and + while a save is being written, so one press makes one save. */
export const SAVING = 'Saving…';
/** Saving needs the world's name (the Atlas title asks for it first). */
export const NAME_TO_SAVE = 'Name the world to save it.';

/**
 * The studio's save store: OPFS when the browser has it and Web Locks (without them two tabs
 * could write one file, so saving is unavailable), told of other tabs' changes over the session
 * channel. Its calls wait for the generator fingerprint, which saves are checked against. A
 * refused OPFS (e.g. a private window) makes it unavailable and calls `onUnavailable`.
 */
function studioSaveStore(onUnavailable: () => void): SaveStore {
  const root = browserHasSaves() ? navigator.storage.getDirectory() : null;
  const channel =
    typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel(SESSION_CHANNEL_NAME)
      : undefined;
  return deferredSaveStore(
    root,
    generatorFingerprint().then((runningFingerprint) =>
      createSaveStore({ root, runningFingerprint, channel }),
    ),
    onUnavailable,
  );
}

export type InspectedTerritory = { kind: 'realm' | 'province' | 'municipality'; id: number };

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
  /** A world-changing request or load made while the world was unfinished; run when it is finished. */
  private heldRequest: HeldRequest | null = null;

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
   * was clicked), a territory opened from breadcrumbs, or the feature last focused from the keyboard.
   * Null while the inspector is closed.
   */
  inspected = $state.raw<{
    lon: number;
    lat: number;
    hit: HitTestResult | null;
    feature: MapA11yFeature | null;
    territory?: InspectedTerritory | null;
    forcedVolcanoId?: number | null;
    forcedNaturalLandmarkId?: string | null;
  } | null>(null);
  private inspectRequest = $state.raw<{
    requestId: number;
    lon: number;
    lat: number;
    feature: MapA11yFeature | null;
    forcedVolcanoId?: number | null;
    forcedNaturalLandmarkId?: string | null;
  } | null>(null);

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

  /** Named worlds kept in OPFS. Without OPFS `available` is false and every call rejects. */
  readonly saves: SaveStore = studioSaveStore(() => (this.savesAvailable = false));
  /** `saves.available`, reactively: false without OPFS or once the browser refuses it. */
  savesAvailable = $state(this.saves.available);
  /** Every save, newest first; refreshed whenever this or another tab changes them. */
  saveEntries = $state<SaveEntry[]>([]);
  private readonly worldNameView = reactiveSlice(worldNameSlice);
  /**
   * The world's name (`world.name`), shown as the Atlas title, or null while it has none. A save
   * is stored under it, and a loaded save brings its own.
   */
  get worldName(): string | null {
    return this.worldNameView.current?.name ?? null;
  }
  /** The notice shown after loading a save made by a different generator; null when none. */
  versionNotice = $state<string | null>(null);
  /** The running generator's fingerprint, once known. */
  private runningFingerprint = $state<string | null>(null);
  /** What the current save holds, kept when it is loaded or written (never re-read per change). */
  private savedWorld = $state.raw<{ recipe: WorldRecipe; fingerprint: string; name: string } | null>(null);
  private readonly recipeView = reactiveSlice(worldRecipeSlice);
  /**
   * The world shown differs from its save (its name included), or has none. False before a world
   * exists.
   */
  unsaved = $derived(
    this.builtSettings !== null &&
      hasUnsavedChanges(
        {
          recipe: this.recipeView.current,
          fingerprint: this.runningFingerprint ?? '',
          name: this.worldName,
        },
        this.savedWorld,
      ),
  );
  /** A save is being written: Save and + wait for it, so one press makes one save. */
  saving = $state(false);
  /** Why the world shown cannot be saved now (shown as the Save button's title), or null. */
  saveBlockedReason = $derived(this.saveBlocker(this.recipeView.current));
  /** A recipe too long to record (`null`) cannot be saved exactly. */
  canSave = $derived(this.saveBlockedReason === null);
  /** The world shown can be written as a file (no OPFS needed): it has a recipe. */
  canDownload = $derived(this.recipeView.current !== null);
  private readonly currentSaveView = reactiveSlice(worldCurrentSaveSlice);
  /** The id of the save the world shown came from, or null. */
  get currentSaveId(): string | null {
    return this.currentSaveView.current?.id ?? null;
  }
  /** Loads and new saves, in the order they were asked for: a later one wins the current save. */
  private readonly saveOrder = new CallOrder();
  /** The next world shown is a loaded save: framed afresh, never remapped from the one before. */
  private frameNextWorldAfresh = false;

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
  private cellsOverlayRequestedWorldSeq = 0;
  private landUseOverlayRequestedWorldSeq = 0;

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

  /** requestId of the latest generate/rescale/climate; older pipeline replies are ignored. */
  private activePipelineRequestId = 0;
  private lastPipelineRequest: Extract<WorkerRequest, { type: WorkerGenerationMode }> | null = null;
  private firstTilesTimer: ReturnType<typeof setTimeout> | null = null;
  /** The last run rebuilt the world from its recipe (restore or replay) rather than a recorded request. */
  private lastRunWasReplay = false;
  /** The message of the worker's last crash, for a restart that fails without a new report. */
  private lastCrashMessage: string | null = null;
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
    void this.startSaves();
  }

  init(): void {
    if (typeof window === 'undefined') return;

    const world = worldSettingsSlice.value;
    this.applySettings(world);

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

  /** Sets every studio setting from `world` (the fields `world.settings` mirrors). */
  private applySettings(world: WorldSettings): void {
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
   * Rebuilds the saved world from its recipe (the settings it was built with). Settings changed
   * since and not yet applied stay waiting for `regenerate`.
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
    if (this.worker.crashed && !this.worker.restartIfCrashed()) {
      this.failStillCrashed();
      return;
    }
    this.lastRunWasReplay = true;
    this.preparePipelineTransition();
    const requestId = this.nextRequestId++;
    this.activePipelineRequestId = requestId;
    this.lastPipelineRequest = null;
    this.builtSettings = built;
    const { weights, hasHistory } = weightsFromTimings(perfStageTimingsSlice.value, cellBucket(this.targetCellCount));
    this.progress = startProgress(requestId, 'generate', weights, performance.now(), hasHistory);
    const { worldSeed, params } = generateRequestFor(built);
    this.post({ type: 'restore', requestId, cacheKey: recipeCacheKey(recipe), worldSeed, params });
  }

  /** Rebuilds the saved world from its recipe: one generate of the settings it was built with. */
  private replayRecipe(): void {
    const recipe = worldRecipeSlice.value;
    const built = builtSettingsOf(recipe);
    if (!recipe || !built) {
      this.generate();
      return;
    }
    const [step] = replaySteps(recipe);
    this.lastRunWasReplay = true;
    // The world shown is kept by the worker under the recipe (postPipeline adds its cacheKey).
    this.postPipeline(step, false);
    this.builtSettings = built;
  }

  /** Learns the running fingerprint, lists the saves, and reads what the current save holds. */
  private async startSaves(): Promise<void> {
    this.runningFingerprint = await generatorFingerprint();
    if (!this.savesAvailable) return;
    this.saves.onChange(() => void this.refreshSaveEntries());
    await this.refreshSaveEntries();
    const current = worldCurrentSaveSlice.value;
    if (!current) return;
    try {
      const { parsed, uuid } = await this.saves.read(current.id);
      // A save loaded or written meanwhile is already remembered; refreshSaveEntries gave the
      // pointer its save's identity, so a different save now at its file is never taken for it.
      if (
        parsed.ok &&
        worldCurrentSaveSlice.value === current &&
        (current.uuid ?? null) === uuid &&
        !this.savedWorld
      ) {
        // A session from before the world had a name of its own: its save's name is the world's.
        worldNameSlice.set(worldNameOnStart(worldNameSlice.value, parsed.save.name));
        this.rememberSave(parsed.save);
      }
    } catch {
      // A deleted save is dropped by refreshSaveEntries; the world stays unsaved.
    }
  }

  /**
   * Re-lists the saves. The current save is followed by its identity: one moved to another file
   * (renamed, here or in another tab) stays the current save, at its new file; one that no longer
   * exists stops being the current save. `whileSaving`: Save is writing the world under its own
   * name, which it keeps.
   */
  private async refreshSaveEntries(whileSaving = false): Promise<void> {
    const pointer = worldCurrentSaveSlice.value;
    let entries: SaveEntry[];
    try {
      entries = await this.saves.list();
    } catch {
      return;
    }
    this.saveEntries = entries;
    const now = worldCurrentSaveSlice.value;
    // Only against the pointer listed for: a save made or loaded since may be missing from this list.
    if (!now || now !== pointer) return;
    const linked = linkedSave(now, entries);
    if (!linked) {
      worldCurrentSaveSlice.set(null);
      this.savedWorld = null;
      return;
    }
    if (linked.id !== now.id || linked.uuid !== now.uuid) {
      worldCurrentSaveSlice.set({ id: linked.id, uuid: linked.uuid });
    }
    // Renamed elsewhere: a world still under its save's old name takes the new one, as a rename
    // in the Saves dialog gives it; a name changed here since stays, and counts as unsaved.
    const saved = this.savedWorld;
    if (saved && linked.name !== saved.name) {
      if (!whileSaving && this.worldName === saved.name) this.setWorldName(linked.name);
      this.savedWorld = { ...saved, name: linked.name };
    }
  }

  /**
   * Names the world (the Atlas title): trimmed, and empty is no name. The save is renamed the
   * next time it is saved.
   */
  setWorldName(name: string): void {
    const trimmed = name.trim().slice(0, WORLD_NAME_MAX).trim();
    worldNameSlice.set({ name: trimmed === '' ? null : trimmed });
  }

  /**
   * Renames the save `ref`, which moves to its new name's file; the world it is the save of takes
   * the name. A save deleted or replaced since `ref` was listed is refused, never renamed.
   */
  async renameSave(ref: SaveRef, name: string): Promise<SaveRef> {
    const moved = await this.saves.rename(ref, name);
    const link = worldCurrentSaveSlice.value;
    // The re-list this rename triggers may already have followed the save to its new file.
    if (link && (link.uuid ? link.uuid === moved.uuid : link.id === ref.id)) {
      worldCurrentSaveSlice.set(moved);
      this.setWorldName(name);
      if (this.savedWorld) this.savedWorld = { ...this.savedWorld, name };
    }
    await this.refreshSaveEntries();
    return moved;
  }

  /** Keeps what `save` holds as the current save's, for `unsaved`. */
  private rememberSave(save: WorldSave): void {
    this.savedWorld = {
      recipe: structuredClone(save.recipe),
      fingerprint: save.generator.fingerprint,
      name: save.name,
    };
  }

  /** Why the world shown (whose recipe is `recipe`) cannot be saved now, or null. */
  private saveBlocker(recipe = worldRecipeSlice.value): string | null {
    if (!this.savesAvailable) return SAVES_UNAVAILABLE;
    if (recipe === null) return NO_WORLD_TO_SAVE;
    if (this.worldBusy) return WAIT_TO_SAVE;
    if (this.saving) return SAVING;
    return null;
  }

  /** The save file of the world shown as it is now, camera and style included. */
  private currentWorldSave(name: string, fingerprint: string): WorldSave {
    const recipe = worldRecipeSlice.value;
    if (!recipe) throw new Error(NO_WORLD_TO_SAVE);
    return buildSave({
      name,
      recipe: structuredClone(recipe),
      fingerprint,
      view: {
        camera: { lon: this.centerLon, lat: this.centerLat, zoom: this.zoom },
        style: structuredClone(viewStyleSlice.value),
      },
    });
  }

  /** The world's name, which saving needs; the Atlas title asks for it before saving. */
  private nameToSave(): string {
    const name = this.worldName;
    if (name === null) throw new Error(NAME_TO_SAVE);
    return name;
  }

  /** Runs one save at a time: `saving` holds from the press until the file is written. */
  private async writeSave(run: (name: string) => Promise<void>): Promise<void> {
    const blocker = this.saveBlocker();
    if (blocker) throw new Error(blocker);
    const name = this.nameToSave();
    this.saving = true;
    try {
      await run(name);
    } finally {
      this.saving = false;
    }
  }

  /**
   * Saves the world shown under its name: over its save when it has one (which moves to the
   * name's file if the world was renamed since), else as a new save that becomes its save.
   *
   * Only the world's own save is written over. Moved to another file since (renamed in another
   * tab), it is followed there. Deleted, or replaced by another save at its file, a new save is
   * created under the next free slug so the user's save succeeds without clobbering another world.
   */
  async saveWorld(): Promise<void> {
    await this.writeSave(async (name) => {
      const current = worldCurrentSaveSlice.value;
      if (!current) return this.createSave(name);
      const save = this.currentWorldSave(name, await generatorFingerprint());
      const text = serializeSave(save);
      const overwrite = async (link: NonNullable<typeof current>): Promise<void> => {
        const ref = await this.saves.overwrite({ id: link.id, uuid: link.uuid ?? null }, text);
        const now = worldCurrentSaveSlice.value;
        // A load or new world since: that is the world shown now, and keeps its own link.
        if (!now || (now.uuid ? now.uuid !== ref.uuid : now.id !== link.id)) return;
        worldCurrentSaveSlice.set(ref);
        this.rememberSave(save);
        this.versionNotice = null;
      };
      try {
        await overwrite(current);
      } catch (e) {
        if (!(e instanceof NoSuchSaveError) || worldCurrentSaveSlice.value !== current) throw e;
        // Not at its file: re-listing follows it if it moved, and unlinks it if it is gone.
        await this.refreshSaveEntries(true);
        const after = worldCurrentSaveSlice.value;
        const followed =
          after !== null &&
          after !== current &&
          typeof after.uuid === 'string' &&
          (current.uuid === undefined || after.uuid === current.uuid);
        if (followed) {
          try {
            return await overwrite(after);
          } catch (again) {
            if (!(again instanceof NoSuchSaveError) || worldCurrentSaveSlice.value !== after) throw again;
          }
        } else if (after !== null && after !== current) {
          return; // superseded by a load
        }
        // The linked save was deleted or replaced elsewhere: save as a new copy without clobbering.
        await this.createSave(name);
      }
    });
  }

  /**
   * Saves the world shown as a new save under its name (the next free file for it), which becomes
   * its save unless a load was asked for while it was being written.
   */
  async saveWorldCopy(): Promise<void> {
    await this.writeSave((name) => this.createSave(name));
  }

  private async createSave(name: string): Promise<void> {
    const token = this.saveOrder.begin();
    const save = this.currentWorldSave(name, await generatorFingerprint());
    const ref = await this.saves.create(serializeSave(save));
    if (!this.saveOrder.isLatest(token)) return;
    worldCurrentSaveSlice.set(ref);
    this.rememberSave(save);
    this.versionNotice = null;
  }

  /**
   * Opens a save: its settings, recipe, camera and style become the studio's, and its world is
   * rebuilt through the restore path. While the world shown is unfinished the load waits (the
   * latest held request wins). An unreadable save rejects and is shown as the error. Only the
   * latest load applies: an earlier one whose read finishes later is dropped.
   */
  async loadSave(id: string): Promise<void> {
    const token = this.saveOrder.begin();
    let opened: { save: WorldSave; differentGenerator: boolean; versionNotice: boolean };
    let uuid: string | null;
    try {
      const read = await this.saves.read(id);
      if (!read.parsed.ok) throw new Error(read.parsed.message);
      opened = read.parsed;
      uuid = read.uuid;
    } catch (e) {
      if (!this.saveOrder.isLatest(token)) return;
      this.errorMessage = e instanceof Error ? e.message : String(e);
      throw e;
    }
    if (!this.saveOrder.isLatest(token)) return;
    const staged = {
      activeRequestId: this.activePipelineRequestId,
      incompleteRequestId: this.incompleteRequestId,
    };
    if (mustHoldRequest(staged)) {
      this.heldRequest = nextHeld(this.heldRequest, { kind: 'load', id });
      return;
    }
    this.openSave({ id, uuid }, opened.save, opensWithVersionNotice(opened));
  }

  private openSave(ref: SaveRef | null, save: WorldSave, withVersionNotice: boolean): void {
    const settings = settingsForLoad(save.recipe);
    // Every setting world.settings holds, so the Atlas shows what was built and nothing waits.
    this.applySettings(settings);
    worldRecipeSlice.set(structuredClone(save.recipe));
    worldCurrentSaveSlice.set(ref);
    this.setWorldName(save.name);
    if (ref) this.rememberSave(save);
    else this.savedWorld = null;
    const style = save.view?.style;
    if (style) {
      viewStyleSlice.set(structuredClone(style));
      const next = loadStyleWithOverrides(style.activeStyleId);
      if (next) {
        this.activeStyle = next;
        this.renderer?.setStyle(applyTransportTechToStyle(next, settings.transportTech));
      }
    }
    // Without a saved camera the world is fitted to the view, as a new world is.
    this.pendingInitialCamera = save.view?.camera ? { ...save.view.camera } : null;
    this.frameNextWorldAfresh = true;
    this.versionNotice = withVersionNotice ? VERSION_NOTICE : null;
    this.restoreWorld();
  }

  /**
   * Imports an uploaded save file: when OPFS saves are available, stores it as a new save and
   * opens it; otherwise opens the file directly in memory so downloaded files still work without OPFS.
   */
  async importSaveFile(file: File): Promise<{ ok: true } | { ok: false; message: string }> {
    try {
      const text = await file.text();
      const parsed = parseSave(text, await generatorFingerprint());
      if (!parsed.ok) return { ok: false, message: parsed.message };
      if (this.savesAvailable) {
        const { id } = await this.saves.create(text);
        await this.loadSave(id);
      } else {
        this.saveOrder.begin();
        this.openSave(null, parsed.save, opensWithVersionNotice(parsed));
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Downloads a stored save's file as stored, less its identity, which belongs to this browser's
   * copy: uploaded again it becomes a save of its own.
   */
  async downloadSave(id: string): Promise<void> {
    const { text, parsed } = await this.saves.read(id);
    downloadText(parsed.ok ? withSaveIdentity(text, null) : text, saveFileName(parsed.ok ? parsed.save.name : ''));
  }

  /** Downloads the world shown as a save file named `name`, built in memory (no OPFS needed). */
  downloadCurrentWorld(name: string): void {
    const fingerprint = this.runningFingerprint ?? BUILD_GENERATOR_FINGERPRINT;
    downloadText(serializeSave(this.currentWorldSave(name, fingerprint)), saveFileName(name));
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

  /**
   * Starts a new world: a new seed, built now. It is a different world from the one shown, so it
   * has no name and no save yet.
   */
  newWorld(): void {
    this.saveOrder.begin();
    this.randomizeSeed();
    worldNameSlice.set({ name: null });
    worldCurrentSaveSlice.set(null);
    this.savedWorld = null;
    this.regenerate();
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
   * Applies the settings changed since the world was built: a request for the wanted settings,
   * labelled as the width or climate change where only that changed, else a full generate (a
   * rotation too). With nothing waiting it generates the world afresh. The camera stays where it
   * is unless the land itself moves (a new seed, template, format, rotation or width).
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
    }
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
      this.heldRequest = nextHeld(this.heldRequest, { kind: 'pipeline', req, record });
      return;
    }
    if (record) {
      worldRecipeSlice.set(
        recordPipelineRequest(worldRecipeSlice.value, req, worldSettingsOf(this)),
      );
      this.builtSettings = worldSettingsOf(this);
      this.lastRunWasReplay = false;
      this.frameNextWorldAfresh = false;
      this.versionNotice = versionNoticeAfter(this.versionNotice, req.type);
      this.syncRendererTransportLayers();
    }
    // A fresh worker builds the world from the request's settings, as any worker does.
    if (this.worker.crashed && !this.worker.restartIfCrashed()) {
      this.failStillCrashed();
      return;
    }
    this.preparePipelineTransition();
    const requestId = this.nextRequestId++;
    // A world to be shown is kept by the worker under its recipe, for the next time the studio opens.
    const recipeNow = worldRecipeSlice.value;
    const key = keptWorldKey(req, recipeNow);
    const full = { ...req, requestId, ...(key === undefined ? {} : { cacheKey: key }) } as Extract<WorkerRequest, { type: WorkerGenerationMode }>;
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

  /** Re-runs the failed run (after an error). */
  retryGeneration(): void {
    // A crashed worker lost its world: rebuild the recorded one (restoreWorld restarts the worker).
    if (this.worker.crashed) {
      this.restoreWorld();
      return;
    }
    const plan = retryPlan(this.lastRunWasReplay, this.lastPipelineRequest);
    if (plan === 'restore') this.restoreWorld();
    else if (plan === 'generate') this.generate();
    else this.postPipeline(plan.req, false);
  }

  /**
   * A restart left the worker crashed: nothing can run, so the studio shows the failure with
   * Retry instead of a run that never finishes.
   */
  private failStillCrashed(): void {
    const message = this.lastCrashMessage ?? 'The world worker could not start.';
    this.progress = crashProgress(this.progress, message, () => this.idleCrashProgress());
    this.isGenerating = false;
    this.errorMessage = message;
  }

  /** The run a crash while idle is shown as (then failed), so the overlay offers Retry. */
  private idleCrashProgress(): ProgressState {
    const { weights, hasHistory } = weightsFromTimings(perfStageTimingsSlice.value, cellBucket(this.targetCellCount));
    return startProgress(this.activePipelineRequestId, 'generate', weights, performance.now(), hasHistory);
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
    this.ensureLandUseOverlayLoaded();
    if (this.renderer) {
      // Keep previous world tiles visible as seamless placeholders while fresh railway tiles stream in.
      this.hasStalePlaceholderTiles = true;
      this.renderer.invalidateTilesKeepVisuals();
      this.renderer.uploadGlyphAtlas(summary.glyphAtlas);
      this.renderer.renderFrame(performance.now());
    }
    this.inspectAt(this.cursorLon, this.cursorLat);
    this.maybeFinishFirstTiles();
    const held = this.heldRequest;
    this.heldRequest = null;
    if (held?.kind === 'pipeline') this.postPipeline(held.req, held.record);
    else if (held?.kind === 'load') this.loadSave(held.id).catch(() => {});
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
      this.ensureLandUseOverlayLoaded();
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
    if (
      isOverlayChecked(this.activeStyle, 'cells') &&
      this.cellsOverlayRequestedWorldSeq !== this.worldSeq
    ) {
      this.cellsOverlayRequestedWorldSeq = this.worldSeq;
      this.post({
        type: 'enableCellsOverlay',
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

  /**
   * Lazily triggers Land Use & Rural Sites overlay compilation & cached-tile patching only when
   * enabled (or persisted ON). Cold loads pay 0 ms when off.
   */
  private ensureLandUseOverlayLoaded(): void {
    if (!this.summary || !this.renderer) return;
    if (!isOverlayChecked(this.activeStyle, 'land-use')) return;
    if (this.landUseOverlayRequestedWorldSeq === this.worldSeq) return;
    this.landUseOverlayRequestedWorldSeq = this.worldSeq;
    this.post({
      type: 'enableLandUseOverlay',
      epoch: this.tileEpoch,
      coords: this.collectOrderedCachedCoords(),
    });
  }

  toggleOverlay(overlayId: string, visible: boolean): void {
    const mutatedLayerIds = applyOverlayVisibility(this.activeStyle, overlayId, visible);
    recordLayerVisibility(this.activeStyle, mutatedLayerIds);
    if (
      visible &&
      (overlayId === 'religions' ||
        overlayId === 'volcanoes' ||
        overlayId === 'seismic-zones' ||
        overlayId === 'cells')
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
    if (overlayId === 'land-use' && visible) {
      this.ensureLandUseOverlayLoaded();
    }
    if (this.renderer && mutatedLayerIds.length > 0) {
      for (const lid of mutatedLayerIds) {
        const layer = this.activeStyle.layers.find((l) => l.id === lid);
        if (layer) {
          this.renderer.setLayerVisibility(
            lid,
            effectiveLayerVisibility(lid, layer.visible !== false, this.builtTransportTech),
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
        layerId === 'fault-lines' ||
        layerId === 'cells')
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
    if (layerId === 'land-use' && visible) {
      this.ensureLandUseOverlayLoaded();
    }
    if (this.renderer) {
      this.renderer.setLayerVisibility(
        layerId,
        effectiveLayerVisibility(layerId, visible, this.builtTransportTech),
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
  inspectPlace(
    lon: number,
    lat: number,
    feature: MapA11yFeature | null = null,
    opts?: { forcedVolcanoId?: number | null; forcedNaturalLandmarkId?: string | null },
  ): void {
    if (!this.summary) return;
    const requestId = this.nextRequestId++;
    this.inspectRequest = {
      requestId,
      lon,
      lat,
      feature,
      forcedVolcanoId: opts?.forcedVolcanoId ?? null,
      forcedNaturalLandmarkId: opts?.forcedNaturalLandmarkId ?? null,
    };
    // Never the place before under the new place's name: closed until the new place is looked up.
    if (this.inspected && (this.inspected.lon !== lon || this.inspected.lat !== lat)) this.inspected = null;
    this.post({ type: 'hitTest', requestId, lon, lat, zoom: this.zoom });
  }

  private pendingCityItem: { settlementId: number; item: CityItemRef } | null = null;

  /** Opens the inspector directly on a realm, province, or municipality without leaving macro/regional context. */
  inspectTerritory(kind: 'realm' | 'province' | 'municipality', id: number): void {
    const summary = this.summary;
    if (!summary) return;
    const key = kind === 'realm' ? `polity:${id}` : `${kind}:${id}`;
    const geo = summary.territoryGeography?.[key];
    const polityGeo = kind === 'realm' ? summary.polityGeo?.[id] : undefined;
    let lon =
      geo?.anchorLon ??
      polityGeo?.anchorLon ??
      (summary.meta.bounds.minLon + summary.meta.bounds.maxLon) * 0.5;
    let lat =
      geo?.anchorLat ??
      polityGeo?.anchorLat ??
      (summary.meta.bounds.minLat + summary.meta.bounds.maxLat) * 0.5;
    const bounds = geo?.bounds ?? polityGeo?.bounds ?? summary.meta.bounds;

    if (!geo && !polityGeo) {
      const seatId =
        kind === 'realm'
          ? summary.polities.find((p) => p.id === id)?.capitalSettlementId
          : kind === 'province'
            ? summary.provinces.find((p) => p.id === id)?.seatSettlementId
            : summary.municipalities.find((m) => m.id === id)?.seatSettlementId;
      const seat = seatId !== undefined ? summary.settlements.find((s) => s.id === seatId) : undefined;
      if (seat) {
        lon = seat.lon;
        lat = seat.lat;
      }
    }

    if (this.renderer) {
      const cam = this.renderer.camera;
      const [sx, sy] = cam.lonLatToScreen(lon, lat);
      const offScreen =
        !Number.isFinite(sx) ||
        !Number.isFinite(sy) ||
        sx < 40 ||
        sx > cam.widthPx - 40 ||
        sy < 40 ||
        sy > cam.heightPx - 40;
      const tooDeep =
        (kind === 'realm' && this.zoom >= 9) ||
        (kind === 'province' && this.zoom >= 11) ||
        (kind === 'municipality' && this.zoom >= STREET_A11Y_MIN_ZOOM);
      if (offScreen || tooDeep) {
        cam.fitBoundsInInsets(bounds, this.computeVisibleInsets());
        this.syncCameraFromRenderer();
        if (this.zoom < STREET_A11Y_MIN_ZOOM) {
          this.activeStreetSettlementId = null;
          this.pendingEnterSettlementId = null;
          this.pendingFocusFeatureId = null;
        }
        this.saveCamera();
        this.requestRender();
      }
    }

    this.inspectRequest = null;
    this.inspected = { lon, lat, hit: null, feature: null, territory: { kind, id } };
  }

  /** Centers/zooms onto a settlement at regional/city scale and opens the Settlement inspector on it. */
  goToSettlement(settlementId: number): void {
    const summary = this.summary;
    if (!summary) return;
    const s = summary.settlements.find((st) => st.id === settlementId);
    if (!s) return;

    const polity =
      s.polityId !== null ? summary.polities.find((p) => p.id === s.polityId) : undefined;
    const tierLabel = formatTierLabel(s.administrativeTier);
    const realmName = polity?.name ?? null;
    const cityFeature: MapA11yFeature = {
      kind: 'city',
      id: `city-${s.id}`,
      settlementId: s.id,
      polityId: polity?.id ?? null,
      name: s.name,
      realmName,
      tierLabel,
      population: s.population,
      lon: s.lon,
      lat: s.lat,
      subtitle: realmName ? `${tierLabel} · ${realmName}` : `${tierLabel} · Unclaimed`,
      description: `${tierLabel}, population ${s.population.toLocaleString('en-US')}.`,
    };

    if (this.renderer) {
      const cam = this.renderer.camera;
      const [sx, sy] = cam.lonLatToScreen(s.lon, s.lat);
      const offScreen =
        !Number.isFinite(sx) ||
        !Number.isFinite(sy) ||
        sx < 40 ||
        sx > cam.widthPx - 40 ||
        sy < 40 ||
        sy > cam.heightPx - 40;
      const targetZoom =
        this.zoom >= STREET_A11Y_MIN_ZOOM
          ? 12.5
          : Math.max(this.zoom, s.administrativeTier === 'capital' ? 6 : 8);
      if (offScreen || Math.abs(targetZoom - this.zoom) >= 0.25) {
        cam.centerAtInInsets(s.lon, clampLat(s.lat), this.computeVisibleInsets(), targetZoom);
        this.syncCameraFromRenderer();
        if (this.zoom < STREET_A11Y_MIN_ZOOM) {
          this.activeStreetSettlementId = null;
          this.pendingEnterSettlementId = null;
          this.pendingFocusFeatureId = null;
        }
        this.saveCamera();
        this.requestRender();
      }
    }

    this.inspectPlace(s.lon, s.lat, cityFeature);
  }

  private centerAtRegionalPoint(lon: number, lat: number, minZoom: number = 6.5): void {
    if (!this.renderer) return;
    const cam = this.renderer.camera;
    const [sx, sy] = cam.lonLatToScreen(lon, lat);
    const offScreen =
      !Number.isFinite(sx) ||
      !Number.isFinite(sy) ||
      sx < 40 ||
      sx > cam.widthPx - 40 ||
      sy < 40 ||
      sy > cam.heightPx - 40;
    const targetZoom =
      this.zoom >= STREET_A11Y_MIN_ZOOM
        ? 10.5
        : Math.max(this.zoom, minZoom);
    if (offScreen || Math.abs(targetZoom - this.zoom) >= 0.25) {
      cam.centerAtInInsets(lon, clampLat(lat), this.computeVisibleInsets(), targetZoom);
      this.syncCameraFromRenderer();
      if (this.zoom < STREET_A11Y_MIN_ZOOM) {
        this.activeStreetSettlementId = null;
        this.pendingEnterSettlementId = null;
        this.pendingFocusFeatureId = null;
      }
      this.saveCamera();
      this.requestRender();
    }
  }

  /** Centers/zooms onto a volcano at regional scale and opens the Volcano inspector on it. */
  goToVolcano(volcanoId: number): void {
    const v = this.summary?.volcanoes.find((volc) => volc.id === volcanoId);
    if (!v) return;
    this.centerAtRegionalPoint(v.lon, v.lat);
    this.inspectPlace(v.lon, v.lat, null, { forcedVolcanoId: v.id });
  }

  /** Centers/zooms onto a named lake, peak, or forest and opens its inspector card. */
  goToNaturalLandmark(landmarkId: string): void {
    const nl = this.summary?.naturalLandmarks?.find((item) => item.id === landmarkId);
    if (!nl) return;
    if (nl.bounds && this.renderer) {
      const cam = this.renderer.camera;
      const insets = this.computeVisibleInsets();
      cam.fitBoundsInInsets(nl.bounds, insets);
      if (cam.zoom < 4.5 || cam.zoom > 8.0) {
        const clampedZoom = Math.min(8.0, Math.max(4.5, cam.zoom));
        cam.centerAtInInsets(nl.lon, clampLat(nl.lat), insets, clampedZoom);
      }
      this.syncCameraFromRenderer();
      if (this.zoom < STREET_A11Y_MIN_ZOOM) {
        this.activeStreetSettlementId = null;
        this.pendingEnterSettlementId = null;
        this.pendingFocusFeatureId = null;
      }
      this.saveCamera();
      this.requestRender();
    } else {
      this.centerAtRegionalPoint(nl.lon, nl.lat);
    }
    this.inspectPlace(nl.lon, nl.lat, null, { forcedNaturalLandmarkId: nl.id });
  }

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
    const radiusM = this.summary.meta.planetRadiusMeters;
    const worldPx = 512 * Math.pow(2, cam.zoom);
    for (const s of this.summary.settlements) {
      const [sx, sy] = cam.lonLatToScreen(s.lon, s.lat);
      const cosLat = Math.max(0.1, Math.cos((s.lat * Math.PI) / 180));
      const pxPerMeter = worldPx / (2 * Math.PI * radiusM * cosLat);
      // Include large cities whose outer wards/landmarks extend into the viewport even when the center is off-screen
      const margin = Math.max(120, Math.min(4000, 2200 * pxPerMeter));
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
        const minZoomByKind = { city: 15, 'rural-site': 14.5, ward: 16.5, landmark: 17.5 } as const;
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

    if (feature.kind === 'realm' || feature.kind === 'rural-site') {
      if (this.zoom < STREET_A11Y_MIN_ZOOM || feature.kind === 'rural-site') {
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
    this.awaitingFirstPaint = false;
    this.clearFirstTilesTimer();
    this.lastCrashMessage = message;
    // A crash while idle still offers Retry: the world shown is gone with the worker.
    this.progress = crashProgress(this.progress, message, () => this.idleCrashProgress());
    this.isGenerating = false;
    // A world being finished is lost with the worker: the studio is free to build one again.
    this.incompleteRequestId = null;
    this.heldRequest = null;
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
    this.cellsOverlayRequestedWorldSeq = 0;
    this.landUseOverlayRequestedWorldSeq = 0;
    this.errorMessage = message;
  }

  private pipelineRouting() {
    return {
      activeRequestId: this.activePipelineRequestId,
      incompleteRequestId: this.incompleteRequestId,
      isGenerating: this.isGenerating,
    };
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
      const route = routePipelineReply(msg, this.pipelineRouting());
      if (route === 'ignore') return;
      if (this.progress && msg.requestId === this.activePipelineRequestId) {
        this.clearFirstTilesTimer();
        this.progress = failProgress(this.progress, msg.message);
      }
      this.isGenerating = false;
      // Finishing the world shown failed: it stays as shown, and the studio is free again.
      if (route === 'failIncomplete') {
        this.incompleteRequestId = null;
        this.heldRequest = null;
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

    if (msg.type === 'generated') {
      if (routePipelineReply(msg, this.pipelineRouting()) === 'ignore') return;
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
        this.syncRendererTransportLayers();
        this.renderer.clearTiles();
        this.renderer.setPlanetRadiusMeters(msg.summary.meta.planetRadiusMeters);
        this.renderer.uploadGlyphAtlas(msg.summary.glyphAtlas);

        const isNonDestructiveReframe =
          (msg.mode === 'rescale' || msg.mode === 'recomputeClimate') &&
          prevBounds !== null &&
          !this.frameNextWorldAfresh;
        this.frameNextWorldAfresh = false;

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
        this.ensureLandUseOverlayLoaded();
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
        const { lon, lat, feature, forcedVolcanoId, forcedNaturalLandmarkId } = this.inspectRequest;
        this.inspectRequest = null;
        this.inspected = {
          lon,
          lat,
          hit: msg.result,
          feature,
          territory: null,
          forcedVolcanoId: forcedVolcanoId ?? null,
          forcedNaturalLandmarkId: forcedNaturalLandmarkId ?? null,
        };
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
