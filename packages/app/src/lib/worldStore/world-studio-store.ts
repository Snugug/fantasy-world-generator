// Small pieces of the world studio store's work, each a function taking the store.
import { builtSettingsOf } from '../persistence/recipe.js';
import { replaySteps } from '../persistence/replay.js';
import { viewCameraSlice, viewStyleSlice, worldCurrentSaveSlice, type WorldRecipe, worldRecipeSlice } from '../persistence/slices/index.js';
import { buildSave, serializeSave, type WorldSave } from '../saves/format.js';
import { generatorFingerprint } from '../saves/generator-version.js';
import type { SaveRef } from '../saves/opfs-store.js';
import { NAME_TO_SAVE, NO_WORLD_TO_SAVE, SAVES_UNAVAILABLE, SAVING, WAIT_TO_SAVE } from './studio-save-store.js';
import type { WorldStudioStore } from './world-studio-store-class.js';
import type { ViewportInsets } from '@fantasy-maps/renderer';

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
  if (self.isGenerating) return WAIT_TO_SAVE;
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
export type { WorldStudioStore } from './world-studio-store-class.js';
