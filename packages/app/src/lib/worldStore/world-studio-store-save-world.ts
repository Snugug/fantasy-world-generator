// `worldStudioStoreSaveWorld`, `worldStudioStoreLoadSave`, `worldStudioStoreOpenSave`, `worldStudioStoreImportSaveFile`, `worldStudioStoreRegenerate`, `worldStudioStorePostPipeline` and what goes with them.
import type { WorkerGenerationMode, WorkerRequest } from '../../worker/protocol.js';
import { applyProgress, cellBucket, recordTimings, startProgress, weightsFromTimings } from '../loading-progress.js';
import { markLoad } from '../perf-marks.js';
import {
  generateRequestFor,
  keptWorldKey,
  pendingRequestFor,
  type PipelineRequestBody,
  recordPipelineRequest,
} from '../persistence/recipe.js';
import { perfStageTimingsSlice, viewStyleSlice, worldCurrentSaveSlice, worldRecipeSlice } from '../persistence/slices/index.js';
import { loadStyleWithOverrides, worldSettingsOf } from '../persistence/studio-session.svelte.js';
import { nextHeld } from '../pipeline-replies.js';
import { parseSave, serializeSave, type WorldSave } from '../saves/format.js';
import { generatorFingerprint } from '../saves/generator-version.js';
import { NoSuchSaveError, type SaveRef } from '../saves/opfs-store.js';
import { opensWithVersionNotice, settingsForLoad, versionNoticeAfter } from '../saves/studio-saves.js';
import { mustHoldRequest } from '../staged-world.js';
import { applyTransportTechToStyle } from '../studioHelpers.js';
import { VERSION_NOTICE } from './studio-save-store.js';
import type { WorldStudioStore } from './world-studio-store.js';

/**
 * Saves the world shown under its name: over its save when it has one (which moves to the
 * name's file if the world was renamed since), else as a new save that becomes its save.
 *
 * Only the world's own save is written over. Moved to another file since (renamed in another
 * tab), it is followed there. Deleted, or replaced by another save at its file, a new save is
 * created under the next free slug so the user's save succeeds without clobbering another world.
 */
export async function worldStudioStoreSaveWorld(self: WorldStudioStore): Promise<void> {
  await self.writeSave(async (name) => {
    const current = worldCurrentSaveSlice.value;
    if (!current) return self.createSave(name);
    const save = self.currentWorldSave(name, await generatorFingerprint());
    const text = serializeSave(save);
    const overwrite = async (link: NonNullable<typeof current>): Promise<void> => {
      const ref = await self.saves.overwrite({ id: link.id, uuid: link.uuid ?? null }, text);
      const now = worldCurrentSaveSlice.value;
      // A load or new world since: that is the world shown now, and keeps its own link.
      if (!now || (now.uuid ? now.uuid !== ref.uuid : now.id !== link.id)) return;
      worldCurrentSaveSlice.set(ref);
      self.rememberSave(save);
      self.versionNotice = null;
    };
    try {
      await overwrite(current);
    } catch (e) {
      if (!(e instanceof NoSuchSaveError) || worldCurrentSaveSlice.value !== current) throw e;
      // Not at its file: re-listing follows it if it moved, and unlinks it if it is gone.
      await self.refreshSaveEntries(true);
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
      await self.createSave(name);
    }
  });
}

/**
 * Opens a save: its settings, recipe, camera and style become the studio's, and its world is
 * rebuilt through the restore path. While the world shown is unfinished the load waits (the
 * latest held request wins). An unreadable save rejects and is shown as the error. Only the
 * latest load applies: an earlier one whose read finishes later is dropped.
 */
export async function worldStudioStoreLoadSave(self: WorldStudioStore, id: string): Promise<void> {
  const token = self.saveOrder.begin();
  let opened: { save: WorldSave; differentGenerator: boolean; versionNotice: boolean };
  let uuid: string | null;
  try {
    const read = await self.saves.read(id);
    if (!read.parsed.ok) throw new Error(read.parsed.message);
    opened = read.parsed;
    uuid = read.uuid;
  } catch (e) {
    if (!self.saveOrder.isLatest(token)) return;
    self.errorMessage = e instanceof Error ? e.message : String(e);
    throw e;
  }
  if (!self.saveOrder.isLatest(token)) return;
  const staged = {
    activeRequestId: self.activePipelineRequestId,
    incompleteRequestId: self.incompleteRequestId,
  };
  if (mustHoldRequest(staged)) {
    self.heldRequest = nextHeld(self.heldRequest, { kind: 'load', id });
    return;
  }
  self.openSave({ id, uuid }, opened.save, opensWithVersionNotice(opened));
}

/** `WorldStudioStore.openSave`. */
export function worldStudioStoreOpenSave(self: WorldStudioStore, ref: SaveRef | null, save: WorldSave, withVersionNotice: boolean): void {
  const settings = settingsForLoad(save.recipe);
  // Every setting world.settings holds, so the Atlas shows what was built and nothing waits.
  self.applySettings(settings);
  worldRecipeSlice.set(structuredClone(save.recipe));
  worldCurrentSaveSlice.set(ref);
  self.setWorldName(save.name);
  if (ref) self.rememberSave(save);
  else self.savedWorld = null;
  const style = save.view?.style;
  if (style) {
    viewStyleSlice.set(structuredClone(style));
    const next = loadStyleWithOverrides(style.activeStyleId);
    if (next) {
      self.activeStyle = next;
      self.renderer?.setStyle(applyTransportTechToStyle(next, settings.transportTech));
    }
  }
  // Without a saved camera the world is fitted to the view, as a new world is.
  self.pendingInitialCamera = save.view?.camera ? { ...save.view.camera } : null;
  self.frameNextWorldAfresh = true;
  self.versionNotice = withVersionNotice ? VERSION_NOTICE : null;
  self.restoreWorld();
}

/**
 * Imports an uploaded save file: when OPFS saves are available, stores it as a new save and
 * opens it; otherwise opens the file directly in memory so downloaded files still work without OPFS.
 */
export async function worldStudioStoreImportSaveFile(self: WorldStudioStore, file: File): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const text = await file.text();
    const parsed = parseSave(text, await generatorFingerprint());
    if (!parsed.ok) return { ok: false, message: parsed.message };
    if (self.savesAvailable) {
      const { id } = await self.saves.create(text);
      await self.loadSave(id);
    } else {
      self.saveOrder.begin();
      self.openSave(null, parsed.save, opensWithVersionNotice(parsed));
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Applies the settings changed since the world was built: a request for the wanted settings,
 * labelled as the width or climate change where only that changed, else a full generate (a
 * rotation too). With nothing waiting it generates the world afresh. The camera stays where it
 * is unless the land itself moves (a new seed, template, format, rotation or width).
 */
export function worldStudioStoreRegenerate(self: WorldStudioStore): void {
  self.commitSeed();
  const wanted = worldSettingsOf(self);
  const built = self.builtSettings;
  const req = (built && pendingRequestFor(built, wanted)) ?? generateRequestFor(wanted);
  if (req.type === 'generate') {
    const landMoves =
      !built ||
      (['seed', 'template', 'formatId', 'rotationQuarterTurns', 'mapWidthKm'] as const).some(
        (k) => built[k] !== wanted[k],
      );
    self.pendingInitialCamera =
      landMoves || !self.summary ? null : { lon: self.centerLon, lat: self.centerLat, zoom: self.zoom };
  }
  self.postPipeline(req);
}

/** Starts a pipeline request: resets tile/hit state, starts progress, posts with a fresh requestId. */
export function worldStudioStorePostPipeline(self: WorldStudioStore, req: PipelineRequestBody, record: boolean): void {
  if (mustHoldRequest({ activeRequestId: self.activePipelineRequestId, incompleteRequestId: self.incompleteRequestId })) {
    // The latest request wins; it is sent once the world shown is finished.
    self.heldRequest = nextHeld(self.heldRequest, { kind: 'pipeline', req, record });
    return;
  }
  if (record) {
    worldRecipeSlice.set(
      recordPipelineRequest(worldRecipeSlice.value, req, worldSettingsOf(self)),
    );
    self.builtSettings = worldSettingsOf(self);
    self.lastRunWasReplay = false;
    self.frameNextWorldAfresh = false;
    self.versionNotice = versionNoticeAfter(self.versionNotice, req.type);
    self.syncRendererTransportLayers();
  }
  // A fresh worker builds the world from the request's settings, as any worker does.
  if (self.worker.crashed && !self.worker.restartIfCrashed()) {
    self.failStillCrashed();
    return;
  }
  self.preparePipelineTransition();
  const requestId = self.nextRequestId++;
  // A world to be shown is kept by the worker under its recipe, for the next time the studio opens.
  const recipeNow = worldRecipeSlice.value;
  const key = keptWorldKey(req, recipeNow);
  const full = { ...req, requestId, ...(key === undefined ? {} : { cacheKey: key }) } as Extract<WorkerRequest, { type: WorkerGenerationMode }>;
  self.activePipelineRequestId = requestId;
  self.lastPipelineRequest = full;
  const { weights, hasHistory } = weightsFromTimings(
    perfStageTimingsSlice.value,
    cellBucket(self.targetCellCount),
  );
  self.progress = startProgress(requestId, req.type, weights, performance.now(), hasHistory);
  self.post(full);
  if (req.type === 'generate') markLoad('generate-posted');
}

/** `WorldStudioStore.startFirstTiles`. */
export function worldStudioStoreStartFirstTiles(self: WorldStudioStore): void {
  if (!self.progress) return;
  const requestId = self.progress.requestId;
  self.progress = applyProgress(
    self.progress,
    { requestId, stage: 'first-tiles', phase: 'start', elapsedMs: 0 },
    performance.now(),
  );
  self.clearFirstTilesTimer();
  self.firstTilesTimer = setTimeout(
    () => self.finishFirstTiles(true),
    (self.constructor as typeof WorldStudioStore).FIRST_TILES_TIMEOUT_MS,
  );
  self.maybeFinishFirstTiles();
}

/** `WorldStudioStore.finishFirstTiles`. */
export function worldStudioStoreFinishFirstTiles(self: WorldStudioStore, timedOut: boolean): void {
  self.awaitingFirstPaint = false;
  self.clearFirstTilesTimer();
  if (self.renderer) {
    self.renderer.renderFrame(performance.now());
    self.renderScheduler?.();
  }
  self.post({ type: 'firstTilesReady' });
  const p = self.progress;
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
    recordTimings(perfStageTimingsSlice.value, cellBucket(self.targetCellCount), durations),
  );
  self.progress = null;
}

/** `WorldStudioStore.resetTileQueues`. */
export function worldStudioStoreResetTileQueues(self: WorldStudioStore): void {
  self.tileRequestQueue = [];
  self.queuedTileKeys.clear();
  self.inFlightVisibleCoords.clear();
  self.inFlightTileRequestIds.clear();
  self.inFlightTiles = 0;
  self.pendingTileCount = 0;
  self.cancelPendingPrefetch();
  self.inFlightPrefetchKeys.clear();
  self.prewarmedSettlementIds.clear();
  if (self.tileRenderRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(self.tileRenderRafId);
    self.tileRenderRafId = null;
  }
}
