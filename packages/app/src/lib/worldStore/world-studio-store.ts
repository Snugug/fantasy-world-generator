// `WorldStudioStore`, `worldStudioStoreSaveCamera`, `worldStudioStoreComputeVisibleInsets`, `worldStudioStoreReplayRecipe`, `worldStudioStoreRenameSave`, `worldStudioStoreRememberSave` and what goes with them.
import type { WorkerRequest, WorkerResponse } from '../../worker/protocol.js';
import type { CityA11yCacheEntry, CityItemRef, MapA11yFeature } from '../map-a11y/model.js';
import { builtSettingsOf } from '../persistence/recipe.js';
import { replaySteps } from '../persistence/replay.js';
import { viewCameraSlice, viewStyleSlice, worldCurrentSaveSlice, type WorldRecipe, worldRecipeSlice } from '../persistence/slices/index.js';
import { buildSave, serializeSave, type WorldSave } from '../saves/format.js';
import { generatorFingerprint } from '../saves/generator-version.js';
import type { SaveRef } from '../saves/opfs-store.js';
import { NAME_TO_SAVE, NO_WORLD_TO_SAVE, SAVES_UNAVAILABLE, SAVING, WAIT_TO_SAVE } from './studio-save-store.js';
import { WorldStudioStoreActions2 } from './world-studio-store-actions2.js';
import {
  worldStudioStoreActivateMapFeature,
  worldStudioStoreCompleteCityEntry,
  worldStudioStoreEnsureVisibleCityA11y,
  worldStudioStoreFocusMapFeature,
  worldStudioStoreRemapCameraAcrossBounds,
  worldStudioStoreRestoreCameraView,
  worldStudioStoreScheduleTileRender,
  worldStudioStoreStepBackFromMapView,
} from './world-studio-store-activate-map-feature.js';
import { worldStudioStoreGoToCityItem } from './world-studio-store-ensure-religions-overlay-loaded.js';
import { worldStudioStoreHandleWorkerCrash } from './world-studio-store-handle-worker-crash.js';
import { worldStudioStoreHandleWorkerMessage } from './world-studio-store-handle-worker-message.js';
import {
  worldStudioStoreDispatchHitTest,
  worldStudioStoreEnsureCityA11y,
  worldStudioStoreInspectPlace,
  worldStudioStoreRequestRender,
} from './world-studio-store-invalidate-settlement-geometry.js';
import {
  worldStudioStoreClearFocusedFeature,
  worldStudioStoreCommitFocusedFeature2,
  worldStudioStoreConsumePendingFocusFeatureId,
  worldStudioStoreConsumeSuppressFocusCenter,
  worldStudioStorePanByKeyboard,
  worldStudioStorePipelineRouting,
  worldStudioStoreResetViewByKeyboard,
  worldStudioStoreZoomByKeyboard,
} from './world-studio-store-refresh-save-entries.svelte.js';
import type { GeoBounds } from '@fantasy-maps/core';
import type { MapRenderer, ViewportInsets } from '@fantasy-maps/renderer';

export class WorldStudioStore extends WorldStudioStoreActions2 {
  /** Opens the inspector on the place at `lon`, `lat` (once the worker has looked it up). */
  inspectPlace(this: WorldStudioStore, lon: number, lat: number, feature: MapA11yFeature | null = null): void {
    return worldStudioStoreInspectPlace(this, lon, lat, feature);
  }

  /**
   * Zooms to a ward or an institution of a town and opens the inspector on it (the inspector's ward
   * and institution buttons). The town's street-level details are fetched first where they are not
   * loaded yet. Keyboard focus follows to the item on the map.
   */
  goToCityItem(this: WorldStudioStore, settlementId: number, item: CityItemRef): void {
    return worldStudioStoreGoToCityItem(this, settlementId, item);
  }

  closeInspector(this: WorldStudioStore): void {
    this.inspectRequest = null;
    this.inspected = null;
  }

  dispatchHitTest(this: WorldStudioStore, lon: number, lat: number): void {
    return worldStudioStoreDispatchHitTest(this, lon, lat);
  }

  /** Registers an external paint scheduler (such as canvas.requestPaint in HTML-in-Canvas mode). */
  setRenderScheduler(this: WorldStudioStore, fn: (() => void) | null): void {
    this.renderScheduler = fn;
  }

  requestRender(this: WorldStudioStore): void {
    return worldStudioStoreRequestRender(this);
  }

  /** Coalesces rapid parallel tile arrivals into one WebGL frame per display refresh. */
  scheduleTileRender(this: WorldStudioStore, flushNow: boolean = false): void {
    return worldStudioStoreScheduleTileRender(this, flushNow);
  }

  /** Returns the reactive street-level accessibility cache keyed by settlement ID. */
  getCityA11yMap(this: WorldStudioStore): ReadonlyMap<number, CityA11yCacheEntry> {
    void this.cityA11yVersion;
    return this.cityA11yCache;
  }

  /** Returns cached street-level accessibility details for a single settlement, if loaded. */
  getCityA11y(this: WorldStudioStore, settlementId: number): CityA11yCacheEntry | undefined {
    void this.cityA11yVersion;
    return this.cityA11yCache.get(settlementId);
  }

  /** Requests street-level ward and landmark metadata for a settlement when not cached or in flight. */
  ensureCityA11y(this: WorldStudioStore, settlementId: number): void {
    return worldStudioStoreEnsureCityA11y(this, settlementId);
  }

  /** Prefetches street-level accessibility details for settlements visible near the viewport at street zoom. */
  ensureVisibleCityA11y(this: WorldStudioStore): void {
    return worldStudioStoreEnsureVisibleCityA11y(this);
  }

  commitFocusedFeature(this: WorldStudioStore, 
    feature: MapA11yFeature,
    lon: number,
    lat: number,
    announcement: string | null,
  ): void {
    return worldStudioStoreCommitFocusedFeature2(this, feature, lon, lat, announcement);
  }

  /** Restores a saved camera viewport position and zoom (e.g., when cancelling location search). */
  restoreCameraView(this: WorldStudioStore, lon: number, lat: number, zoom: number): void {
    return worldStudioStoreRestoreCameraView(this, lon, lat, zoom);
  }

  /** Centers the map on a semantic feature without changing zoom and updates focus/inspector state. */
  focusMapFeature(this: WorldStudioStore, feature: MapA11yFeature, options: { announce?: boolean } = {}): void {
    return worldStudioStoreFocusMapFeature(this, feature, options);
  }

  completeCityEntry(this: WorldStudioStore, settlementId: number, settlementName: string): void {
    return worldStudioStoreCompleteCityEntry(this, settlementId, settlementName);
  }

  /** Consumes any pending camera-centering suppression for a programmatically restored feature focus. */
  consumeSuppressFocusCenter(this: WorldStudioStore, featureId: string): boolean {
    return worldStudioStoreConsumeSuppressFocusCenter(this, featureId);
  }

  /** Consumes and returns the pending feature ID to focus once street-level controls mount. */
  consumePendingFocusFeatureId(this: WorldStudioStore): string | null {
    return worldStudioStoreConsumePendingFocusFeatureId(this);
  }

  /** Frames a realm or zooms into a city, ward, or landmark when activated via click or Enter. */
  activateMapFeature(this: WorldStudioStore, feature: MapA11yFeature): void {
    return worldStudioStoreActivateMapFeature(this, feature);
  }

  /** Steps back out of the current map drill-down or clears focus, returning the target feature ID to focus. */
  stepBackFromMapView(this: WorldStudioStore): { focusFeatureId: string | null } | null {
    return worldStudioStoreStepBackFromMapView(this);
  }

  /** Clears the active map feature focus badge and schedules a repaint. */
  clearFocusedFeature(this: WorldStudioStore): void {
    return worldStudioStoreClearFocusedFeature(this);
  }

  /** Pans the viewport via keyboard controls, inspects the new center, and announces the direction. */
  panByKeyboard(this: WorldStudioStore, dxPx: number, dyPx: number, directionLabel: string): void {
    return worldStudioStorePanByKeyboard(this, dxPx, dyPx, directionLabel);
  }

  /** Zooms the viewport around the center of the visible inset area and announces the zoom level. */
  zoomByKeyboard(this: WorldStudioStore, deltaZoom: number): void {
    return worldStudioStoreZoomByKeyboard(this, deltaZoom);
  }

  /** Resets the viewport to frame the full world bounds within visible insets. */
  resetViewByKeyboard(this: WorldStudioStore): void {
    return worldStudioStoreResetViewByKeyboard(this);
  }

  remapCameraAcrossBounds(this: WorldStudioStore, oldBounds: GeoBounds, newBounds: GeoBounds): void {
    return worldStudioStoreRemapCameraAcrossBounds(this, oldBounds, newBounds);
  }

  getRenderer(this: WorldStudioStore): MapRenderer | null {
    return this.renderer;
  }

  post(this: WorldStudioStore, req: WorkerRequest): void {
    this.worker.post(req);
  }

  /** The worker died mid-request: show the error state (Retry restarts it) instead of hanging. */
  handleWorkerCrash(this: WorldStudioStore, message: string): void {
    return worldStudioStoreHandleWorkerCrash(this, message);
  }

  pipelineRouting(this: WorldStudioStore) {
    return worldStudioStorePipelineRouting(this);
  }

  handleWorkerMessage(this: WorldStudioStore, msg: WorkerResponse): void {
    return worldStudioStoreHandleWorkerMessage(this, msg);
  }
}

/** Saves the on-screen camera against the world it belongs to. */
export function worldStudioStoreSaveCamera(self: WorldStudioStore): void {
  if (self.renderedFingerprint === null || self.isGenerating) return;
  viewCameraSlice.set({
    lon: self.centerLon,
    lat: self.centerLat,
    zoom: self.zoom,
    worldFingerprint: self.renderedFingerprint,
  });
}

/** `WorldStudioStore.computeVisibleInsets`. */
export function worldStudioStoreComputeVisibleInsets(self: WorldStudioStore): ViewportInsets {
  if (self.viewportWidth < 768) {
    return { top: 56, right: 16, bottom: 136, left: 16 };
  }
  return {
    top: 24,
    right: self.layersExpanded ? 356 : 28,
    bottom: self.atlasExpanded ? 56 : 140,
    left: self.atlasExpanded ? 380 : 28,
  };
}

/** Rebuilds the saved world from its recipe: one generate of the settings it was built with. */
export function worldStudioStoreReplayRecipe(self: WorldStudioStore): void {
  const recipe = worldRecipeSlice.value;
  const built = builtSettingsOf(recipe);
  if (!recipe || !built) {
    self.generate();
    return;
  }
  const [step] = replaySteps(recipe);
  self.lastRunWasReplay = true;
  // The world shown is kept by the worker under the recipe (postPipeline adds its cacheKey).
  self.postPipeline(step, false);
  self.builtSettings = built;
}

/**
 * Renames the save `ref`, which moves to its new name's file; the world it is the save of takes
 * the name. A save deleted or replaced since `ref` was listed is refused, never renamed.
 */
export async function worldStudioStoreRenameSave(self: WorldStudioStore, ref: SaveRef, name: string): Promise<SaveRef> {
  const moved = await self.saves.rename(ref, name);
  const link = worldCurrentSaveSlice.value;
  // The re-list this rename triggers may already have followed the save to its new file.
  if (link && (link.uuid ? link.uuid === moved.uuid : link.id === ref.id)) {
    worldCurrentSaveSlice.set(moved);
    self.setWorldName(name);
    if (self.savedWorld) self.savedWorld = { ...self.savedWorld, name };
  }
  await self.refreshSaveEntries();
  return moved;
}

/** Keeps what `save` holds as the current save's, for `unsaved`. */
export function worldStudioStoreRememberSave(self: WorldStudioStore, save: WorldSave): void {
  self.savedWorld = {
    recipe: structuredClone(save.recipe),
    fingerprint: save.generator.fingerprint,
    name: save.name,
  };
}

/** Why the world shown (whose recipe is `recipe`) cannot be saved now, or null. */
export function worldStudioStoreSaveBlocker(self: WorldStudioStore, recipe: WorldRecipe | null): string | null {
  if (!self.savesAvailable) return SAVES_UNAVAILABLE;
  if (recipe === null) return NO_WORLD_TO_SAVE;
  if (self.worldBusy) return WAIT_TO_SAVE;
  if (self.saving) return SAVING;
  return null;
}

/** The save file of the world shown as it is now, camera and style included. */
export function worldStudioStoreCurrentWorldSave(self: WorldStudioStore, name: string, fingerprint: string): WorldSave {
  const recipe = worldRecipeSlice.value;
  if (!recipe) throw new Error(NO_WORLD_TO_SAVE);
  return buildSave({
    name,
    recipe: structuredClone(recipe),
    fingerprint,
    view: {
      camera: { lon: self.centerLon, lat: self.centerLat, zoom: self.zoom },
      style: structuredClone(viewStyleSlice.value),
    },
  });
}

/** The world's name, which saving needs; the Atlas title asks for it before saving. */
export function worldStudioStoreNameToSave(self: WorldStudioStore): string {
  const name = self.worldName;
  if (name === null) throw new Error(NAME_TO_SAVE);
  return name;
}

/** Runs one save at a time: `saving` holds from the press until the file is written. */
export async function worldStudioStoreWriteSave(self: WorldStudioStore, run: (name: string) => Promise<void>): Promise<void> {
  const blocker = self.saveBlocker();
  if (blocker) throw new Error(blocker);
  const name = self.nameToSave();
  self.saving = true;
  try {
    await run(name);
  } finally {
    self.saving = false;
  }
}

/** `WorldStudioStore.createSave`. */
export async function worldStudioStoreCreateSave(self: WorldStudioStore, name: string): Promise<void> {
  const token = self.saveOrder.begin();
  const save = self.currentWorldSave(name, await generatorFingerprint());
  const ref = await self.saves.create(serializeSave(save));
  if (!self.saveOrder.isLatest(token)) return;
  worldCurrentSaveSlice.set(ref);
  self.rememberSave(save);
  self.versionNotice = null;
}

/** `WorldStudioStore.syncCameraFromRenderer`. */
export function worldStudioStoreSyncCameraFromRenderer(self: WorldStudioStore): void {
  if (!self.renderer) return;
  self.centerLon = self.renderer.camera.centerLon;
  self.centerLat = self.renderer.camera.centerLat;
  self.zoom = self.renderer.camera.zoom;
  self.viewportWidth = self.renderer.camera.widthPx;
  self.viewportHeight = self.renderer.camera.heightPx;
}
