// `ensurePoolHydratedForCurrentWorld`, `jobBlockedByInFlightCity`, `popNextPendingJob`, `drainTileQueue`, `findOverlappingSettlements`, `hydrateOverlappingCitiesFromCache`.
import { computeSettlementSignature } from '../tile-cache-db.js';
import type { TileWorkerRequest } from '../tile.worker.js';
import { createPoolSlot } from './create-pool-slot.js';
import { broadcastCityGeometry, deliverTilePayload, releaseSlotCityClaims } from './deliver-tile-payload.js';
import { getNaturalLandmarksBundle } from './handle-tile-request.js';
import { settleHitIndexIfReady } from './hit-index-readiness.js';
import { postError } from './install-active-world-pipeline.js';
import {
  activeTileScopeKey,
  cachedCellsSource,
  cachedCulturesSource,
  cachedFaultLinesSource,
  cachedLandUseSource,
  cachedLanguagesSource,
  cachedMunicipalitiesSources,
  cachedProvincesSources,
  cachedReligionsSource,
  cachedRuralSitesSource,
  cachedSeismicZonesSource,
  cachedVolcanoesSource,
  cellsOverlayEnabledGen,
  cityGeometryCache,
  clearPoolHydrationTimers,
  culturesOverlayEnabledGen,
  currentState,
  firstTilesReady,
  isJobCancelled,
  landUseOverlayEnabledGen,
  languagesOverlayEnabledGen,
  municipalitiesOverlayEnabledGen,
  type PendingTileJob,
  pendingTileQueue,
  POOL_SIZE,
  poolDisabled,
  poolHydrationStartedGen,
  poolHydrationTimers,
  poolMaxWorkersOverride,
  poolSlots,
  provincesOverlayEnabledGen,
  religionsOverlayEnabledGen,
  rememberCityGeometry,
  seismicOverlayEnabledGen,
  synthesizingCityIds,
  tileCacheDb,
  tilePipeline,
  volcanoesOverlayEnabledGen,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import { type Settlement, type TileCoord, tileXYToBounds, type WorldState } from '@fantasy-maps/core';
import { getWorldJsbBytes, hydrateDeferredWorldGeometry } from '@fantasy-maps/worldgen';
import { type TilePipeline } from '@fantasy-maps/tiles';

export const poolHydrationDeferredGen = { now: -1 };

/**
 * Lazily and staggeredly hydrates the parallel tile worker pool for the world shown.
 * Never runs during initial `first-tiles` compilation (avoids synchronous `structuredClone` stalls
 * on `world.worker`), or on warm IndexedDB reloads where every visible tile hits cache.
 */
export function ensurePoolHydratedForCurrentWorld(): void {
  if (poolDisabled.now || !currentState.now || !tilePipeline.now) return;
  const targetGen = worldGeneration.now;
  if (!firstTilesReady.now) {
    poolHydrationDeferredGen.now = targetGen;
    return;
  }
  if (poolHydrationStartedGen.now === targetGen) return;
  poolHydrationStartedGen.now = targetGen;
  poolHydrationDeferredGen.now = -1;
  clearPoolHydrationTimers();

  const state = currentState.now;
  hydrateDeferredWorldGeometry(state);
  const pipeline = tilePipeline.now;
  const worldJsbBytes = getWorldJsbBytes(state);
  const initMsg: TileWorkerRequest = {
    type: 'initWorld',
    worldGen: targetGen,
    state,
    glyphAtlas: pipeline.glyphAtlas,
    precomputedSources: pipeline.geoJsonSources,
    worldJsbBytes,
    religionsSource: religionsOverlayEnabledGen.now === targetGen ? cachedReligionsSource.now : null,
    languagesSource: languagesOverlayEnabledGen.now === targetGen ? cachedLanguagesSource.now : null,
    culturesSource: culturesOverlayEnabledGen.now === targetGen ? cachedCulturesSource.now : null,
    provincesSources: provincesOverlayEnabledGen.now === targetGen ? cachedProvincesSources.now : null,
    municipalitiesSources:
      municipalitiesOverlayEnabledGen.now === targetGen ? cachedMunicipalitiesSources.now : null,
    volcanoesSource: volcanoesOverlayEnabledGen.now === targetGen ? cachedVolcanoesSource.now : null,
    seismicZonesSource: seismicOverlayEnabledGen.now === targetGen ? cachedSeismicZonesSource.now : null,
    faultLinesSource: seismicOverlayEnabledGen.now === targetGen ? cachedFaultLinesSource.now : null,
    cellsSource: cellsOverlayEnabledGen.now === targetGen ? cachedCellsSource.now : null,
    landUseSource: landUseOverlayEnabledGen.now === targetGen ? cachedLandUseSource.now : null,
    ruralSitesSource: landUseOverlayEnabledGen.now === targetGen ? cachedRuralSitesSource.now : null,
    naturalLandmarksSource: getNaturalLandmarksBundle(state).source,
  };

  // Stagger worker creation & structured-clone handoff across ticks so the coordinator stays
  // responsive to incoming tile requests, IDB lookups, and hit-tests.
  const targetPoolSize =
    poolMaxWorkersOverride.now !== null ? Math.min(POOL_SIZE, poolMaxWorkersOverride.now) : POOL_SIZE;
  for (let i = 0; i < targetPoolSize; i++) {
    const delayMs = i === 0 ? 0 : i * 28;
    const timer = setTimeout(() => {
      if (targetGen !== worldGeneration.now || currentState.now !== state || tilePipeline.now !== pipeline || poolDisabled.now) {
        return;
      }
      let slot = poolSlots.now[i];
      if (!slot) {
        const created = createPoolSlot();
        if (!created) return;
        poolSlots.now.push(created);
        slot = created;
      }
      if (slot.hydratingGen === targetGen) return;
      slot.hydratingGen = targetGen;
      slot.ready = false;
      slot.busyJob = null;
      releaseSlotCityClaims(slot);
      slot.worker.postMessage(initMsg);
    }, delayMs);
    poolHydrationTimers.now.push(timer);
  }
}

function jobBlockedByInFlightCity(job: PendingTileJob): boolean {
  if (job.overlappingSettlementIds.length === 0) return false;
  for (const sid of job.overlappingSettlementIds) {
    if (!cityGeometryCache.has(sid) && synthesizingCityIds.has(sid)) {
      return true;
    }
  }
  return false;
}

function popNextPendingJob(respectCityDedup: boolean): PendingTileJob | null {
  // Always serve visible tiles ahead of background prefetches, skipping cancelled/stale jobs.
  let bestIdx = -1;
  for (let i = 0; i < pendingTileQueue.length; i++) {
    const job = pendingTileQueue[i]!;
    if (job.worldGen !== worldGeneration.now || isJobCancelled(job.epoch, job.coordKey)) {
      pendingTileQueue.splice(i, 1);
      i--;
      continue;
    }
    if (respectCityDedup && jobBlockedByInFlightCity(job)) {
      continue;
    }
    if (job.priority === 'visible') {
      bestIdx = i;
      break;
    }
    if (bestIdx < 0) bestIdx = i;
  }
  if (bestIdx < 0) return null;
  return pendingTileQueue.splice(bestIdx, 1)[0] ?? null;
}

/** Starts the next pending tile jobs, then answers any hit test that waited for the tiles. */
export function drainTileQueue(): void {
  dispatchPendingTileJobs();
  settleHitIndexIfReady();
}

function dispatchPendingTileJobs(): void {
  if (!tilePipeline.now || pendingTileQueue.length === 0) return;

  const readySlots = poolSlots.now.filter((s) => s.ready && s.worldGen === worldGeneration.now);
  if (readySlots.length > 0) {
    for (const slot of readySlots) {
      if (slot.busyJob !== null) continue;
      const job = popNextPendingJob(true);
      if (!job) break;
      slot.busyJob = job;
      slot.claimedCityIds = [];
      for (const sid of job.overlappingSettlementIds) {
        if (!cityGeometryCache.has(sid) && !synthesizingCityIds.has(sid)) {
          synthesizingCityIds.add(sid);
          slot.claimedCityIds.push(sid);
        }
      }
      const req: TileWorkerRequest = {
        type: 'compileTile',
        jobId: job.jobId,
        worldGen: job.worldGen,
        coord: job.coord,
      };
      slot.worker.postMessage(req);
    }
    return;
  }

  // No pool worker ready yet (initial warm-up window, or nested workers unavailable):
  // compile one tile per tick on the coordinator so first tiles never wait for pool init.
  const job = popNextPendingJob(false);
  if (!job) return;
  try {
    const { payload } = tilePipeline.now.getTile(job.coord);
    if (!isJobCancelled(job.epoch, job.coordKey)) {
      deliverTilePayload(
        job.requestId,
        job.epoch,
        job.priority,
        payload,
        false,
        activeTileScopeKey.now,
      );
    }
  } catch (err) {
    postError(job.requestId, err);
  }
  if (pendingTileQueue.length > 0) {
    scheduleDrainTileQueue();
  }
}

let drainScheduled = false;
const drainChannel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
if (drainChannel) {
  drainChannel.port1.onmessage = () => {
    drainScheduled = false;
    drainTileQueue();
  };
}

/** Yields to incoming worker messages without hitting Chrome's 4 ms nested `setTimeout` clamping. */
function scheduleDrainTileQueue(): void {
  if (drainScheduled) return;
  drainScheduled = true;
  if (drainChannel) {
    drainChannel.port2.postMessage(null);
  } else {
    setTimeout(() => {
      drainScheduled = false;
      drainTileQueue();
    }, 0);
  }
}

/** Finds settlements whose bounding box overlaps `coord` (for z >= 7 city tiles). */
export function findOverlappingSettlements(pipeline: TilePipeline, coord: TileCoord): Settlement[] {
  if (coord.z < 7) return [];
  const bounds = tileXYToBounds(coord);
  const padLon = (bounds.maxLon - bounds.minLon) * 0.04;
  const padLat = (bounds.maxLat - bounds.minLat) * 0.04;
  return pipeline.settlementBboxIndex.searchBounds(
    bounds.minLon - padLon,
    bounds.minLat - padLat,
    bounds.maxLon + padLon,
    bounds.maxLat + padLat,
  );
}

/** Pre-hydrates any cached city geometries overlapping `coord` from IndexedDB before dispatching. */
export async function hydrateOverlappingCitiesFromCache(
  scopeKey: string,
  state: WorldState,
  candidates: Settlement[],
  gen: number,
): Promise<void> {
  if (candidates.length === 0) return;

  const missing: Array<{ settlement: Settlement; sig: string }> = [];
  for (const s of candidates) {
    if (s.realizedGeometry || cityGeometryCache.has(s.id)) continue;
    missing.push({ settlement: s, sig: computeSettlementSignature(state, s) });
  }
  if (missing.length === 0) return;

  const loaded = await Promise.all(
    missing.map(({ settlement, sig }) => tileCacheDb.loadCity(scopeKey, settlement.id, sig)),
  );
  if (gen !== worldGeneration.now) return;
  for (let i = 0; i < missing.length; i++) {
    const geom = loaded[i];
    if (!geom) continue;
    const sid = missing[i]!.settlement.id;
    if (!cityGeometryCache.has(sid)) {
      rememberCityGeometry(sid, geom, false);
      broadcastCityGeometry(sid, geom);
    }
  }
}
