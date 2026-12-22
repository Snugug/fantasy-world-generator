// `WorldStudioStoreActions1`.
import { WORLD_NAME_MAX, worldNameSlice, worldRecipeSlice, type WorldSettings } from '../persistence/slices/index.js';
import { saveFileName, serializeSave, withSaveIdentity, type WorldSave } from '../saves/format.js';
import { BUILD_GENERATOR_FINGERPRINT } from '../saves/generator-version.js';
import type { SaveRef } from '../saves/opfs-store.js';
import { downloadText } from '../saves/studio-saves.js';
import { type DistanceUnit, pickNextWorldSeed, type TemperatureUnit } from '../studioHelpers.js';
import {
  worldStudioStoreNewWorld,
  worldStudioStoreOnCameraMoved,
  worldStudioStoreSetMapWidthKm,
} from './world-studio-store-invalidate-settlement-geometry.js';
import {
  worldStudioStoreApplySettings,
  worldStudioStoreAttachCanvas,
  worldStudioStoreInit,
  worldStudioStoreRefreshSaveEntries,
  worldStudioStoreRestoreWorld,
  worldStudioStoreStartSaves,
} from './world-studio-store-refresh-save-entries.svelte.js';
import {
  worldStudioStoreImportSaveFile,
  worldStudioStoreLoadSave,
  worldStudioStoreOpenSave,
  worldStudioStoreSaveWorld,
} from './world-studio-store-save-world.js';
import { WorldStudioStoreState2 } from './world-studio-store-state2.svelte.js';
import {
  type WorldStudioStore,
  worldStudioStoreComputeVisibleInsets,
  worldStudioStoreCreateSave,
  worldStudioStoreCurrentWorldSave,
  worldStudioStoreNameToSave,
  worldStudioStoreRememberSave,
  worldStudioStoreRenameSave,
  worldStudioStoreReplayRecipe,
  worldStudioStoreSaveBlocker,
  worldStudioStoreSaveCamera,
  worldStudioStoreSyncCameraFromRenderer,
  worldStudioStoreWriteSave,
} from './world-studio-store.js';
import {
  getDefaultMapWidthKmForTemplate,
  type ClimateBandId,
  type LandmassTemplate,
  type MapFormatId,
  SettlementCountParam,
  TransportTechParams,
  WorldTone,
} from '@fantasy-maps/core';
import type { ViewportInsets } from '../map-style/index.js';

/** Methods of `WorldStudioStore` (1 of 3); each hands its work to a function of its own. */
export class WorldStudioStoreActions1 extends WorldStudioStoreState2 {
  init(this: WorldStudioStore): void {
    return worldStudioStoreInit(this);
  }

  /** Sets every studio setting from `world` (the fields `world.settings` mirrors). */
  applySettings(this: WorldStudioStore, world: WorldSettings): void {
    return worldStudioStoreApplySettings(this, world);
  }

  /** Saves the on-screen camera against the world it belongs to. */
  saveCamera(this: WorldStudioStore): void {
    return worldStudioStoreSaveCamera(this);
  }

  computeVisibleInsets(this: WorldStudioStore): ViewportInsets {
    return worldStudioStoreComputeVisibleInsets(this);
  }

  attachCanvas(
    this: WorldStudioStore,
    canvas: HTMLCanvasElement,
    htmlOverlayCanvas: HTMLCanvasElement | null = null,
  ): void {
    return worldStudioStoreAttachCanvas(this, canvas, htmlOverlayCanvas);
  }

  /**
   * Rebuilds the saved world from its recipe (the settings it was built with). Settings changed
   * since and not yet applied stay waiting for `regenerate`.
   * Without a usable recipe, generates from the settings.
   */
  restoreWorld(this: WorldStudioStore): void {
    return worldStudioStoreRestoreWorld(this);
  }

  /** Rebuilds the saved world from its recipe: one generate of the settings it was built with. */
  replayRecipe(this: WorldStudioStore): void {
    return worldStudioStoreReplayRecipe(this);
  }

  /** Learns the running fingerprint, lists the saves, and reads what the current save holds. */
  async startSaves(this: WorldStudioStore): Promise<void> {
    return worldStudioStoreStartSaves(this);
  }

  /**
   * Re-lists the saves. The current save is followed by its identity: one moved to another file
   * (renamed, here or in another tab) stays the current save, at its new file; one that no longer
   * exists stops being the current save. `whileSaving`: Save is writing the world under its own
   * name, which it keeps.
   */
  async refreshSaveEntries(this: WorldStudioStore, whileSaving = false): Promise<void> {
    return worldStudioStoreRefreshSaveEntries(this, whileSaving);
  }

  /**
   * Names the world (the Atlas title): trimmed, and empty is no name. The save is renamed the
   * next time it is saved.
   */
  setWorldName(this: WorldStudioStore, name: string): void {
    const trimmed = name.trim().slice(0, WORLD_NAME_MAX).trim();
    worldNameSlice.set({ name: trimmed === '' ? null : trimmed });
  }

  /**
   * Renames the save `ref`, which moves to its new name's file; the world it is the save of takes
   * the name. A save deleted or replaced since `ref` was listed is refused, never renamed.
   */
  async renameSave(this: WorldStudioStore, ref: SaveRef, name: string): Promise<SaveRef> {
    return worldStudioStoreRenameSave(this, ref, name);
  }

  /** Keeps what `save` holds as the current save's, for `unsaved`. */
  rememberSave(this: WorldStudioStore, save: WorldSave): void {
    return worldStudioStoreRememberSave(this, save);
  }

  /** Why the world shown (whose recipe is `recipe`) cannot be saved now, or null. */
  saveBlocker(this: WorldStudioStore, recipe = worldRecipeSlice.value): string | null {
    return worldStudioStoreSaveBlocker(this, recipe);
  }

  /** The save file of the world shown as it is now, camera and style included. */
  currentWorldSave(this: WorldStudioStore, name: string, fingerprint: string): WorldSave {
    return worldStudioStoreCurrentWorldSave(this, name, fingerprint);
  }

  /** The world's name, which saving needs; the Atlas title asks for it before saving. */
  nameToSave(this: WorldStudioStore): string {
    return worldStudioStoreNameToSave(this);
  }

  /** Runs one save at a time: `saving` holds from the press until the file is written. */
  async writeSave(this: WorldStudioStore, run: (name: string) => Promise<void>): Promise<void> {
    return worldStudioStoreWriteSave(this, run);
  }

  /**
   * Saves the world shown under its name: over its save when it has one (which moves to the
   * name's file if the world was renamed since), else as a new save that becomes its save.
   *
   * Only the world's own save is written over. Moved to another file since (renamed in another
   * tab), it is followed there. Deleted, or replaced by another save at its file, a new save is
   * created under the next free slug so the user's save succeeds without clobbering another world.
   */
  async saveWorld(this: WorldStudioStore): Promise<void> {
    return worldStudioStoreSaveWorld(this);
  }

  /**
   * Saves the world shown as a new save under its name (the next free file for it), which becomes
   * its save unless a load was asked for while it was being written.
   */
  async saveWorldCopy(this: WorldStudioStore): Promise<void> {
    await this.writeSave((name) => this.createSave(name));
  }

  async createSave(this: WorldStudioStore, name: string): Promise<void> {
    return worldStudioStoreCreateSave(this, name);
  }

  /**
   * Opens a save: its settings, recipe, camera and style become the studio's, and its world is
   * rebuilt through the restore path. An unreadable save rejects and is shown as the error. Only the
   * latest load applies: an earlier one whose read finishes later is dropped.
   */
  async loadSave(this: WorldStudioStore, id: string): Promise<void> {
    return worldStudioStoreLoadSave(this, id);
  }

  openSave(this: WorldStudioStore, ref: SaveRef | null, save: WorldSave, withVersionNotice: boolean): void {
    return worldStudioStoreOpenSave(this, ref, save, withVersionNotice);
  }

  /**
   * Imports an uploaded save file: when OPFS saves are available, stores it as a new save and
   * opens it; otherwise opens the file directly in memory so downloaded files still work without OPFS.
   */
  async importSaveFile(this: WorldStudioStore, file: File): Promise<{ ok: true } | { ok: false; message: string }> {
    return worldStudioStoreImportSaveFile(this, file);
  }

  /**
   * Downloads a stored save's file as stored, less its identity, which belongs to this browser's
   * copy: uploaded again it becomes a save of its own.
   */
  async downloadSave(this: WorldStudioStore, id: string): Promise<void> {
    const { text, parsed } = await this.saves.read(id);
    downloadText(parsed.ok ? withSaveIdentity(text, null) : text, saveFileName(parsed.ok ? parsed.save.name : ''));
  }

  /** Downloads the world shown as a save file named `name`, built in memory (no OPFS needed). */
  downloadCurrentWorld(this: WorldStudioStore, name: string): void {
    const fingerprint = this.runningFingerprint ?? BUILD_GENERATOR_FINGERPRINT;
    downloadText(serializeSave(this.currentWorldSave(name, fingerprint)), saveFileName(name));
  }

  syncCameraFromRenderer(this: WorldStudioStore): void {
    return worldStudioStoreSyncCameraFromRenderer(this);
  }

  onCameraMoved(this: WorldStudioStore): void {
    return worldStudioStoreOnCameraMoved(this);
  }

  /**
   * Starts a new world: a new seed, built now. It is a different world from the one shown, so it
   * has no name and no save yet.
   */
  newWorld(this: WorldStudioStore): void {
    return worldStudioStoreNewWorld(this);
  }

  /** Picks a new seed; the world is rebuilt with it on `regenerate`. */
  randomizeSeed(this: WorldStudioStore): void {
    this.worldSeed = pickNextWorldSeed(this.worldSeed);
  }

  commitSeed(this: WorldStudioStore): void {
    const parsedSeed = Number(this.worldSeed);
    this.worldSeed = Number.isFinite(parsedSeed) && parsedSeed >= 0 ? Math.trunc(parsedSeed) >>> 0 : 2026;
  }

  setTemplate(this: WorldStudioStore, tpl: LandmassTemplate): void {
    this.template = tpl;
    this.mapWidthKm = getDefaultMapWidthKmForTemplate(tpl);
  }

  setFormatId(this: WorldStudioStore, fmt: MapFormatId): void {
    this.formatId = fmt;
  }

  rotateMap(this: WorldStudioStore): void {
    if (!this.landmassLocked) {
      this.orientation = this.orientation === 'landscape' ? 'portrait' : 'landscape';
      this.rotationQuarterTurns = this.orientation === 'portrait' ? 1 : 0;
      this.landmassOrientation = this.orientation;
    } else {
      this.rotationQuarterTurns = ((this.rotationQuarterTurns + 1) % 4) as 0 | 1 | 2 | 3;
      this.orientation = this.rotationQuarterTurns % 2 === 1 ? 'portrait' : 'landscape';
      const prevH = this.flipHorizontal;
      this.flipHorizontal = this.flipVertical;
      this.flipVertical = prevH;
    }
  }

  flipMapHorizontal(this: WorldStudioStore): void {
    this.flipHorizontal = !this.flipHorizontal;
  }

  flipMapVertical(this: WorldStudioStore): void {
    this.flipVertical = !this.flipVertical;
  }

  toggleLandmassLock(this: WorldStudioStore): void {
    if (this.landmassLocked) {
      const baseRot = this.orientation === 'portrait' ? 1 : 0;
      const wasSameOrientation180 =
        this.landmassOrientation === this.orientation &&
        (this.rotationQuarterTurns + 4 - baseRot) % 4 === 2;
      this.landmassLocked = false;
      this.landmassOrientation = this.orientation;
      this.rotationQuarterTurns = baseRot;
      if (wasSameOrientation180) {
        this.flipHorizontal = !this.flipHorizontal;
        this.flipVertical = !this.flipVertical;
      }
    } else {
      this.landmassLocked = true;
      this.landmassOrientation = this.builtSettings?.landmassOrientation ?? this.orientation;
    }
  }

  setMapWidthKm(this: WorldStudioStore, widthKm: number): void {
    return worldStudioStoreSetMapWidthKm(this, widthKm);
  }

  setClimateBand(this: WorldStudioStore, band: ClimateBandId): void {
    this.climateBand = band;
  }

  setTemperatureOffsetC(this: WorldStudioStore, offsetC: number): void {
    this.temperatureOffsetC = offsetC;
  }

  setDistanceUnit(this: WorldStudioStore, unit: DistanceUnit): void {
    this.distanceUnit = unit;
  }

  setTempUnit(this: WorldStudioStore, unit: TemperatureUnit): void {
    this.tempUnit = unit;
  }

  setPolityCount(this: WorldStudioStore, n: number): void {
    this.polityCount = n;
  }

  setSettlementCount(this: WorldStudioStore, c: SettlementCountParam): void {
    this.settlementCount = c;
  }

  setTransportTech(this: WorldStudioStore, mode: keyof TransportTechParams, on: boolean): void {
    this.transportTech = { ...this.transportTech, [mode]: on };
  }

  setWorldTone(this: WorldStudioStore, tone: WorldTone): void {
    this.worldTone = tone;
  }
}
