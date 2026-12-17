// `installActiveWorldPipeline`, `keepWorld`, `beginWorldRequest`, `postError` and what goes with them.
import type { WorkerResponse } from '../protocol.js';
import { buildTileScopeKey } from '../tile-cache-db.js';
import { saveCachedWorld } from '../world-cache.js';
import {
  clearCellsPatchTimer,
  clearLandUsePatchTimer,
  clearMunicipalityPatchTimer,
  clearProvincePatchTimer,
  clearSeismicPatchTimer,
  clearVolcanoesPatchTimer,
  releaseSlotCityClaims,
} from './deliver-tile-payload.js';
import { cacheKeyOf, latestWorldRequestId, pendingSave, resolvedTileVersion, SAVE_DELAY_MS } from './handle-tile-request.js';
import {
  activeRecipeKey,
  activeTileScopeKey,
  activeWorldFromCache,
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
  cachedVoronoiTopo,
  cachedVoronoiTopoGen,
  cellsOverlayEnabledGen,
  clearCulturePatchTimer,
  clearLanguagePatchTimer,
  clearPoolHydrationTimers,
  clearReligionPatchTimer,
  culturesOverlayEnabledGen,
  currentState,
  editRevision,
  firstTilesReady,
  landUseOverlayEnabledGen,
  languagesOverlayEnabledGen,
  municipalitiesOverlayEnabledGen,
  pendingTileQueue,
  poolSlots,
  provincesOverlayEnabledGen,
  religionsOverlayEnabledGen,
  seismicOverlayEnabledGen,
  spatialIndex,
  synthesizingCityIds,
  tileCacheDb,
  tilePipeline,
  volcanoesOverlayEnabledGen,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { WorldState } from '@fantasy-maps/core';
import type { TilePipeline } from '@fantasy-maps/tiles';
import { hydrateDeferredWorldGeometry } from '@fantasy-maps/worldgen';

export function installActiveWorldPipeline(
  state: WorldState,
  pipeline: TilePipeline,
  recipeKey: string | undefined,
  fromCache = false,
): void {
  worldGeneration.now++;
  cachedVoronoiTopo.now = null;
  cachedVoronoiTopoGen.now = -1;
  clearReligionPatchTimer();
  clearVolcanoesPatchTimer();
  clearSeismicPatchTimer();
  clearCellsPatchTimer();
  clearLandUsePatchTimer();
  clearLanguagePatchTimer();
  clearCulturePatchTimer();
  clearProvincePatchTimer();
  clearMunicipalityPatchTimer();
  dropOverlaySources();
  editRevision.now = 0;
  pendingTileQueue.length = 0;
  synthesizingCityIds.clear();
  clearPoolHydrationTimers();
  for (const slot of poolSlots.now) {
    slot.ready = false;
    slot.busyJob = null;
    releaseSlotCityClaims(slot);
  }
  currentState.now = state;
  tilePipeline.now = pipeline;
  spatialIndex.now = null;
  firstTilesReady.now = false;
  activeWorldFromCache.now = fromCache;
  tileCacheDb.setFlushPaused(true);
  activeRecipeKey.now = recipeKey;
  activeTileScopeKey.now = buildTileScopeKey(resolvedTileVersion.now, recipeKey, state, pipeline.glyphAtlas, editRevision.now);
}

/** Forgets every overlay source built for the world being replaced. */
function dropOverlaySources(): void {
  cachedReligionsSource.now = null;
  religionsOverlayEnabledGen.now = -1;
  cachedLanguagesSource.now = null;
  languagesOverlayEnabledGen.now = -1;
  cachedCulturesSource.now = null;
  culturesOverlayEnabledGen.now = -1;
  cachedProvincesSources.now = null;
  provincesOverlayEnabledGen.now = -1;
  cachedMunicipalitiesSources.now = null;
  municipalitiesOverlayEnabledGen.now = -1;
  cachedVolcanoesSource.now = null;
  volcanoesOverlayEnabledGen.now = -1;
  cachedSeismicZonesSource.now = null;
  cachedFaultLinesSource.now = null;
  seismicOverlayEnabledGen.now = -1;
  cachedCellsSource.now = null;
  cellsOverlayEnabledGen.now = -1;
  cachedLandUseSource.now = null;
  cachedRuralSitesSource.now = null;
  landUseOverlayEnabledGen.now = -1;
}

/** Keeps the finished world `state` under `recipeKey`, once the first tiles are out and if it is still the world shown. */
export function keepWorld(requestId: number, recipeKey: string | undefined, state: WorldState): void {
  if (recipeKey === undefined) return;
  pendingSave.now = setTimeout(() => {
    pendingSave.now = undefined;
    void cacheKeyOf(recipeKey).then((key) => {
      if (requestId === latestWorldRequestId.now && currentState.now === state) {
        hydrateDeferredWorldGeometry(state);
        void saveCachedWorld(key, state);
      }
    });
  }, SAVE_DELAY_MS);
}

/** Notes a new request that makes or opens a world; a save still waiting is for a world being replaced or edited. */
export function beginWorldRequest(requestId: number): void {
  latestWorldRequestId.now = requestId;
  clearTimeout(pendingSave.now);
  pendingSave.now = undefined;
}

export function postError(requestId: number, err: unknown): void {
  const response: WorkerResponse = { type: 'error', requestId, message: err instanceof Error ? err.message : String(err) };
  self.postMessage(response);
}
