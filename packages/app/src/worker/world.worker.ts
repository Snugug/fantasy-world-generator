import type {
  RealizedSettlementGeometry,
  Settlement,
  WorldState,
} from '@fantasy-maps/core';
import {
  generateWorld,
  recomputeWorldClimate,
  rescaleWorldState,
  rotateWorldState,
  synthesizeSettlementGeometry,
} from '@fantasy-maps/generator';
import {
  invalidateWorldTerrainCache,
  SpatialQueryEngine,
  TilePipeline,
} from '@fantasy-maps/tiles';
import type { LoadStage, WorkerGenerationMode, WorkerRequest, WorkerResponse } from './protocol.js';
import {
  computePolityGeoSummaries,
  extractCityA11yDetails,
} from '../lib/map-a11y/worker-helpers.js';

const MAX_CACHED_CITIES = 24;
const cityGeometryCache = new Map<number, RealizedSettlementGeometry>();

function resolveSettlementGeometry(
  state: WorldState,
  settlement: Settlement,
): RealizedSettlementGeometry {
  if (settlement.realizedGeometry) return settlement.realizedGeometry;
  const cached = cityGeometryCache.get(settlement.id);
  if (cached) {
    cityGeometryCache.delete(settlement.id);
    cityGeometryCache.set(settlement.id, cached);
    return cached;
  }
  const synthesized = synthesizeSettlementGeometry(state, settlement);
  cityGeometryCache.set(settlement.id, synthesized);
  if (cityGeometryCache.size > MAX_CACHED_CITIES) {
    const oldestKey = cityGeometryCache.keys().next().value as number;
    cityGeometryCache.delete(oldestKey);
  }
  return synthesized;
}

let currentState: WorldState | null = null;
let tilePipeline: TilePipeline | null = null;
let spatialIndex: SpatialQueryEngine | null = null;
let minActiveEpoch = 0;

function timed<T>(requestId: number, stage: LoadStage, run: () => T): T {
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
): WorldState {
  const starts = new Map<LoadStage, number>();
  return generateWorld(options, {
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

function postGenerated(
  requestId: number,
  mode: WorkerGenerationMode,
  state: WorldState,
  pipeline: TilePipeline,
): void {
  const response: WorkerResponse = {
    type: 'generated',
    requestId,
    mode,
    summary: {
      meta: state.meta,
      polities: state.polities,
      polityGeo: computePolityGeoSummaries(state),
      cultures: state.cultures,
      settlements: state.settlements,
      riverCount: state.rivers.length,
      routeCount: state.routes.length,
      glyphAtlas: pipeline.glyphAtlas,
    },
  };
  self.postMessage(response);
}

/**
 * A restore-replay step whose world is not shown: skip the tile pipeline and the
 * spatial index (the last step builds them) and drop any built for an older world.
 */
function postReplayed(requestId: number, mode: WorkerGenerationMode): void {
  cityGeometryCache.clear();
  tilePipeline = null;
  spatialIndex = null;
  const response: WorkerResponse = { type: 'replayed', requestId, mode };
  self.postMessage(response);
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'cancelBelowZoom') {
      minActiveEpoch = Math.max(minActiveEpoch, msg.minEpoch);
      return;
    }

    if (msg.type === 'generate') {
      cityGeometryCache.clear();
      const state = generateWithProgress(msg.requestId, { worldSeed: msg.worldSeed, ...msg.params });
      currentState = state;
      if (msg.deferBuild) return postReplayed(msg.requestId, msg.type);
      tilePipeline = timed(
        msg.requestId,
        'tile-pipeline',
        () => new TilePipeline(state, undefined, resolveSettlementGeometry),
      );
      spatialIndex = timed(
        msg.requestId,
        'spatial-index',
        () => new SpatialQueryEngine(state, resolveSettlementGeometry),
      );
      postGenerated(msg.requestId, 'generate', currentState, tilePipeline);
      return;
    }

    if (msg.type === 'rescale' || msg.type === 'recomputeClimate' || msg.type === 'rotate') {
      cityGeometryCache.clear();
      if (!currentState) {
        if (msg.type === 'rescale') {
          currentState = generateWorld({ worldSeed: 2026, mapWidthKm: msg.mapWidthKm });
        } else if (msg.type === 'recomputeClimate') {
          currentState = generateWorld({
            worldSeed: 2026,
            climateBand: msg.climateBand,
            temperatureOffsetC: msg.temperatureOffsetC,
          });
        } else {
          currentState = generateWorld({
            worldSeed: 2026,
            rotationQuarterTurns: msg.quarterTurnsCw ?? 1,
          });
        }
        tilePipeline = new TilePipeline(currentState, undefined, resolveSettlementGeometry);
        spatialIndex = new SpatialQueryEngine(currentState, resolveSettlementGeometry);
        postGenerated(msg.requestId, msg.type, currentState, tilePipeline);
        return;
      }

      const reusableAtlas = tilePipeline?.glyphAtlas;
      const state = currentState;
      timed(msg.requestId, msg.type === 'recomputeClimate' ? 'climate' : 'remap', () => {
        if (msg.type === 'rescale') {
          rescaleWorldState(state, msg.mapWidthKm);
        } else if (msg.type === 'recomputeClimate') {
          recomputeWorldClimate(state, {
            climateBand: msg.climateBand,
            temperatureOffsetC: msg.temperatureOffsetC,
          });
        } else {
          rotateWorldState(state, msg.quarterTurnsCw ?? 1);
        }
      });
      invalidateWorldTerrainCache(state);
      if (msg.deferBuild) return postReplayed(msg.requestId, msg.type);

      tilePipeline = timed(
        msg.requestId,
        'tile-pipeline',
        () => new TilePipeline(state, reusableAtlas, resolveSettlementGeometry),
      );
      spatialIndex = timed(
        msg.requestId,
        'spatial-index',
        () => new SpatialQueryEngine(state, resolveSettlementGeometry),
      );
      postGenerated(msg.requestId, msg.type, currentState, tilePipeline);
      return;
    }

    if (msg.type === 'requestTile') {
      if (!tilePipeline || msg.epoch < minActiveEpoch) return;
      const { payload, transferables } = tilePipeline.getTile(msg.coord);
      const response: WorkerResponse = {
        type: 'tile',
        requestId: msg.requestId,
        epoch: msg.epoch,
        payload,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(response, transferables);
      return;
    }

    if (msg.type === 'hitTest') {
      if (!spatialIndex) return;
      const result = spatialIndex.queryFeaturesAt(msg.lon, msg.lat, msg.zoom);
      const response: WorkerResponse = {
        type: 'hitResult',
        requestId: msg.requestId,
        result,
      };
      self.postMessage(response);
      return;
    }

    if (msg.type === 'requestCityA11y') {
      if (!currentState || msg.epoch < minActiveEpoch) return;
      const settlement = currentState.settlements.find((s) => s.id === msg.settlementId);
      if (!settlement) return;
      const geom = resolveSettlementGeometry(currentState, settlement);
      const { wards, landmarks } = extractCityA11yDetails(
        settlement,
        geom,
        currentState.meta.planetRadiusMeters,
      );
      const response: WorkerResponse = {
        type: 'cityA11y',
        requestId: msg.requestId,
        epoch: msg.epoch,
        settlementId: msg.settlementId,
        wards,
        landmarks,
      };
      self.postMessage(response);
      return;
    }
  } catch (err) {
    const reqId = 'requestId' in msg ? msg.requestId : 0;
    const response: WorkerResponse = {
      type: 'error',
      requestId: reqId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
