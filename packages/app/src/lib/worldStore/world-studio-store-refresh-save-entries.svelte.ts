// `worldStudioStoreConsumeSuppressFocusCenter`, `worldStudioStoreConsumePendingFocusFeatureId`, `worldStudioStoreClearFocusedFeature`, `worldStudioStorePanByKeyboard`, `worldStudioStoreZoomByKeyboard` and what goes with them.
import { cellBucket, startProgress, weightsFromTimings } from '../loading-progress.js';
import { resolveInitialCamera } from '../persistence/camera-restore.js';
import { builtSettingsOf, generateRequestFor, generationKey } from '../persistence/recipe.js';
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
  type WorldSettings,
  worldSettingsSlice,
} from '../persistence/slices/index.js';
import { loadStyleWithOverrides } from '../persistence/studio-session.svelte.js';
import { generatorFingerprint } from '../saves/generator-version.js';
import type { SaveEntry } from '../saves/opfs-store.js';
import { linkedSave, worldNameOnStart } from '../saves/studio-saves.js';
import { applyTransportTechToStyle } from '../studioHelpers.js';
import type { WorkerRequest } from '../../worker/protocol.js';
import type { MapStyleSpec } from '../map-style/index.js';
import { StudioRendererClient } from '../renderer/studio-renderer-client.js';
import type { WorldStudioStore } from './world-studio-store.js';

/** Consumes any pending camera-centering suppression for a programmatically restored feature focus. */
export function worldStudioStoreConsumeSuppressFocusCenter(self: WorldStudioStore, featureId: string): boolean {
  const match =
    self.suppressNextFocusCenterId !== null && self.suppressNextFocusCenterId === featureId;
  self.suppressNextFocusCenterId = null;
  return match;
}

/** Consumes and returns the pending feature ID to focus once street-level controls mount. */
export function worldStudioStoreConsumePendingFocusFeatureId(self: WorldStudioStore): string | null {
  const next = self.pendingFocusFeatureId;
  self.pendingFocusFeatureId = null;
  return next;
}

/** Clears the active map feature focus badge and schedules a repaint. */
export function worldStudioStoreClearFocusedFeature(self: WorldStudioStore): void {
  if (self.focusedFeature === null) return;
  self.focusedFeature = null;
  self.requestRender();
}

/** Pans the viewport via keyboard controls, inspects the new center, and announces the direction. */
export function worldStudioStorePanByKeyboard(self: WorldStudioStore, dxPx: number, dyPx: number, directionLabel: string): void {
  if (!self.renderer) return;
  self.renderer.camera.panPixels(dxPx, dyPx);
  self.onCameraMoved();
  self.cursorLon = self.centerLon;
  self.cursorLat = self.centerLat;
  self.inspectAt(self.centerLon, self.centerLat);
  self.liveAnnouncement = `Panned map ${directionLabel} (${self.centerLon.toFixed(1)}°, ${self.centerLat.toFixed(1)}°).`;
  self.requestRender();
}

/** Zooms the viewport around the center of the visible inset area and announces the zoom level. */
export function worldStudioStoreZoomByKeyboard(self: WorldStudioStore, deltaZoom: number): void {
  if (!self.renderer) return;
  const insets = self.computeVisibleInsets();
  const anchorX = insets.left + (self.viewportWidth - insets.left - insets.right) * 0.5;
  const anchorY = insets.top + (self.viewportHeight - insets.top - insets.bottom) * 0.5;
  self.renderer.camera.zoomAtScreenPoint(deltaZoom, anchorX, anchorY);
  self.onCameraMoved();
  self.liveAnnouncement = `Zoom level ${self.zoom.toFixed(1)}.`;
  self.requestRender();
}

/** Resets the viewport to frame the full world bounds within visible insets. */
export function worldStudioStoreResetViewByKeyboard(self: WorldStudioStore): void {
  self.viewReturnStack = [];
  self.activeStreetSettlementId = null;
  self.pendingEnterSettlementId = null;
  self.pendingFocusFeatureId = null;
  self.suppressNextFocusCenterId = null;
  if (!self.renderer || !self.summary) return;
  self.renderer.camera.fitBoundsInInsets(self.summary.meta.bounds, self.computeVisibleInsets());
  self.onCameraMoved();
  self.liveAnnouncement = 'Reset map view to full world.';
  self.requestRender();
}

/** `WorldStudioStore.pipelineRouting`. */
export function worldStudioStorePipelineRouting(self: WorldStudioStore) {
  return {
    activeRequestId: self.activePipelineRequestId,
    isGenerating: self.isGenerating,
  };
}

/** `WorldStudioStore.init`. */
export function worldStudioStoreInit(self: WorldStudioStore): void {
  if (typeof window === 'undefined') return;

  const world = worldSettingsSlice.value;
  self.applySettings(world);

  const units = uiUnitsSlice.value;
  self.distanceUnit = units.distanceUnit;
  self.tempUnit = units.tempUnit;
  self.travelSpeedsKmh = { ...uiTravelSpeedsSlice.value };

  const panels = uiPanelsSlice.value;
  self.atlasViewportDefault = window.innerWidth >= 768;
  self.atlasExpanded = panels.atlasExpanded ?? self.atlasViewportDefault;
  self.layersExpanded = panels.layersExpanded;
  self.atlasTab = panels.atlasTab;

  self.activeStyle = loadStyleWithOverrides(viewStyleSlice.value.activeStyleId) ?? self.activeStyle;

  // The camera belongs to the world as built, which may be behind settings not yet applied.
  const camera = resolveInitialCamera(viewCameraSlice.value, builtSettingsOf(worldRecipeSlice.value) ?? world);
  if (camera) {
    self.pendingInitialCamera = camera;
    self.centerLon = camera.lon;
    self.centerLat = camera.lat;
    self.cursorLon = camera.lon;
    self.cursorLat = camera.lat;
    self.zoom = camera.zoom;
  }
}

/** Sets every studio setting from `world` (the fields `world.settings` mirrors). */
export function worldStudioStoreApplySettings(self: WorldStudioStore, world: WorldSettings): void {
  self.worldSeed = world.seed;
  self.template = world.template;
  self.formatId = world.formatId;
  self.orientation = world.orientation;
  self.rotationQuarterTurns = world.rotationQuarterTurns;
  self.landmassLocked = world.landmassLocked;
  self.landmassOrientation = world.landmassOrientation;
  self.flipHorizontal = world.flipHorizontal;
  self.flipVertical = world.flipVertical;
  self.mapWidthKm = world.mapWidthKm;
  self.climateBand = world.climateBand;
  self.temperatureOffsetC = world.temperatureOffsetC;
  self.targetCellCount = world.targetCellCount;
  self.polityCount = world.polityCount;
  self.settlementCount = world.settlementCount;
  self.transportTech = { ...world.transportTech };
  self.worldTone = world.worldTone;
}

/** `WorldStudioStore.attachCanvas`. */
export function worldStudioStoreAttachCanvas(
  self: WorldStudioStore,
  renderCanvas: HTMLCanvasElement,
  htmlOverlayCanvas: HTMLCanvasElement | null = null,
): void {
  self.renderer = new StudioRendererClient({
    renderCanvas,
    htmlOverlayCanvas,
    initialStyle: applyTransportTechToStyle(
      $state.snapshot(self.activeStyle) as MapStyleSpec,
      self.builtTransportTech,
    ),
    transport: {
      post: (msg, transfer) => self.post(msg as WorkerRequest, transfer),
      captureRgba: () => self.captureRendererRgba(),
    },
    onPendingTilesChange: (pendingCount) => {
      self.pendingTileCount = pendingCount;
    },
  });
  if (typeof window !== 'undefined') {
    (
      window as unknown as {
        __fmgCaptureRgba?: () => Promise<{ width: number; height: number; rgba: Uint8Array }>;
      }
    ).__fmgCaptureRgba = () => {
      if (!self.renderer) return Promise.reject(new Error('Renderer not attached'));
      return self.renderer.captureRgba();
    };
  }
  if (self.pendingInitialCamera) {
    self.renderer.camera.centerAt(
      self.pendingInitialCamera.lon,
      self.pendingInitialCamera.lat,
      self.pendingInitialCamera.zoom,
    );
  }
  if (self.summary) {
    self.renderer.setPlanetRadiusMeters(self.summary.meta.planetRadiusMeters);
  }
  self.syncCameraFromRenderer();
  const early = self.generatedBeforeCanvas;
  if (early) {
    self.generatedBeforeCanvas = null;
    self.handleWorkerMessage(early);
  }
}

/**
 * Rebuilds the saved world from its recipe (the settings it was built with). Settings changed
 * since and not yet applied stay waiting for `regenerate`.
 * Without a usable recipe, generates from the settings.
 */
export function worldStudioStoreRestoreWorld(self: WorldStudioStore): void {
  const recipe = worldRecipeSlice.value;
  const built = builtSettingsOf(recipe);
  if (!recipe || !built) {
    self.generate();
    return;
  }
  // The worker keeps finished worlds: the saved one is opened if it is there (`generated`), and
  // rebuilt from its recipe if not (`cacheMiss`, then `replayRecipe`).
  if (self.worker.crashed && !self.worker.restartIfCrashed()) {
    self.failStillCrashed();
    return;
  }
  self.lastRunWasReplay = true;
  self.preparePipelineTransition();
  const requestId = self.nextRequestId++;
  self.activePipelineRequestId = requestId;
  self.lastPipelineRequest = null;
  self.builtSettings = built;
  const { weights, hasHistory } = weightsFromTimings(perfStageTimingsSlice.value, cellBucket(self.targetCellCount));
  self.progress = startProgress(requestId, 'generate', weights, performance.now(), hasHistory);
  const { worldSeed, params, edits } = generateRequestFor(built, recipe.edits);
  // Kept under the generation key: the kept world is brought to the recipe's names when it opens.
  self.post({
    type: 'restore',
    requestId,
    cacheKey: generationKey(recipe),
    worldSeed,
    params,
    ...(edits ? { edits } : {}),
  });
}

/** Learns the running fingerprint, lists the saves, and reads what the current save holds. */
export async function worldStudioStoreStartSaves(self: WorldStudioStore): Promise<void> {
  self.runningFingerprint = await generatorFingerprint();
  if (!self.savesAvailable) return;
  self.saves.onChange(() => void self.refreshSaveEntries());
  await self.refreshSaveEntries();
  const current = worldCurrentSaveSlice.value;
  if (!current) return;
  try {
    const { parsed, uuid } = await self.saves.read(current.id);
    // A save loaded or written meanwhile is already remembered; refreshSaveEntries gave the
    // pointer its save's identity, so a different save now at its file is never taken for it.
    if (
      parsed.ok &&
      worldCurrentSaveSlice.value === current &&
      (current.uuid ?? null) === uuid &&
      !self.savedWorld
    ) {
      // A session from before the world had a name of its own: its save's name is the world's.
      worldNameSlice.set(worldNameOnStart(worldNameSlice.value, parsed.save.name));
      self.rememberSave(parsed.save);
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
export async function worldStudioStoreRefreshSaveEntries(self: WorldStudioStore, whileSaving: boolean): Promise<void> {
  const pointer = worldCurrentSaveSlice.value;
  let entries: SaveEntry[];
  try {
    entries = await self.saves.list();
  } catch {
    return;
  }
  self.saveEntries = entries;
  const now = worldCurrentSaveSlice.value;
  // Only against the pointer listed for: a save made or loaded since may be missing from this list.
  if (!now || now !== pointer) return;
  const linked = linkedSave(now, entries);
  if (!linked) {
    worldCurrentSaveSlice.set(null);
    self.savedWorld = null;
    return;
  }
  if (linked.id !== now.id || linked.uuid !== now.uuid) {
    worldCurrentSaveSlice.set({ id: linked.id, uuid: linked.uuid });
  }
  // Renamed elsewhere: a world still under its save's old name takes the new one, as a rename
  // in the Saves dialog gives it; a name changed here since stays, and counts as unsaved.
  const saved = self.savedWorld;
  if (saved && linked.name !== saved.name) {
    if (!whileSaving && self.worldName === saved.name) self.setWorldName(linked.name);
    self.savedWorld = { ...saved, name: linked.name };
  }
}
