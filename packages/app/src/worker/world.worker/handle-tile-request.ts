// `handleTileRequest`, `timed`, `generateWithProgress`, `postGenerated`, `transportJobId`, `PipelineRequest` and what goes with them.
import {
  computePolityGeoSummaries,
  computeTerritoryGeographySummaries,
  extractNaturalLandmarks,
} from '../../lib/map-a11y/worker-helpers.js';
import type { LoadStage, WorkerGenerationMode, WorkerRequest, WorkerResponse } from '../protocol.js';
import { buildTileScopeKey } from '../tile-cache-db.js';
import { WorldStages } from '../world-stages.js';
import { deliverTilePayload } from './deliver-tile-payload.js';
import {
  drainTileQueue,
  ensurePoolHydratedForCurrentWorld,
  findOverlappingSettlements,
  hydrateOverlappingCitiesFromCache,
} from './ensure-pool-hydrated-for-current-world.js';
import {
  activeRecipeKey,
  activeTileScopeKey,
  activeWorldFromCache,
  cancelledKeysByEpoch,
  currentState,
  editRevision,
  firstTilesReady,
  isJobCancelled,
  minActiveEpoch,
  nextTileJobId,
  pendingTileQueue,
  tileCacheDb,
  tileCoordKey,
  tilePipeline,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { WorldState } from '@fantasy-maps/core';
import {
  decodeWorldFromJsb,
  generateWorld,
  generateWorldAsync,
  getCachedWorldJsbBytes,
  getWorldJsbBytes,
  hasResidentWorldHandle,
  hydrateDeferredWorldGeometry,
  recomputeWorldClimate,
  rescaleWorldState,
} from '@fantasy-maps/worldgen';
import {
  buildNaturalLandmarksGeoJsonSource,
  prewarmDefaultSdfGlyphs,
  type TilePipeline,
} from '@fantasy-maps/tiles';
import tileVersion from 'virtual:tile-cache-version';
import worldVersion from 'virtual:world-cache-version';

export function handleTileRequest(msg: Extract<WorkerRequest, { type: 'requestTile' }>): void {
  if (!tilePipeline.now || !currentState.now || msg.epoch < minActiveEpoch.now) return;
  const coordKey = tileCoordKey(msg.coord);
  // A fresh request for a previously cancelled tile un-cancels it for this epoch.
  cancelledKeysByEpoch.get(msg.epoch)?.delete(coordKey);
  const priority = msg.priority ?? 'visible';
  const gen = worldGeneration.now;
  const scopeKey = activeTileScopeKey.now;
  const state = currentState.now;
  const pipeline = tilePipeline.now;
  if (msg.coord.z >= 7) {
    hydrateDeferredWorldGeometry(state);
  }

  const enqueueCompile = (overlappingSettlementIds: number[]): void => {
    if (gen !== worldGeneration.now || isJobCancelled(msg.epoch, coordKey)) return;
    ensurePoolHydratedForCurrentWorld();
    pendingTileQueue.push({
      jobId: nextTileJobId.now++,
      requestId: msg.requestId,
      epoch: msg.epoch,
      worldGen: gen,
      coord: msg.coord,
      coordKey,
      priority,
      overlappingSettlementIds,
    });
    drainTileQueue();
  };

  if (!scopeKey || (!activeWorldFromCache.now && !firstTilesReady.now)) {
    const candidates = findOverlappingSettlements(pipeline, msg.coord);
    enqueueCompile(candidates.filter((s) => !s.realizedGeometry).map((s) => s.id));
    return;
  }

  void tileCacheDb.loadTile(scopeKey, msg.coord).then((cached) => {
    if (gen !== worldGeneration.now || isJobCancelled(msg.epoch, coordKey)) return;
    if (cached) {
      deliverTilePayload(msg.requestId, msg.epoch, priority, cached, true, null);
      return;
    }
    const candidates = findOverlappingSettlements(pipeline, msg.coord);
    const overlappingIds = candidates.filter((s) => !s.realizedGeometry).map((s) => s.id);
    if (candidates.length > 0) {
      void hydrateOverlappingCitiesFromCache(scopeKey, state, candidates, gen).then(() => {
        enqueueCompile(overlappingIds);
      });
    } else {
      enqueueCompile(overlappingIds);
    }
  });
}

// --- World Lifecycle & Caching ---

export function timed<T>(requestId: number, stage: LoadStage, run: () => T): T {
  const post = (phase: 'start' | 'end', elapsedMs: number) => {
    const response: WorkerResponse = { type: 'progress', requestId, stage, phase, elapsedMs };
    self.postMessage(response);
  };
  const t0 = performance.now();
  post('start', 0);
  const result = run();
  post('end', performance.now() - t0);
  return result;
}

function generateWithProgress(
  requestId: number,
  options: Parameters<typeof generateWorld>[0],
  stopBeforeTransport = false,
): WorldState {
  const starts = new Map<LoadStage, number>();
  return generateWorld(options, {
    stopBeforeTransport,
    onProgress: (e) => {
      const now = performance.now();
      if (e.phase === 'start') starts.set(e.stage, now);
      const response: WorkerResponse = {
        type: 'progress',
        requestId,
        stage: e.stage,
        phase: e.phase,
        elapsedMs: e.phase === 'start' ? 0 : now - (starts.get(e.stage) ?? now),
      };
      self.postMessage(response);
    },
  });
}

function generateWithProgressAsync(
  requestId: number,
  options: Parameters<typeof generateWorld>[0],
  stopBeforeTransport = false,
): Promise<WorldState> {
  const starts = new Map<LoadStage, number>();
  return generateWorldAsync(options, {
    stopBeforeTransport,
    deferHeavyGeometry: true,
    onIdleWhilePoolBoots: prewarmDefaultSdfGlyphs,
    onProgress: (e) => {
      const now = performance.now();
      if (e.phase === 'start') starts.set(e.stage, now);
      const response: WorkerResponse = {
        type: 'progress',
        requestId,
        stage: e.stage,
        phase: e.phase,
        elapsedMs: e.phase === 'start' ? 0 : now - (starts.get(e.stage) ?? now),
      };
      self.postMessage(response);
    },
  });
}

const naturalLandmarksCache = new WeakMap<
  WorldState,
  {
    extracted: ReturnType<typeof extractNaturalLandmarks>;
    source: GeoJSON.FeatureCollection;
    extraChars: string;
  }
>();

export function getNaturalLandmarksBundle(state: WorldState) {
  const cached = naturalLandmarksCache.get(state);
  if (cached) return cached;
  const extracted = extractNaturalLandmarks(state);
  const source = buildNaturalLandmarksGeoJsonSource(extracted.naturalLandmarks);
  const extraChars = extracted.naturalLandmarks.map((lm) => lm.name).join('');
  const entry = { extracted, source, extraChars };
  naturalLandmarksCache.set(state, entry);
  return entry;
}

/** Shares an already-extracted natural-landmarks bundle when adopting transport-completed state. */
export function reuseNaturalLandmarksBundle(from: WorldState | null, to: WorldState): void {
  if (!from || from === to) return;
  const cached = naturalLandmarksCache.get(from);
  if (cached) naturalLandmarksCache.set(to, cached);
}

export function postGenerated(
  requestId: number,
  mode: WorkerGenerationMode,
  state: WorldState,
  pipeline: TilePipeline,
  complete = true,
): void {
  const polityGeo = computePolityGeoSummaries(state);
  const { naturalLandmarks, lakeNames, lakeOutlines, volcanoSacredReligionIds } =
    getNaturalLandmarksBundle(state).extracted;
  const response: WorkerResponse = {
    type: 'generated',
    requestId,
    mode,
    complete,
    summary: {
      meta: state.meta,
      polities: state.polities,
      provinces: state.provinces ?? [],
      municipalities: state.municipalities ?? [],
      polityGeo,
      territoryGeography: computeTerritoryGeographySummaries(state, polityGeo, naturalLandmarks),
      cultures: state.cultures,
      architecturalSpheres: state.architecturalSpheres ?? [],
      religions: state.religions,
      languages: state.languages,
      namebaseNames: Object.fromEntries(state.namebases.map((nb) => [nb.id, nb.name])),
      hasTectonics: (state.tectonicPlates?.length ?? 0) > 0,
      volcanoes: state.volcanoes ?? [],
      volcanoSacredReligionIds,
      naturalLandmarks,
      lakeNames,
      lakeOutlines,
      ruralSites: state.ruralSites ?? [],
      settlements: state.settlements,
      riverCount: state.rivers.length,
      routeCount: state.routes.length,
      glyphAtlas: pipeline.glyphAtlas,
    },
  };
  self.postMessage(response);
}

/** The request whose transport networks are being planned; a finished world for any other is dropped. */
export const transportJobId = { now: -1 };

/** A pipeline request: the world of `worldSeed` and `params`; its `type` only labels progress. */
export type PipelineRequest = Extract<WorkerRequest, { type: WorkerGenerationMode }>;

/** The world whose transport networks are being planned: its request's settings, label and key. */
export const transportBuild: { now: Pick<PipelineRequest, 'worldSeed' | 'params' | 'type' | 'cacheKey'> | null } = { now: null };

/** The request whose world is being built, for the progress its stages report. */
export const buildingRequestId = { now: -1 };

/**
 * Every world is built from its settings by one fixed route (base, then Width, then
 * Latitude/Regime), resuming from the latest world of each stage it keeps: identical settings
 * give the identical world, whatever order they were changed in.
 */
export const stages = new WorldStages({
  generate: (seed, params, o) =>
    generateWithProgress(buildingRequestId.now, { worldSeed: seed, ...params }, o?.stopBeforeTransport),
  generateAsync: (seed, params, o) =>
    generateWithProgressAsync(buildingRequestId.now, { worldSeed: seed, ...params }, o?.stopBeforeTransport),
  rescale: (state, mapWidthKm) => void timed(buildingRequestId.now, 'remap', () => rescaleWorldState(state, mapWidthKm)),
  climate: (state, o) => void timed(buildingRequestId.now, 'climate', () => recomputeWorldClimate(state, o)),
  clone: (state) => {
    hydrateDeferredWorldGeometry(state);
    return structuredClone(state);
  },
  snapshot: (state) => getCachedWorldJsbBytes(state) ?? (hasResidentWorldHandle(state) ? getWorldJsbBytes(state) : undefined),
  restore: (bytes) => decodeWorldFromJsb(bytes),
});

/** The newest request that makes or opens a world: an answer for an older one is dropped. */
export const latestWorldRequestId = { now: -1 };

export const pendingSave: { now: ReturnType<typeof setTimeout> | undefined } = { now: undefined! };

/** How long after a world is shown it is written to the cache: after its first tiles are out. */
export const SAVE_DELAY_MS = 1500;

/**
 * The fingerprint of the generator's source worlds are kept under. A build carries its own; on the
 * dev server the source can change under a running page, so the server is asked for it as it is now.
 */
const versionNow: Promise<string> = import.meta.env.DEV
  ? fetch('/__world-cache-version', { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : worldVersion))
      .catch(() => worldVersion)
  : Promise.resolve(worldVersion);

export const cacheKeyOf = async (recipeKey: string): Promise<string> => `${await versionNow}|${recipeKey}`;

/** Fingerprint of core + generator + tiles source for compiled tile and city caching. */
export const resolvedTileVersion: { now: string } = { now: tileVersion };

export const tileVersionNow: Promise<string> = import.meta.env.DEV
  ? fetch('/__tile-cache-version', { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : tileVersion))
      .catch(() => tileVersion)
  : Promise.resolve(tileVersion);

void tileVersionNow.then((v) => {
  resolvedTileVersion.now = v;
  if (currentState.now && tilePipeline.now && activeTileScopeKey.now !== null) {
    activeTileScopeKey.now = buildTileScopeKey(v, activeRecipeKey.now, currentState.now, true, tilePipeline.now.glyphAtlas, editRevision.now);
  }
});
