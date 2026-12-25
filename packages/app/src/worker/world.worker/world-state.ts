import type { RealizedSettlementGeometry, Settlement, WorldState } from '@fantasy-maps/core';
import {
  computePolityGeoSummaries,
  computeTerritoryGeographySummaries,
  decodeWorldFromJsb,
  extractNaturalLandmarks,
  generateWorld,
  generateWorldAsync,
  getCachedWorldJsbBytes,
  getWorldJsbBytes,
  hasResidentWorldHandle,
  hydrateDeferredWorldGeometry,
  recomputeWorldClimate,
  releaseWorld,
  rescaleWorldState,
  synthesizeSettlementGeometry,
} from '@fantasy-maps/worldgen';
import worldVersion from 'virtual:world-cache-version';
import { prewarmDefaultSdfGlyphs, type SdfGlyphAtlas } from '../../lib/renderer/sdf-glyph-atlas.js';
import type { LoadStage, WorkerGenerationMode, WorkerRequest, WorkerResponse } from '../protocol.js';
import { saveCachedWorld } from '../world-cache.js';
import { WorldStages } from '../world-stages.js';
import { attachWorldToRenderer } from './renderer-host.js';

const MAX_CACHED_CITIES = 256;
const SAVE_DELAY_MS = 1500;

export type PipelineRequest = Extract<WorkerRequest, { type: WorkerGenerationMode }>;

export const currentState: { now: WorldState | null } = { now: null };
export const worldGeneration = { now: 0 };
export const editRevision = { now: 0 };
export const buildingRequestId = { now: -1 };
export const latestWorldRequestId = { now: -1 };
export const cityGeometryCache = new Map<number, RealizedSettlementGeometry>();

const cityGeometryState: { now: WorldState | null } = { now: null };
const pendingSave: { now: ReturnType<typeof setTimeout> | undefined } = { now: undefined };

const naturalLandmarksCache = new WeakMap<
  WorldState,
  { extracted: ReturnType<typeof extractNaturalLandmarks>; extraChars: string }
>();

const versionNow: Promise<string> = import.meta.env.DEV
  ? fetch('/__world-cache-version', { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : worldVersion))
      .catch(() => worldVersion)
  : Promise.resolve(worldVersion);

export const cacheKeyOf = async (recipeKey: string): Promise<string> =>
  `${await versionNow}|${recipeKey}`;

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

function generateWithProgressAsync(
  requestId: number,
  options: Parameters<typeof generateWorld>[0],
): Promise<WorldState> {
  const starts = new Map<LoadStage, number>();
  return generateWorldAsync(options, {
    deferHeavyGeometry: true,
    warmRenderer: true,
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

export const stages = new WorldStages({
  generate: (seed, params) =>
    generateWithProgress(buildingRequestId.now, { worldSeed: seed, ...params }),
  generateAsync: (seed, params) =>
    generateWithProgressAsync(buildingRequestId.now, { worldSeed: seed, ...params }),
  rescale: (state, mapWidthKm) =>
    void timed(buildingRequestId.now, 'remap', () => rescaleWorldState(state, mapWidthKm)),
  climate: (state, o) =>
    void timed(buildingRequestId.now, 'climate', () => recomputeWorldClimate(state, o)),
  clone: (state) => {
    hydrateDeferredWorldGeometry(state);
    return structuredClone(state);
  },
  snapshot: (state) =>
    getCachedWorldJsbBytes(state) ??
    (hasResidentWorldHandle(state) ? getWorldJsbBytes(state) : undefined),
  restore: (bytes) => decodeWorldFromJsb(bytes),
});

export function getNaturalLandmarksBundle(state: WorldState) {
  const cached = naturalLandmarksCache.get(state);
  if (cached) return cached;
  const extracted = extractNaturalLandmarks(state);
  const extraChars = extracted.naturalLandmarks.map((lm) => lm.name).join('');
  const entry = { extracted, extraChars };
  naturalLandmarksCache.set(state, entry);
  return entry;
}

export function resolveSettlementGeometry(
  state: WorldState,
  settlement: Settlement,
): RealizedSettlementGeometry {
  if (settlement.realizedGeometry) return settlement.realizedGeometry;
  hydrateDeferredWorldGeometry(state);
  if (cityGeometryState.now !== state) {
    cityGeometryState.now = state;
    cityGeometryCache.clear();
  }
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

export function installActiveWorld(state: WorldState, glyphAtlas: SdfGlyphAtlas): void {
  const prev = currentState.now;
  worldGeneration.now++;
  editRevision.now = 0;
  currentState.now = state;
  cityGeometryState.now = state;
  cityGeometryCache.clear();
  attachWorldToRenderer(state, glyphAtlas);
  if (prev && prev !== state) {
    releaseWorld(prev);
  }
}

export function postGenerated(
  requestId: number,
  mode: WorkerGenerationMode,
  state: WorldState,
  glyphAtlas: SdfGlyphAtlas,
): void {
  const polityGeo = computePolityGeoSummaries(state);
  const { naturalLandmarks, lakeNames, lakeOutlines, volcanoSacredReligionIds } =
    getNaturalLandmarksBundle(state).extracted;
  const response: WorkerResponse = {
    type: 'generated',
    requestId,
    mode,
    summary: {
      meta: state.meta,
      polities: state.polities,
      provinces: state.provinces ?? [],
      municipalities: state.municipalities ?? [],
      polityGeo,
      territoryGeography: computeTerritoryGeographySummaries(state),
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
      glyphAtlas,
    },
  };
  self.postMessage(response);
}

export function keepWorld(
  requestId: number,
  recipeKey: string | undefined,
  state: WorldState,
): void {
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

export function beginWorldRequest(requestId: number): void {
  latestWorldRequestId.now = requestId;
  clearTimeout(pendingSave.now);
  pendingSave.now = undefined;
}

export function postError(requestId: number, err: unknown): void {
  const response: WorkerResponse = {
    type: 'error',
    requestId,
    message: err instanceof Error ? err.message : String(err),
  };
  self.postMessage(response);
}
