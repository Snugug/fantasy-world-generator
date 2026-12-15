// `installActiveWorldPipeline`, `keepWorld`, `beginWorldRequest`, `transportWorker`, `postProgress`, `postError` and what goes with them.
import type { LoadStage, WorkerResponse } from '../protocol.js';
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
import {
  cacheKeyOf,
  getNaturalLandmarksBundle,
  latestWorldRequestId,
  pendingSave,
  postGenerated,
  resolvedTileVersion,
  reuseNaturalLandmarksBundle,
  SAVE_DELAY_MS,
  stages,
  timed,
  transportBuild,
  transportJobId,
} from './handle-tile-request.js';
import {
  activeRecipeKey,
  activeTileScopeKey,
  activeWorldComplete,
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
  cellsOverlayActive,
  cellsOverlayEnabledGen,
  cityGeometryCache,
  clearCulturePatchTimer,
  clearLanguagePatchTimer,
  clearPoolHydrationTimers,
  clearReligionPatchTimer,
  culturesOverlayActive,
  culturesOverlayEnabledGen,
  currentState,
  editRevision,
  firstTilesReady,
  landUseOverlayActive,
  landUseOverlayEnabledGen,
  languagesOverlayActive,
  languagesOverlayEnabledGen,
  municipalitiesOverlayActive,
  municipalitiesOverlayEnabledGen,
  pendingTileQueue,
  poolSlots,
  provincesOverlayActive,
  provincesOverlayEnabledGen,
  religionsOverlayActive,
  religionsOverlayEnabledGen,
  resolveRuralSiteGeometry,
  resolveSettlementGeometry,
  ruralSiteGeometryCache,
  seismicOverlayActive,
  seismicOverlayEnabledGen,
  spatialIndex,
  synthesizingCityIds,
  tileCacheDb,
  tilePipeline,
  volcanoesOverlayActive,
  volcanoesOverlayEnabledGen,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { WorldState } from '@fantasy-maps/core';
import { TilePipeline } from '@fantasy-maps/tiles';
import { hydrateDeferredWorldGeometry } from '@fantasy-maps/worldgen';

export function installActiveWorldPipeline(
  state: WorldState,
  pipeline: TilePipeline,
  recipeKey: string | undefined,
  complete: boolean,
  preserveReligionsSource = false,
  preserveLanguagesSource = false,
  preserveCulturesSource = false,
  preserveProvincesSources = false,
  preserveMunicipalitiesSources = false,
  preserveTectonicSources = false,
  preserveCellsSource = false,
  preserveLandUseSources = false,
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
  if (preserveReligionsSource && religionsOverlayActive.now && cachedReligionsSource.now) {
    religionsOverlayEnabledGen.now = worldGeneration.now;
  } else {
    cachedReligionsSource.now = null;
    religionsOverlayEnabledGen.now = -1;
  }
  clearLanguagePatchTimer();
  if (preserveLanguagesSource && languagesOverlayActive.now && cachedLanguagesSource.now) {
    languagesOverlayEnabledGen.now = worldGeneration.now;
  } else {
    cachedLanguagesSource.now = null;
    languagesOverlayEnabledGen.now = -1;
  }
  clearCulturePatchTimer();
  if (preserveCulturesSource && culturesOverlayActive.now && cachedCulturesSource.now) {
    culturesOverlayEnabledGen.now = worldGeneration.now;
  } else {
    cachedCulturesSource.now = null;
    culturesOverlayEnabledGen.now = -1;
  }
  clearProvincePatchTimer();
  if (preserveProvincesSources && provincesOverlayActive.now && cachedProvincesSources.now) {
    provincesOverlayEnabledGen.now = worldGeneration.now;
  } else {
    cachedProvincesSources.now = null;
    provincesOverlayEnabledGen.now = -1;
  }
  clearMunicipalityPatchTimer();
  if (preserveMunicipalitiesSources && municipalitiesOverlayActive.now && cachedMunicipalitiesSources.now) {
    municipalitiesOverlayEnabledGen.now = worldGeneration.now;
  } else {
    cachedMunicipalitiesSources.now = null;
    municipalitiesOverlayEnabledGen.now = -1;
  }
  if (preserveTectonicSources && volcanoesOverlayActive.now && cachedVolcanoesSource.now) {
    volcanoesOverlayEnabledGen.now = worldGeneration.now;
  } else {
    cachedVolcanoesSource.now = null;
    volcanoesOverlayEnabledGen.now = -1;
  }
  if (preserveTectonicSources && seismicOverlayActive.now && (cachedSeismicZonesSource.now || cachedFaultLinesSource.now)) {
    seismicOverlayEnabledGen.now = worldGeneration.now;
  } else {
    cachedSeismicZonesSource.now = null;
    cachedFaultLinesSource.now = null;
    seismicOverlayEnabledGen.now = -1;
  }
  if (preserveCellsSource && cellsOverlayActive.now && cachedCellsSource.now) {
    cellsOverlayEnabledGen.now = worldGeneration.now;
  } else {
    cachedCellsSource.now = null;
    cellsOverlayEnabledGen.now = -1;
  }
  if (preserveLandUseSources && landUseOverlayActive.now && (cachedLandUseSource.now || cachedRuralSitesSource.now)) {
    landUseOverlayEnabledGen.now = worldGeneration.now;
  } else {
    cachedLandUseSource.now = null;
    cachedRuralSitesSource.now = null;
    landUseOverlayEnabledGen.now = -1;
  }
  editRevision.now = 0;
  pendingTileQueue.length = 0;
  synthesizingCityIds.clear();
  clearPoolHydrationTimers();
  for (const slot of poolSlots.now) {
    slot.ready = false;
    slot.busyJob = null;
    releaseSlotCityClaims(slot);
  }
  activeWorldComplete.now = complete;
  currentState.now = state;
  tilePipeline.now = pipeline;
  spatialIndex.now = null;
  firstTilesReady.now = false;
  activeWorldFromCache.now = fromCache;
  tileCacheDb.setFlushPaused(true);
  activeRecipeKey.now = recipeKey;
  activeTileScopeKey.now = complete
    ? buildTileScopeKey(resolvedTileVersion.now, recipeKey, state, true, pipeline.glyphAtlas, editRevision.now)
    : null;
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

export const transportWorker: { now: Worker | null } = { now: null };

export function postProgress(requestId: number, stage: LoadStage, phase: 'start' | 'end', elapsedMs: number): void {
  const response: WorkerResponse = { type: 'progress', requestId, stage, phase, elapsedMs };
  self.postMessage(response);
}

export function postError(requestId: number, err: unknown): void {
  const response: WorkerResponse = { type: 'error', requestId, message: err instanceof Error ? err.message : String(err) };
  self.postMessage(response);
}

/** Swaps in the finished world of request `requestId` and builds it for display. */
export function adoptCompleteWorld(requestId: number, state: WorldState, planningMs: number): void {
  if (requestId !== transportJobId.now || !transportBuild.now) return;
  const build = transportBuild.now;
  transportJobId.now = -1;
  transportBuild.now = null;
  postProgress(requestId, 'transport-networks', 'end', planningMs);
  const prevPipeline = tilePipeline.now;
  const reusableAtlas = prevPipeline?.glyphAtlas;
  const preservedReligions = religionsOverlayActive.now ? cachedReligionsSource.now : null;
  const preservedLanguages = languagesOverlayActive.now ? cachedLanguagesSource.now : null;
  const preservedCultures = culturesOverlayActive.now ? cachedCulturesSource.now : null;
  const preservedProvinces = provincesOverlayActive.now ? cachedProvincesSources.now : null;
  const preservedMunicipalities = municipalitiesOverlayActive.now ? cachedMunicipalitiesSources.now : null;
  const preservedVolcanoes = volcanoesOverlayActive.now ? cachedVolcanoesSource.now : null;
  const preservedSeismicZones = seismicOverlayActive.now ? cachedSeismicZonesSource.now : null;
  const preservedFaultLines = seismicOverlayActive.now ? cachedFaultLinesSource.now : null;
  const preservedCells = cellsOverlayActive.now ? cachedCellsSource.now : null;
  const preservedLandUse = landUseOverlayActive.now ? cachedLandUseSource.now : null;
  const preservedRuralSites = landUseOverlayActive.now ? cachedRuralSitesSource.now : null;
  reuseNaturalLandmarksBundle(currentState.now, state);
  const nat = getNaturalLandmarksBundle(state);
  cityGeometryCache.clear();
  ruralSiteGeometryCache.clear();
  const nextPipeline = timed(requestId, 'tile-pipeline', () =>
    new TilePipeline(state, reusableAtlas, resolveSettlementGeometry, {
      reuseStaticFrom: prevPipeline ?? undefined,
      religionsSource: preservedReligions,
      languagesSource: preservedLanguages,
      culturesSource: preservedCultures,
      provincesSources: preservedProvinces,
      municipalitiesSources: preservedMunicipalities,
      volcanoesSource: preservedVolcanoes,
      seismicZonesSource: preservedSeismicZones,
      faultLinesSource: preservedFaultLines,
      cellsSource: preservedCells,
      landUseSource: preservedLandUse,
      ruralSitesSource: preservedRuralSites,
      naturalLandmarksSource: nat.source,
      extraAtlasChars: nat.extraChars,
      resolveRuralSiteGeometry,
    }),
  );
  installActiveWorldPipeline(
    state,
    nextPipeline,
    build.cacheKey,
    true,
    Boolean(preservedReligions),
    Boolean(preservedLanguages),
    Boolean(preservedCultures),
    Boolean(preservedProvinces),
    Boolean(preservedMunicipalities),
    Boolean(preservedVolcanoes || preservedSeismicZones || preservedFaultLines),
    Boolean(preservedCells),
    Boolean(preservedLandUse || preservedRuralSites),
  );
  // Finished, it is the base world later Width and Latitude/Regime changes start from.
  stages.keep(build.worldSeed, build.params, state);
  postGenerated(requestId, build.type, state, nextPipeline, true);
  keepWorld(requestId, build.cacheKey, state);
}
