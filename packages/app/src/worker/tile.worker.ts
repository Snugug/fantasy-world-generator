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
  buildTerrainFieldTileWasm,
  compileRiverLinesTileWasm,
  compileRiverWaterTileWasm,
  compileStaticVectorTileWasm,
  compileTileBundleWasm,
  earcutWasm,
  preTriangulateRiversWasm,
  registerWorldJsbBytes,
  synthesizeRuralSiteGeometry,
  synthesizeSettlementGeometry,
} from '@fantasy-maps/worldgen';
import {
  seedPreTriangulatedRivers,
  setEarcutAccelerator,
  setRiverLineTileAccelerator,
  setRiverTriangulateAccelerator,
  setRiverWaterTileAccelerator,
  setStaticVectorTileAccelerator,
  setTerrainTileAccelerator,
  setTileBundleAccelerator,
  TilePipeline,
  type CompiledTilePayload,
  type PreTriangulatedRiverPoly,
  type SdfGlyphAtlas,
  type SubdivisionOverlaySources,
  type TerrainCacheSnapshot,
  type WorldGeoJsonCollections,
} from '@fantasy-maps/tiles';

setTerrainTileAccelerator(buildTerrainFieldTileWasm);
setEarcutAccelerator(earcutWasm);
setRiverTriangulateAccelerator(preTriangulateRiversWasm);
setRiverWaterTileAccelerator(compileRiverWaterTileWasm);
setRiverLineTileAccelerator(compileRiverLinesTileWasm);
setStaticVectorTileAccelerator(compileStaticVectorTileWasm);
setTileBundleAccelerator(compileTileBundleWasm);

export type TileWorkerRequest =
  | {
      type: 'initWorld';
      worldGen: number;
      state: WorldState;
      glyphAtlas: SdfGlyphAtlas;
      precomputedSources: WorldGeoJsonCollections;
      terrainSnapshot?: TerrainCacheSnapshot;
      worldJsbBytes?: Uint8Array;
      preTriangulatedRivers?: readonly PreTriangulatedRiverPoly[];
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
  | { type: 'ready'; worldGen: number }
  | {
      type: 'tileDone';
      jobId: number;
      worldGen: number;
      payload: CompiledTilePayload;
      newlySynthesized: Array<{ id: number; geometry: RealizedSettlementGeometry }>;
    }
  | { type: 'tileError'; jobId: number; worldGen: number; message: string };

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

self.onmessage = (event: MessageEvent<TileWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'initWorld') {
      activeWorldGen = msg.worldGen;
      cityGeometryCache.clear();
      ruralSiteGeometryCache.clear();
      if (msg.worldJsbBytes) {
        registerWorldJsbBytes(msg.state, msg.worldJsbBytes);
      }
      if (msg.preTriangulatedRivers) {
        seedPreTriangulatedRivers(msg.state, msg.preTriangulatedRivers);
      }
      pipeline = new TilePipeline(msg.state, msg.glyphAtlas, resolveSettlementGeometry, {
        precomputedSources: msg.precomputedSources,
        terrainSnapshot: msg.terrainSnapshot,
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
      const ready: TileWorkerResponse = { type: 'ready', worldGen: msg.worldGen };
      self.postMessage(ready);
      return;
    }

    if (msg.type === 'setReligionsSource') {
      if (msg.worldGen !== activeWorldGen || !pipeline) return;
      pipeline.setReligionsSource(msg.source);
      return;
    }

    if (msg.type === 'setLanguagesSource') {
      if (msg.worldGen !== activeWorldGen || !pipeline) return;
      pipeline.setLanguagesSource(msg.source);
      return;
    }

    if (msg.type === 'setCulturesSource') {
      if (msg.worldGen !== activeWorldGen || !pipeline) return;
      pipeline.setCulturesSource(msg.source);
      return;
    }

    if (msg.type === 'setProvincesSources') {
      if (msg.worldGen !== activeWorldGen || !pipeline) return;
      pipeline.setProvincesSources(msg.sources);
      return;
    }

    if (msg.type === 'setMunicipalitiesSources') {
      if (msg.worldGen !== activeWorldGen || !pipeline) return;
      pipeline.setMunicipalitiesSources(msg.sources);
      return;
    }

    if (msg.type === 'setVolcanoesSource') {
      if (msg.worldGen !== activeWorldGen || !pipeline) return;
      pipeline.setVolcanoesSource(msg.source);
      return;
    }

    if (msg.type === 'setSeismicSources') {
      if (msg.worldGen !== activeWorldGen || !pipeline) return;
      pipeline.setSeismicSources(msg.zones, msg.faults);
      return;
    }

    if (msg.type === 'setCellsSource') {
      if (msg.worldGen !== activeWorldGen || !pipeline) return;
      pipeline.setCellsSource(msg.source);
      return;
    }

    if (msg.type === 'setLandUseSources') {
      if (msg.worldGen !== activeWorldGen || !pipeline) return;
      pipeline.setLandUseSources(msg.landUse, msg.ruralSites);
      return;
    }

    if (msg.type === 'putCityGeometry') {
      if (msg.worldGen !== activeWorldGen) return;
      cityGeometryCache.set(msg.settlementId, msg.geometry);
      if (cityGeometryCache.size > MAX_CACHED_CITIES) {
        const oldestKey = cityGeometryCache.keys().next().value as number;
        cityGeometryCache.delete(oldestKey);
      }
      return;
    }

    if (msg.type === 'invalidateSettlement') {
      if (msg.worldGen !== activeWorldGen) return;
      cityGeometryCache.delete(msg.settlementId);
      return;
    }

    if (msg.type === 'compileTile') {
      if (!pipeline || msg.worldGen !== activeWorldGen) {
        const err: TileWorkerResponse = {
          type: 'tileError',
          jobId: msg.jobId,
          worldGen: msg.worldGen,
          message: 'Tile worker world generation mismatch',
        };
        self.postMessage(err);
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
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(done, transferables);
    }
  } catch (err) {
    if (msg.type === 'compileTile') {
      const reply: TileWorkerResponse = {
        type: 'tileError',
        jobId: msg.jobId,
        worldGen: msg.worldGen,
        message: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(reply);
    }
  }
};
