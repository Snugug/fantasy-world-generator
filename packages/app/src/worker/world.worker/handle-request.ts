// `handleRequest`.
import type { WorkerRequest, WorkerResponse } from '../protocol.js';
import { handleRequestEnableCellsOverlay } from './enable-cells-overlay.js';
import { handleRequestEnableCulturesOverlay } from './enable-cultures-overlay.js';
import { handleRequestEnableLandUseOverlay } from './enable-land-use-overlay.js';
import { handleRequestEnableLanguagesOverlay } from './enable-languages-overlay.js';
import { handleRequestEnableMunicipalitiesOverlay } from './enable-municipalities-overlay.js';
import { handleRequestEnableProvincesOverlay } from './enable-provinces-overlay.js';
import { handleRequestEnableReligionsOverlay } from './enable-religions-overlay.js';
import { handleRequestEnableSeismicOverlay } from './enable-seismic-overlay.js';
import { handleRequestEnableVolcanoesOverlay } from './enable-volcanoes-overlay.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  ensurePoolHydratedForCurrentWorld,
  poolHydrationDeferredGen,
} from './ensure-pool-hydrated-for-current-world.js';
import { handleTileRequest } from './handle-tile-request.js';
import { beginWorldRequest } from './install-active-world-pipeline.js';
import { handleRequestInvalidateSettlement } from './invalidate-settlement.js';
import { buildWorld, openKeptWorld } from './open-kept-world.js';
import { handleRequestPrewarmSettlement } from './prewarm-settlement.js';
import { handleRequestRequestCityA11y } from './request-city-a11y.js';
import {
  activeTileScopeKey,
  cancelledKeysByEpoch,
  cityGeometryCache,
  currentState,
  editRevision,
  firstTilesReady,
  minActiveEpoch,
  pendingTileQueue,
  poolSlots,
  resolveRuralSiteGeometry,
  resolveSettlementGeometry,
  spatialIndex,
  tileCacheDb,
  tileCoordKey,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import { SpatialQueryEngine } from '@fantasy-maps/tiles';
import { hydrateDeferredWorldGeometry } from '@fantasy-maps/worldgen';

type RequestOf<T extends WorkerRequest['type']> = Extract<WorkerRequest, { type: T }>;

/** Requests handled by their own module, each given the request as `HandleRequestArgs`. */
const DELEGATED: Partial<Record<WorkerRequest['type'], (args: HandleRequestArgs) => unknown>> = {
  prewarmSettlement: handleRequestPrewarmSettlement,
  invalidateSettlement: handleRequestInvalidateSettlement,
  enableReligionsOverlay: handleRequestEnableReligionsOverlay,
  enableLanguagesOverlay: handleRequestEnableLanguagesOverlay,
  enableCulturesOverlay: handleRequestEnableCulturesOverlay,
  enableProvincesOverlay: handleRequestEnableProvincesOverlay,
  enableMunicipalitiesOverlay: handleRequestEnableMunicipalitiesOverlay,
  enableVolcanoesOverlay: handleRequestEnableVolcanoesOverlay,
  enableSeismicOverlay: handleRequestEnableSeismicOverlay,
  enableCellsOverlay: handleRequestEnableCellsOverlay,
  enableLandUseOverlay: handleRequestEnableLandUseOverlay,
  requestCityA11y: handleRequestRequestCityA11y,
};

/** Acts on one request from the page. */
export function handleRequest(msg: WorkerRequest): void {
  switch (msg.type) {
    case 'cancelBelowZoom':
      return cancelBelowZoom(msg);
    case 'cancelTiles':
      return cancelTiles(msg);
    case 'invalidateRegion':
      editRevision.now++;
      if (activeTileScopeKey.now) void tileCacheDb.invalidateRegion(activeTileScopeKey.now, msg.bounds);
      return;
    case 'restore':
      return restoreWorld(msg);
    case 'generate':
    case 'rescale':
    case 'recomputeClimate':
      beginWorldRequest(msg.requestId);
      cityGeometryCache.clear();
      // Settings built before (going back to a seed, or reopening) open the world kept for them.
      openKeptWorld(msg.requestId, msg.cacheKey, msg.type, msg, () => buildWorld(msg));
      return;
    case 'requestTile':
      return handleTileRequest(msg);
    case 'firstTilesReady':
      return onFirstTilesReady();
    case 'hitTest':
      return hitTest(msg);
    default:
      DELEGATED[msg.type]?.({ msg });
  }
}

function cancelBelowZoom(msg: RequestOf<'cancelBelowZoom'>): void {
  minActiveEpoch.now = Math.max(minActiveEpoch.now, msg.minEpoch);
  for (const ep of [...cancelledKeysByEpoch.keys()]) {
    if (ep < minActiveEpoch.now) cancelledKeysByEpoch.delete(ep);
  }
}

function cancelTiles(msg: RequestOf<'cancelTiles'>): void {
  if (msg.epoch < minActiveEpoch.now || msg.coords.length === 0) return;
  let set = cancelledKeysByEpoch.get(msg.epoch);
  if (!set) {
    set = new Set();
    cancelledKeysByEpoch.set(msg.epoch, set);
  }
  for (const c of msg.coords) {
    set.add(tileCoordKey(c));
  }
}

function restoreWorld(msg: RequestOf<'restore'>): void {
  beginWorldRequest(msg.requestId);
  const { requestId, worldSeed, params } = msg;
  openKeptWorld(requestId, msg.cacheKey, 'generate', { worldSeed, params }, () => {
    const miss: WorkerResponse = { type: 'cacheMiss', requestId };
    self.postMessage(miss);
  });
}

function onFirstTilesReady(): void {
  firstTilesReady.now = true;
  if (currentState.now) {
    hydrateDeferredWorldGeometry(currentState.now);
  }
  tileCacheDb.setFlushPaused(false);
  if (poolHydrationDeferredGen.now === worldGeneration.now) {
    ensurePoolHydratedForCurrentWorld();
  }
}

function hitTest(msg: RequestOf<'hitTest'>): void {
  if (!spatialIndex.now) {
    // Never stall initial visible tile compilation or first paint to build the RBush spatial index.
    if (
      !firstTilesReady.now ||
      !currentState.now ||
      pendingTileQueue.length > 0 ||
      poolSlots.now.some((s) => s.busyJob !== null)
    ) {
      const empty: WorkerResponse = { type: 'hitResult', requestId: msg.requestId, result: null };
      self.postMessage(empty);
      return;
    }
    spatialIndex.now = new SpatialQueryEngine(
      currentState.now,
      resolveSettlementGeometry,
      resolveRuralSiteGeometry,
    );
  }
  const result = spatialIndex.now.queryFeaturesAt(msg.lon, msg.lat, msg.zoom);
  const response: WorkerResponse = {
    type: 'hitResult',
    requestId: msg.requestId,
    result,
  };
  self.postMessage(response);
}
