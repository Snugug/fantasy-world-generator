import './init-worldgen.js';
import type {
  RealizedRuralSiteGeometry,
  RealizedSettlementGeometry,
  RuralSite,
  Settlement,
  TileCoord,
  WorldState,
} from '@fantasy-maps/core';
import {
  compileTileBundleWasm,
  fillPolygonsWasm,
  getWasmThreadPoolSize,
  labelAnchorsWasm,
  registerWorldJsbBytes,
  synthesizeRuralSiteGeometry,
  synthesizeSettlementGeometry,
} from '@fantasy-maps/worldgen';
import initWasm from '../../../worldgen/wasm/fmg_wasm.js';
import {
  setPolygonFiller,
  setLabelAnchorAccelerator,
  setTileBundleAccelerator,
  TilePipeline,
  type CompiledTilePayload,
  type SdfGlyphAtlas,
  type SubdivisionOverlaySources,
  type WorldGeoJsonCollections,
} from '@fantasy-maps/tiles';

setPolygonFiller(fillPolygonsWasm);
setTileBundleAccelerator(compileTileBundleWasm);
setLabelAnchorAccelerator(labelAnchorsWasm);

export type TileWorkerRequest =
  | {
      type: 'initWorld';
      worldGen: number;
      state: WorldState;
      glyphAtlas: SdfGlyphAtlas;
      precomputedSources: WorldGeoJsonCollections;
      worldJsbBytes?: Uint8Array;
      religionsSource?: GeoJSON.FeatureCollection | null;
      languagesSource?: GeoJSON.FeatureCollection | null;
      culturesSource?: GeoJSON.FeatureCollection | null;
      provincesSources?: SubdivisionOverlaySources | null;
      municipalitiesSources?: SubdivisionOverlaySources | null;
      volcanoesSource?: GeoJSON.FeatureCollection | null;
      seismicZonesSource?: GeoJSON.FeatureCollection | null;
      faultLinesSource?: GeoJSON.FeatureCollection | null;
      cellsSource?: GeoJSON.FeatureCollection | null;
      landUseSource?: GeoJSON.FeatureCollection | null;
      ruralSitesSource?: GeoJSON.FeatureCollection | null;
      naturalLandmarksSource?: GeoJSON.FeatureCollection | null;
    }
  | {
      type: 'setReligionsSource';
      worldGen: number;
      source: GeoJSON.FeatureCollection | null;
    }
  | {
      type: 'setLanguagesSource';
      worldGen: number;
      source: GeoJSON.FeatureCollection | null;
    }
  | {
      type: 'setCulturesSource';
      worldGen: number;
      source: GeoJSON.FeatureCollection | null;
    }
  | {
      type: 'setProvincesSources';
      worldGen: number;
      sources: SubdivisionOverlaySources | null;
    }
  | {
      type: 'setMunicipalitiesSources';
      worldGen: number;
      sources: SubdivisionOverlaySources | null;
    }
  | {
      type: 'setVolcanoesSource';
      worldGen: number;
      source: GeoJSON.FeatureCollection | null;
    }
  | {
      type: 'setSeismicSources';
      worldGen: number;
      zones: GeoJSON.FeatureCollection | null;
      faults: GeoJSON.FeatureCollection | null;
    }
  | {
      type: 'setCellsSource';
      worldGen: number;
      source: GeoJSON.FeatureCollection | null;
    }
  | {
      type: 'setLandUseSources';
      worldGen: number;
      landUse: GeoJSON.FeatureCollection | null;
      ruralSites: GeoJSON.FeatureCollection | null;
    }
  | {
      type: 'putCityGeometry';
      worldGen: number;
      settlementId: number;
      geometry: RealizedSettlementGeometry;
    }
  | {
      type: 'invalidateSettlement';
      worldGen: number;
      settlementId: number;
    }
  | {
      type: 'compileTile';
      jobId: number;
      worldGen: number;
      coord: TileCoord;
    };

export type TileWorkerResponse =
  | { type: 'ready'; worldGen: number; wasmMemoryBytes?: number }
  | {
      type: 'tileDone';
      jobId: number;
      worldGen: number;
      payload: CompiledTilePayload;
      newlySynthesized: Array<{ id: number; geometry: RealizedSettlementGeometry }>;
      wasmMemoryBytes?: number;
    }
  | { type: 'tileError'; jobId: number; worldGen: number; message: string };

let localWasmMemory: WebAssembly.Memory | null = null;

function readLocalWasmMemoryBytes(): number {
  return localWasmMemory?.buffer.byteLength ?? 0;
}

async function cacheLocalWasmMemory(): Promise<void> {
  if (localWasmMemory || getWasmThreadPoolSize() === 0) return;
  try {
    localWasmMemory = (await initWasm()).memory;
  } catch {
    // Ignore when WASM is unavailable (e.g. unit tests).
  }
}

void cacheLocalWasmMemory();

const MAX_CACHED_CITIES = 256;
const cityGeometryCache = new Map<number, RealizedSettlementGeometry>();
const MAX_CACHED_RURAL_SITES = 512;
const ruralSiteGeometryCache = new Map<number, RealizedRuralSiteGeometry>();

let activeWorldGen = -1;
let pipeline: TilePipeline | null = null;
let currentNewlySynthesized: Array<{ id: number; geometry: RealizedSettlementGeometry }> = [];

function resolveRuralSiteGeometry(
  state: WorldState,
  site: RuralSite,
): RealizedRuralSiteGeometry {
  const cached = ruralSiteGeometryCache.get(site.id);
  if (cached) {
    ruralSiteGeometryCache.delete(site.id);
    ruralSiteGeometryCache.set(site.id, cached);
    return cached;
  }
  const synthesized = synthesizeRuralSiteGeometry(state, site);
  ruralSiteGeometryCache.set(site.id, synthesized);
  if (ruralSiteGeometryCache.size > MAX_CACHED_RURAL_SITES) {
    const oldestKey = ruralSiteGeometryCache.keys().next().value as number;
    ruralSiteGeometryCache.delete(oldestKey);
  }
  return synthesized;
}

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
  currentNewlySynthesized.push({ id: settlement.id, geometry: synthesized });
  return synthesized;
}

type InitWorldRequest = Extract<TileWorkerRequest, { type: 'initWorld' }>;
type CompileTileRequest = Extract<TileWorkerRequest, { type: 'compileTile' }>;
type WorldUpdateRequest = Exclude<TileWorkerRequest, InitWorldRequest | CompileTileRequest>;

function initWorld(msg: InitWorldRequest): void {
  activeWorldGen = msg.worldGen;
  cityGeometryCache.clear();
  ruralSiteGeometryCache.clear();
  if (msg.worldJsbBytes) {
    registerWorldJsbBytes(msg.state, msg.worldJsbBytes);
  }
  pipeline = new TilePipeline(msg.state, msg.glyphAtlas, resolveSettlementGeometry, {
    precomputedSources: msg.precomputedSources,
    religionsSource: msg.religionsSource ?? null,
    languagesSource: msg.languagesSource ?? null,
    culturesSource: msg.culturesSource ?? null,
    provincesSources: msg.provincesSources ?? null,
    municipalitiesSources: msg.municipalitiesSources ?? null,
    volcanoesSource: msg.volcanoesSource ?? null,
    seismicZonesSource: msg.seismicZonesSource ?? null,
    faultLinesSource: msg.faultLinesSource ?? null,
    cellsSource: msg.cellsSource ?? null,
    landUseSource: msg.landUseSource ?? null,
    ruralSitesSource: msg.ruralSitesSource ?? null,
    naturalLandmarksSource: msg.naturalLandmarksSource ?? null,
    resolveRuralSiteGeometry,
  });
  const ready: TileWorkerResponse = {
    type: 'ready',
    worldGen: msg.worldGen,
    wasmMemoryBytes: readLocalWasmMemoryBytes(),
  };
  self.postMessage(ready);
}

/** Applies an overlay source or city geometry update for the active world; others are stale. */
function applyWorldUpdate(msg: WorldUpdateRequest): void {
  if (msg.worldGen !== activeWorldGen) return;
  if (msg.type === 'putCityGeometry') {
    cityGeometryCache.set(msg.settlementId, msg.geometry);
    if (cityGeometryCache.size > MAX_CACHED_CITIES) {
      const oldestKey = cityGeometryCache.keys().next().value as number;
      cityGeometryCache.delete(oldestKey);
    }
    return;
  }
  if (msg.type === 'invalidateSettlement') {
    cityGeometryCache.delete(msg.settlementId);
    return;
  }
  if (!pipeline) return;
  switch (msg.type) {
    case 'setReligionsSource': return pipeline.setReligionsSource(msg.source);
    case 'setLanguagesSource': return pipeline.setLanguagesSource(msg.source);
    case 'setCulturesSource': return pipeline.setCulturesSource(msg.source);
    case 'setProvincesSources': return pipeline.setProvincesSources(msg.sources);
    case 'setMunicipalitiesSources': return pipeline.setMunicipalitiesSources(msg.sources);
    case 'setVolcanoesSource': return pipeline.setVolcanoesSource(msg.source);
    case 'setSeismicSources': return pipeline.setSeismicSources(msg.zones, msg.faults);
    case 'setCellsSource': return pipeline.setCellsSource(msg.source);
    case 'setLandUseSources': return pipeline.setLandUseSources(msg.landUse, msg.ruralSites);
  }
}

function replyTileError(msg: CompileTileRequest, message: string): void {
  const err: TileWorkerResponse = { type: 'tileError', jobId: msg.jobId, worldGen: msg.worldGen, message };
  self.postMessage(err);
}

function compileTile(msg: CompileTileRequest): void {
  if (!pipeline || msg.worldGen !== activeWorldGen) {
    replyTileError(msg, 'Tile worker world generation mismatch');
    return;
  }
  currentNewlySynthesized = [];
  const { payload, transferables } = pipeline.getTile(msg.coord);
  const newlySynthesized = currentNewlySynthesized;
  currentNewlySynthesized = [];
  const done: TileWorkerResponse = {
    type: 'tileDone',
    jobId: msg.jobId,
    worldGen: msg.worldGen,
    payload,
    newlySynthesized,
    wasmMemoryBytes: readLocalWasmMemoryBytes(),
  };
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(done, transferables);
}

self.onmessage = (event: MessageEvent<TileWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'initWorld') initWorld(msg);
    else if (msg.type === 'compileTile') compileTile(msg);
    else applyWorldUpdate(msg);
  } catch (err) {
    if (msg.type === 'compileTile') replyTileError(msg, err instanceof Error ? err.message : String(err));
  }
};
