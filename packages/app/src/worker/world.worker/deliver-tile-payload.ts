// `clearProvincePatchTimer`, `clearMunicipalityPatchTimer`, `clearVolcanoesPatchTimer`, `clearSeismicPatchTimer`, `clearLandUsePatchTimer`, `clearCellsPatchTimer` and what goes with them.
import type { WorkerResponse } from '../protocol.js';
import { collectTileTransferables } from '../tile-cache-db.js';
import type { TileWorkerRequest } from '../tile.worker.js';
import {
  cachedVoronoiTopo,
  cachedVoronoiTopoGen,
  culturesOverlayEnabledGen,
  languagesOverlayEnabledGen,
  minActiveEpoch,
  municipalitiesOverlayEnabledGen,
  pendingCellsPatchTimer,
  pendingLandUsePatchTimer,
  pendingMunicipalityPatchTimer,
  pendingProvincePatchTimer,
  pendingSeismicPatchTimer,
  pendingVolcanoesPatchTimer,
  type PoolSlot,
  poolSlots,
  provincesOverlayEnabledGen,
  religionsOverlayEnabledGen,
  seismicOverlayEnabledGen,
  synthesizingCityIds,
  tileCacheDb,
  tilePipeline,
  volcanoesOverlayEnabledGen,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { RealizedSettlementGeometry, WorldState } from '@fantasy-maps/core';
import { buildVoronoiTopology, type CompiledTilePayload, type VoronoiTopology } from '@fantasy-maps/tiles';

export function clearProvincePatchTimer(): void {
  if (pendingProvincePatchTimer.now !== null) {
    clearTimeout(pendingProvincePatchTimer.now);
    pendingProvincePatchTimer.now = null;
  }
}

export function clearMunicipalityPatchTimer(): void {
  if (pendingMunicipalityPatchTimer.now !== null) {
    clearTimeout(pendingMunicipalityPatchTimer.now);
    pendingMunicipalityPatchTimer.now = null;
  }
}

export function clearVolcanoesPatchTimer(): void {
  if (pendingVolcanoesPatchTimer.now !== null) {
    clearTimeout(pendingVolcanoesPatchTimer.now);
    pendingVolcanoesPatchTimer.now = null;
  }
}

export function clearSeismicPatchTimer(): void {
  if (pendingSeismicPatchTimer.now !== null) {
    clearTimeout(pendingSeismicPatchTimer.now);
    pendingSeismicPatchTimer.now = null;
  }
}

export function clearLandUsePatchTimer(): void {
  if (pendingLandUsePatchTimer.now !== null) {
    clearTimeout(pendingLandUsePatchTimer.now);
    pendingLandUsePatchTimer.now = null;
  }
}

export function clearCellsPatchTimer(): void {
  if (pendingCellsPatchTimer.now !== null) {
    clearTimeout(pendingCellsPatchTimer.now);
    pendingCellsPatchTimer.now = null;
  }
}

export function getOrBuildVoronoiTopology(state: WorldState, gen: number): VoronoiTopology {
  if (cachedVoronoiTopo.now && cachedVoronoiTopoGen.now === gen) {
    return cachedVoronoiTopo.now;
  }
  cachedVoronoiTopo.now = buildVoronoiTopology(state);
  cachedVoronoiTopoGen.now = gen;
  return cachedVoronoiTopo.now;
}

const LAZY_POLYGON_KEYS = new Set([
  'religions',
  'languages',
  'cultures',
  'provinces',
  'municipalities',
  'seismic-zones',
]);

const LAZY_LINE_KEYS = new Set(['province-borders', 'municipality-borders', 'fault-lines', 'cells']);

const LAZY_SYMBOL_KEYS = new Set(['province-labels', 'municipality-labels', 'volcanoes']);

function stripKeys<T>(dict: Record<string, T>, excluded: ReadonlySet<string>): Record<string, T> {
  let hasExcluded = false;
  for (const k of excluded) {
    if (k in dict) {
      hasExcluded = true;
      break;
    }
  }
  if (!hasExcluded) return dict;
  const copy: Record<string, T> = {};
  for (const [k, v] of Object.entries(dict)) {
    if (!excluded.has(k)) copy[k] = v;
  }
  return copy;
}

function withoutLazyOverlayLayers(payload: CompiledTilePayload): CompiledTilePayload {
  const polygons = stripKeys(payload.polygons, LAZY_POLYGON_KEYS);
  const lines = stripKeys(payload.lines, LAZY_LINE_KEYS);
  const symbols = stripKeys(payload.symbols, LAZY_SYMBOL_KEYS);
  if (polygons === payload.polygons && lines === payload.lines && symbols === payload.symbols) {
    return payload;
  }
  return { ...payload, polygons, lines, symbols };
}

export function releaseSlotCityClaims(slot: PoolSlot): void {
  for (const sid of slot.claimedCityIds) {
    synthesizingCityIds.delete(sid);
  }
  slot.claimedCityIds = [];
}

export function broadcastCityGeometry(
  settlementId: number,
  geometry: RealizedSettlementGeometry,
  skipSlot?: PoolSlot,
): void {
  const gen = worldGeneration.now;
  for (const slot of poolSlots.now) {
    if (slot === skipSlot || !slot.ready || slot.worldGen !== gen) continue;
    const msg: TileWorkerRequest = {
      type: 'putCityGeometry',
      worldGen: gen,
      settlementId,
      geometry,
    };
    slot.worker.postMessage(msg);
  }
}

export function deliverTilePayload(
  requestId: number,
  epoch: number,
  priority: 'visible' | 'prefetch',
  payload: CompiledTilePayload,
  fromCache: boolean,
  persistScopeKey: string | null,
): void {
  if (epoch < minActiveEpoch.now) return;
  if (!fromCache && persistScopeKey) {
    tileCacheDb.queueTileSave(persistScopeKey, withoutLazyOverlayLayers(payload));
  }
  // Ensure every delivered tile (IDB cache hit, in-flight pool worker, or inline compile)
  // carries any active lazy overlay layers for this world.
  if (religionsOverlayEnabledGen.now === worldGeneration.now && tilePipeline.now && !payload.polygons.religions) {
    payload.polygons.religions = tilePipeline.now.compileReligionsTile(payload.coord).buffer;
  }
  if (languagesOverlayEnabledGen.now === worldGeneration.now && tilePipeline.now && !payload.polygons.languages) {
    payload.polygons.languages = tilePipeline.now.compileLanguagesTile(payload.coord).buffer;
  }
  if (culturesOverlayEnabledGen.now === worldGeneration.now && tilePipeline.now && !payload.polygons.cultures) {
    payload.polygons.cultures = tilePipeline.now.compileCulturesTile(payload.coord).buffer;
  }
  if (provincesOverlayEnabledGen.now === worldGeneration.now && tilePipeline.now && !payload.polygons.provinces) {
    const patch = tilePipeline.now.compileProvincesTile(payload.coord);
    Object.assign(payload.polygons, patch.polygons);
    Object.assign(payload.lines, patch.lines);
    Object.assign(payload.symbols, patch.symbols);
  }
  if (
    municipalitiesOverlayEnabledGen.now === worldGeneration.now &&
    tilePipeline.now &&
    !payload.polygons.municipalities
  ) {
    const patch = tilePipeline.now.compileMunicipalitiesTile(payload.coord);
    Object.assign(payload.polygons, patch.polygons);
    Object.assign(payload.lines, patch.lines);
    Object.assign(payload.symbols, patch.symbols);
  }
  if (volcanoesOverlayEnabledGen.now === worldGeneration.now && tilePipeline.now && !payload.symbols.volcanoes) {
    payload.symbols.volcanoes = tilePipeline.now.compileVolcanoesTile(payload.coord).buffer;
  }
  if (
    seismicOverlayEnabledGen.now === worldGeneration.now &&
    tilePipeline.now &&
    (!payload.polygons['seismic-zones'] || !payload.lines['fault-lines'])
  ) {
    const compiled = tilePipeline.now.compileSeismicTile(payload.coord);
    payload.polygons['seismic-zones'] = compiled.zones;
    payload.lines['fault-lines'] = compiled.faults;
  }
  const transferables = collectTileTransferables(payload);
  const response: WorkerResponse = {
    type: 'tile',
    requestId,
    epoch,
    payload,
    priority,
    fromCache,
  };
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(response, transferables);
}
