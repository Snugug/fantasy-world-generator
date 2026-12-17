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
    };
    worker.onmessage = (event: MessageEvent<TileWorkerResponse>) => {
      const msg = event.data;
      if (msg.type === 'ready') {
        if (msg.worldGen === worldGeneration.now) {
          slot.worldGen = msg.worldGen;
          slot.ready = true;
          if (religionsOverlayEnabledGen.now === worldGeneration.now && cachedReligionsSource.now) {
            const setRel: TileWorkerRequest = {
              type: 'setReligionsSource',
              worldGen: msg.worldGen,
              source: cachedReligionsSource.now,
            };
            slot.worker.postMessage(setRel);
          }
          if (languagesOverlayEnabledGen.now === worldGeneration.now && cachedLanguagesSource.now) {
            const setLang: TileWorkerRequest = {
              type: 'setLanguagesSource',
              worldGen: msg.worldGen,
              source: cachedLanguagesSource.now,
            };
            slot.worker.postMessage(setLang);
          }
          if (culturesOverlayEnabledGen.now === worldGeneration.now && cachedCulturesSource.now) {
            const setCult: TileWorkerRequest = {
              type: 'setCulturesSource',
              worldGen: msg.worldGen,
              source: cachedCulturesSource.now,
            };
            slot.worker.postMessage(setCult);
          }
          if (provincesOverlayEnabledGen.now === worldGeneration.now && cachedProvincesSources.now) {
            const setProv: TileWorkerRequest = {
              type: 'setProvincesSources',
              worldGen: msg.worldGen,
              sources: cachedProvincesSources.now,
            };
            slot.worker.postMessage(setProv);
          }
          if (municipalitiesOverlayEnabledGen.now === worldGeneration.now && cachedMunicipalitiesSources.now) {
            const setMuni: TileWorkerRequest = {
              type: 'setMunicipalitiesSources',
              worldGen: msg.worldGen,
              sources: cachedMunicipalitiesSources.now,
            };
            slot.worker.postMessage(setMuni);
          }
          if (volcanoesOverlayEnabledGen.now === worldGeneration.now && cachedVolcanoesSource.now) {
            const setVolc: TileWorkerRequest = {
              type: 'setVolcanoesSource',
              worldGen: msg.worldGen,
              source: cachedVolcanoesSource.now,
            };
            slot.worker.postMessage(setVolc);
          }
          if (
            seismicOverlayEnabledGen.now === worldGeneration.now &&
            (cachedSeismicZonesSource.now || cachedFaultLinesSource.now)
          ) {
            const setSeis: TileWorkerRequest = {
              type: 'setSeismicSources',
              worldGen: msg.worldGen,
              zones: cachedSeismicZonesSource.now,
              faults: cachedFaultLinesSource.now,
            };
            slot.worker.postMessage(setSeis);
          }
          // Seed worker with any cities already synthesized for this world
          for (const [sid, geom] of cityGeometryCache.entries()) {
            const put: TileWorkerRequest = {
              type: 'putCityGeometry',
              worldGen: msg.worldGen,
              settlementId: sid,
              geometry: geom,
            };
            slot.worker.postMessage(put);
          }
          drainTileQueue();
        }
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
    };
    worker.onerror = () => {
      const failedJob = slot.busyJob;
      slot.busyJob = null;
      slot.ready = false;
      releaseSlotCityClaims(slot);
      try {
        worker.terminate();
      } catch {
        // Ignore
      }
      poolSlots.now = poolSlots.now.filter((s) => s !== slot);
      if (poolSlots.now.length === 0) {
        // Nested workers failed to load (e.g., restricted runtime): fall back cleanly to inline.
        poolDisabled.now = true;
      }
      if (failedJob && failedJob.worldGen === worldGeneration.now && !isJobCancelled(failedJob.epoch, failedJob.coordKey)) {
        pendingTileQueue.unshift(failedJob);
      }
      drainTileQueue();
    };
    return slot;
  } catch {
    poolDisabled.now = true;
    return null;
  }
}
