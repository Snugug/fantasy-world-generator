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
import { buildWorld, dropTransportJob, openKeptWorld } from './open-kept-world.js';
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

/** Acts on one request from the page. */
export function handleRequest(msg: WorkerRequest): void {
  const args: HandleRequestArgs = { msg };
  if (msg.type === 'cancelBelowZoom') {
    minActiveEpoch.now = Math.max(minActiveEpoch.now, msg.minEpoch);
    for (const ep of [...cancelledKeysByEpoch.keys()]) {
      if (ep < minActiveEpoch.now) cancelledKeysByEpoch.delete(ep);
    }
    return;
  }
  if (msg.type === 'cancelTiles') {
    if (msg.epoch < minActiveEpoch.now || msg.coords.length === 0) return;
    let set = cancelledKeysByEpoch.get(msg.epoch);
    if (!set) {
      set = new Set();
      cancelledKeysByEpoch.set(msg.epoch, set);
    }
    for (const c of msg.coords) {
      set.add(tileCoordKey(c));
    }
    return;
  }
  if (msg.type === 'prewarmSettlement') {
    const handleRequestPrewarmSettlementOut = handleRequestPrewarmSettlement(args);
    if (handleRequestPrewarmSettlementOut === 'return') return;
  }
  if (msg.type === 'invalidateRegion') {
    editRevision.now++;
    if (activeTileScopeKey.now) {
      void tileCacheDb.invalidateRegion(activeTileScopeKey.now, msg.bounds);
    }
    return;
  }
  if (msg.type === 'invalidateSettlement') {
    const handleRequestInvalidateSettlementOut = handleRequestInvalidateSettlement(args);
    if (handleRequestInvalidateSettlementOut === 'return') return;
  }
  if (msg.type === 'restore') {
    beginWorldRequest(msg.requestId);
    dropTransportJob();
    const { requestId, worldSeed, params } = msg;
    openKeptWorld(requestId, msg.cacheKey, 'generate', { worldSeed, params }, () => {
      const miss: WorkerResponse = { type: 'cacheMiss', requestId };
      self.postMessage(miss);
    });
    return;
  }
  if (msg.type === 'generate' || msg.type === 'rescale' || msg.type === 'recomputeClimate') {
    beginWorldRequest(msg.requestId);
    cityGeometryCache.clear();
    // The store sends nothing while a world's transport is being planned; if a request arrives
    // all the same, that plan is for a world being replaced, and is dropped.
    dropTransportJob();
    // Settings built before (going back to a seed, or reopening) open the world kept for them.
    openKeptWorld(msg.requestId, msg.cacheKey, msg.type, msg, () => buildWorld(msg));
    return;
  }
  if (msg.type === 'requestTile') {
    handleTileRequest(msg);
    return;
  }
  if (msg.type === 'enableReligionsOverlay') {
    const handleRequestEnableReligionsOverlayOut = handleRequestEnableReligionsOverlay(args);
    if (handleRequestEnableReligionsOverlayOut === 'return') return;
  }
  if (msg.type === 'enableLanguagesOverlay') {
    const handleRequestEnableLanguagesOverlayOut = handleRequestEnableLanguagesOverlay(args);
    if (handleRequestEnableLanguagesOverlayOut === 'return') return;
  }
  if (msg.type === 'enableCulturesOverlay') {
    const handleRequestEnableCulturesOverlayOut = handleRequestEnableCulturesOverlay(args);
    if (handleRequestEnableCulturesOverlayOut === 'return') return;
  }
  if (msg.type === 'enableProvincesOverlay') {
    const handleRequestEnableProvincesOverlayOut = handleRequestEnableProvincesOverlay(args);
    if (handleRequestEnableProvincesOverlayOut === 'return') return;
  }
  if (msg.type === 'enableMunicipalitiesOverlay') {
    const handleRequestEnableMunicipalitiesOverlayOut = handleRequestEnableMunicipalitiesOverlay(args);
    if (handleRequestEnableMunicipalitiesOverlayOut === 'return') return;
  }
  if (msg.type === 'enableVolcanoesOverlay') {
    const handleRequestEnableVolcanoesOverlayOut = handleRequestEnableVolcanoesOverlay(args);
    if (handleRequestEnableVolcanoesOverlayOut === 'return') return;
  }
  if (msg.type === 'enableSeismicOverlay') {
    const handleRequestEnableSeismicOverlayOut = handleRequestEnableSeismicOverlay(args);
    if (handleRequestEnableSeismicOverlayOut === 'return') return;
  }
  if (msg.type === 'enableCellsOverlay') {
    const handleRequestEnableCellsOverlayOut = handleRequestEnableCellsOverlay(args);
    if (handleRequestEnableCellsOverlayOut === 'return') return;
  }
  if (msg.type === 'enableLandUseOverlay') {
    const handleRequestEnableLandUseOverlayOut = handleRequestEnableLandUseOverlay(args);
    if (handleRequestEnableLandUseOverlayOut === 'return') return;
  }
  if (msg.type === 'firstTilesReady') {
    firstTilesReady.now = true;
    if (currentState.now) {
      hydrateDeferredWorldGeometry(currentState.now);
    }
    tileCacheDb.setFlushPaused(false);
    if (poolHydrationDeferredGen.now === worldGeneration.now) {
      ensurePoolHydratedForCurrentWorld();
    }
    return;
  }
  if (msg.type === 'hitTest') {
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
    return;
  }
  if (msg.type === 'requestCityA11y') {
    const handleRequestRequestCityA11yOut = handleRequestRequestCityA11y(args);
    if (handleRequestRequestCityA11yOut === 'return') return;
  }
}
