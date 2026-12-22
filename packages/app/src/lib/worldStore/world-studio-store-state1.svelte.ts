// `WorldStudioStoreState1`.
import type { WorldSummary } from '../../worker/protocol.js';
import type { ProgressState } from '../loading-progress.js';
import type { MapA11yFeature } from '../map-a11y/model.js';
import { pendingRequestFor } from '../persistence/recipe.js';
import {
  type AtlasTab,
  worldCurrentSaveSlice,
  worldNameSlice,
  type WorldRecipe,
  worldRecipeSlice,
  type WorldSettings,
} from '../persistence/slices/index.js';
import { worldSettingsOf } from '../persistence/studio-session.svelte.js';
import { reactiveSlice } from '../persistence/svelte.svelte.js';
import type { SaveEntry, SaveStore } from '../saves/opfs-store.js';
import { CallOrder, hasUnsavedChanges } from '../saves/studio-saves.js';
import {
  DEFAULT_TRAVEL_SPEEDS_KMH,
  type DistanceUnit,
  pickCanvasInspectableSettlement,
  type ScreenCameraSnapshot,
  type ScreenRect,
  projectLonLatToScreen,
  styleUsesTimeUniform,
  type TemperatureUnit,
  type TravelSpeedsKmh,
} from '../studioHelpers.js';
import type { WorkerHost } from '../worker-host.js';
import { type InspectedTerritory, type MapViewReturnEntry, studioSaveStore } from './studio-save-store.js';
import type { WorldStudioStore } from './world-studio-store.js';
import {
  CLIMATE_BAND_PRESETS,
  type ClimateBandId,
  DEFAULT_TARGET_CELL_COUNT,
  DEFAULT_TRANSPORT_TECH,
  DEFAULT_WORLD_TONE,
  getDefaultMapWidthKmForTemplate,
  type LandmassTemplate,
  MAP_ASPECT_PRESETS,
  type MapFormatId,
  type MapOrientation,
  resolveAspectId,
  type SettlementCountParam,
  type TransportTechParams,
  type WorldTone,
} from '@fantasy-maps/core';
import { CLEAN_ATLAS_STYLE, type MapStyleSpec } from '../map-style/index.js';
import type { HitTestResult } from '../renderer/hit-types.js';
import type { StudioRendererClient } from '../renderer/studio-renderer-client.js';

/** The state of `WorldStudioStore` (1 of 2): its fields, as they were declared. */
export class WorldStudioStoreState1 {
  /** This object as the whole `WorldStudioStore` it is (a field's set-up may reach a method declared further down the chain). */
  protected get self(): WorldStudioStore {
    return this as unknown as WorldStudioStore;
  }

  readonly aspectPresets = MAP_ASPECT_PRESETS;

  readonly climatePresets = CLIMATE_BAND_PRESETS;

  isGenerating = $state(false);

  errorMessage = $state<string | null>(null);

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

  landmassLocked = $state(false);

  landmassOrientation = $state<MapOrientation>('landscape');

  flipHorizontal = $state(false);

  flipVertical = $state(false);

  aspectPreset = $derived(resolveAspectId(this.formatId, this.orientation));

  mapWidthKm = $state(getDefaultMapWidthKmForTemplate('continents'));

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

  summary = $state.raw<WorldSummary | null>(null);

  activeStyle = $state<MapStyleSpec>(structuredClone(CLEAN_ATLAS_STYLE));

  hoveredHit = $state.raw<HitTestResult | null>(null);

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

  inspectRequest = $state.raw<{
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
    this.builtSettings !== null && pendingRequestFor(this.builtSettings, worldSettingsOf(this.self)) !== null,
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
  runningFingerprint = $state<string | null>(null);

  /** What the current save holds, kept when it is loaded or written (never re-read per change). */
  savedWorld = $state.raw<{ recipe: WorldRecipe; fingerprint: string; name: string } | null>(null);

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
  saveBlockedReason = $derived(this.self.saveBlocker(this.recipeView.current));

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
  readonly saveOrder = new CallOrder();

  /** The next world shown is a loaded save: framed afresh, never remapped from the one before. */
  frameNextWorldAfresh = false;

  /** Where the open inspector covers the map, in canvas pixels; null while it is closed. */
  inspectorRect = $state.raw<ScreenRect | null>(null);

  /** The settlement, capitals first, drawn where a click on the map reaches it. */
  inspectableCapital = $derived.by(() => {
    if (!this.summary || this.summary.settlements.length === 0) return null;
    const safeLeft = this.atlasExpanded ? 368 : 28;
    const panels = this.inspectorRect ? [this.inspectorRect] : [];
    return pickCanvasInspectableSettlement(this.summary.settlements, this.screenCamera, safeLeft, panels);
  });

  /** Where `inspectableCapital`'s marker is on screen. */
  inspectableCapitalScreen = $derived.by((): [number, number] | null => {
    const target = this.inspectableCapital;
    return target ? projectLonLatToScreen(target.lon, target.lat, this.screenCamera) : null;
  });

  get screenCamera(): ScreenCameraSnapshot {
    return {
      centerLon: this.centerLon,
      centerLat: this.centerLat,
      zoom: this.zoom,
      widthPx: this.viewportWidth,
      heightPx: this.viewportHeight,
    };
  }

  worker!: WorkerHost;

  renderer: StudioRendererClient | null = null;

  nextRequestId = 1;
}
