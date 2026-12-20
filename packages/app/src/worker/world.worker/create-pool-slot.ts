// `createPoolSlot`.
import type { TileWorkerRequest, TileWorkerResponse } from '../tile.worker.js';
import { broadcastCityGeometry, deliverTilePayload, releaseSlotCityClaims } from './deliver-tile-payload.js';
import { drainTileQueue } from './ensure-pool-hydrated-for-current-world.js';
import { postError } from './install-active-world-pipeline.js';
import {
  activeTileScopeKey,
  cachedCulturesSource,
  cachedFaultLinesSource,
  cachedLanguagesSource,
  cachedMunicipalitiesSources,
  cachedProvincesSources,
  cachedReligionsSource,
  cachedSeismicZonesSource,
  cachedVolcanoesSource,
  cityGeometryCache,
  culturesOverlayEnabledGen,
  isJobCancelled,
  languagesOverlayEnabledGen,
  municipalitiesOverlayEnabledGen,
  pendingTileQueue,
  poolDisabled,
  type PoolSlot,
  poolSlots,
  provincesOverlayEnabledGen,
  religionsOverlayEnabledGen,
  rememberCityGeometry,
  seismicOverlayEnabledGen,
  tilePipeline,
  volcanoesOverlayEnabledGen,
  worldGeneration,
} from './resolve-rural-site-geometry.js';

function syncSlotEnabledOverlays(slot: PoolSlot, gen: number): void {
  const post = (req: TileWorkerRequest) => slot.worker.postMessage(req);
  if (religionsOverlayEnabledGen.now === gen && cachedReligionsSource.now) {
    post({ type: 'setReligionsSource', worldGen: gen, source: cachedReligionsSource.now });
  }
  if (languagesOverlayEnabledGen.now === gen && cachedLanguagesSource.now) {
    post({ type: 'setLanguagesSource', worldGen: gen, source: cachedLanguagesSource.now });
  }
  if (culturesOverlayEnabledGen.now === gen && cachedCulturesSource.now) {
    post({ type: 'setCulturesSource', worldGen: gen, source: cachedCulturesSource.now });
  }
  if (provincesOverlayEnabledGen.now === gen && cachedProvincesSources.now) {
    post({ type: 'setProvincesSources', worldGen: gen, sources: cachedProvincesSources.now });
  }
  if (municipalitiesOverlayEnabledGen.now === gen && cachedMunicipalitiesSources.now) {
    post({ type: 'setMunicipalitiesSources', worldGen: gen, sources: cachedMunicipalitiesSources.now });
  }
  if (volcanoesOverlayEnabledGen.now === gen && cachedVolcanoesSource.now) {
    post({ type: 'setVolcanoesSource', worldGen: gen, source: cachedVolcanoesSource.now });
  }
  if (
    seismicOverlayEnabledGen.now === gen &&
    (cachedSeismicZonesSource.now || cachedFaultLinesSource.now)
  ) {
    post({
      type: 'setSeismicSources',
      worldGen: gen,
      zones: cachedSeismicZonesSource.now,
      faults: cachedFaultLinesSource.now,
    });
  }
}

function handleSlotReady(slot: PoolSlot, msgWorldGen: number): void {
  if (msgWorldGen !== worldGeneration.now) return;
  slot.worldGen = msgWorldGen;
  slot.ready = true;
  syncSlotEnabledOverlays(slot, msgWorldGen);
  // Seed worker with any cities already synthesized for this world
  for (const [sid, geom] of cityGeometryCache.entries()) {
    const put: TileWorkerRequest = {
      type: 'putCityGeometry',
      worldGen: msgWorldGen,
      settlementId: sid,
      geometry: geom,
    };
    slot.worker.postMessage(put);
  }
  drainTileQueue();
}

function handleSlotMessage(slot: PoolSlot, msg: TileWorkerResponse): void {
  if ('wasmMemoryBytes' in msg && typeof msg.wasmMemoryBytes === 'number' && msg.wasmMemoryBytes > 0) {
    slot.wasmMemoryBytes = msg.wasmMemoryBytes;
  }
  if (msg.type === 'ready') {
    handleSlotReady(slot, msg.worldGen);
    return;
  }

  const job = slot.busyJob;
  slot.busyJob = null;
  releaseSlotCityClaims(slot);

  if (msg.type === 'tileDone' && job && msg.jobId === job.jobId) {
    if (msg.worldGen === worldGeneration.now) {
      for (const item of msg.newlySynthesized) {
        rememberCityGeometry(item.id, item.geometry, true);
        broadcastCityGeometry(item.id, item.geometry, slot);
      }
      if (!isJobCancelled(job.epoch, job.coordKey)) {
        deliverTilePayload(
          job.requestId,
          job.epoch,
          job.priority,
          msg.payload,
          false,
          activeTileScopeKey.now,
        );
      }
    }
  } else if (msg.type === 'tileError' && job && msg.jobId === job.jobId) {
    // Fallback to inline compilation if worker missed a world sync
    if (job.worldGen === worldGeneration.now && tilePipeline.now && !isJobCancelled(job.epoch, job.coordKey)) {
      try {
        const { payload } = tilePipeline.now.getTile(job.coord);
        deliverTilePayload(
          job.requestId,
          job.epoch,
          job.priority,
          payload,
          false,
          activeTileScopeKey.now,
        );
      } catch (err) {
        postError(job.requestId, err);
      }
    }
  }
  drainTileQueue();
}

function handleSlotError(slot: PoolSlot): void {
  const failedJob = slot.busyJob;
  slot.busyJob = null;
  slot.ready = false;
  releaseSlotCityClaims(slot);
  try {
    slot.worker.terminate();
  } catch {
    // Ignore
  }
  poolSlots.now = poolSlots.now.filter((s) => s !== slot);
  if (poolSlots.now.length === 0) {
    // Nested workers failed to load (e.g., restricted runtime): fall back cleanly to inline.
    poolDisabled.now = true;
  }
  if (
    failedJob &&
    failedJob.worldGen === worldGeneration.now &&
    !isJobCancelled(failedJob.epoch, failedJob.coordKey)
  ) {
    pendingTileQueue.unshift(failedJob);
  }
  drainTileQueue();
}

export function createPoolSlot(): PoolSlot | null {
  if (poolDisabled.now || typeof Worker === 'undefined') return null;
  try {
    const worker = new Worker(new URL('../tile.worker.ts', import.meta.url), { type: 'module', name: 'tile' });
    const slot: PoolSlot = {
      worker,
      worldGen: -1,
      ready: false,
      hydratingGen: -1,
      busyJob: null,
      claimedCityIds: [],
      wasmMemoryBytes: 0,
    };
    worker.onmessage = (event: MessageEvent<TileWorkerResponse>) => handleSlotMessage(slot, event.data);
    worker.onerror = () => handleSlotError(slot);
    return slot;
  } catch {
    poolDisabled.now = true;
    return null;
  }
}
