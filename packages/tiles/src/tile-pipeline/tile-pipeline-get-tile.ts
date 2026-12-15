// `tilePipelineGetTile`.
import { compileCityAdjustedMacroLines, compileCityTileLayers, type MacroTransitSource } from '../city-tile.js';
import { extrudeVtLines, type LineGpuBuffers } from '../line-buffer.js';
import { type PolygonGpuBuffers, triangulateVtPolygons, type VtLikeFeature } from '../polygon-buffer.js';
import { compileRiverLinesTile } from '../river-line-buffer.js';
import { compileRiverWaterTile } from '../river-water-buffer.js';
import { createSymbolCollisionTree, layoutTileSymbols, type SymbolGpuBuffers } from '../symbol-buffer.js';
import { buildTerrainFieldTile } from '../terrain-tile.js';
import {
  type CompiledTilePayload,
  LINE_SOURCES,
  MACRO_TRANSIT_SOURCES,
  POLYGON_SOURCES,
} from './collect-world-atlas-charset.js';
import {
  getStaticVectorTileAccelerator,
  getTileBundleAccelerator,
  STATIC_LINE_LAYERS,
} from './static-vector-accel.js';
import type { TilePipeline } from './tile-pipeline.js';
import type { TileCoord } from '@fantasy-maps/core';
import type geojsonvt from 'geojson-vt';

/** `TilePipeline.getTile`. */
export function tilePipelineGetTile(self: TilePipeline, coord: TileCoord): { payload: CompiledTilePayload; transferables: ArrayBuffer[] } {
  const bundleAccel = getTileBundleAccelerator();
  const bundle = bundleAccel ? bundleAccel(self.state, coord) : null;
  const terrainField = bundle ? bundle.terrainField : buildTerrainFieldTile(self.state, coord);
  const polygons: Record<string, PolygonGpuBuffers> = {};
  const lines: Record<string, LineGpuBuffers> = {};
  const symbols: Record<string, SymbolGpuBuffers> = {};
  const transferables: ArrayBuffer[] = [terrainField.buffer as ArrayBuffer];
  const seenBuffers = new Set<ArrayBuffer>(transferables);

  const pushBuf = (buf: { vertices: Float32Array; indices: Uint32Array }) => {
    const vb = buf.vertices.buffer as ArrayBuffer;
    const ib = buf.indices.buffer as ArrayBuffer;
    if (buf.vertices.byteLength > 0 && !seenBuffers.has(vb)) {
      seenBuffers.add(vb);
      transferables.push(vb);
    }
    if (buf.indices.byteLength > 0 && !seenBuffers.has(ib)) {
      seenBuffers.add(ib);
      transferables.push(ib);
    }
  };

  const staticAccel = bundle ? null : getStaticVectorTileAccelerator();
  const staticBuffers = bundle ? bundle.staticVectors : staticAccel ? staticAccel(self.state, coord) : null;

  if (staticBuffers) {
    for (const src of POLYGON_SOURCES) {
      const buf = staticBuffers.polygons[src];
      polygons[src] = buf;
      pushBuf(buf);
    }
  } else {
    for (const src of POLYGON_SOURCES) {
      const vtTile = self.vtIndexes.get(src)?.getTile(coord.z, coord.x, coord.y);
      const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      polygons[src] = buf;
      pushBuf(buf);
    }
  }

  const { riverWater, riverBars } = bundle
    ? { riverWater: bundle.riverWater, riverBars: bundle.riverBars }
    : compileRiverWaterTile(self.state, coord);
  polygons['river-water'] = riverWater;
  pushBuf(riverWater);
  polygons['river-bars'] = riverBars;
  pushBuf(riverBars);

  if (self.religionsVtIndex) {
    const vtTile = self.religionsVtIndex.getTile(coord.z, coord.x, coord.y);
    const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    polygons['religions'] = buf;
    pushBuf(buf);
  }

  if (self.languagesVtIndex) {
    const vtTile = self.languagesVtIndex.getTile(coord.z, coord.x, coord.y);
    const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    polygons['languages'] = buf;
    pushBuf(buf);
  }

  if (self.culturesVtIndex) {
    const vtTile = self.culturesVtIndex.getTile(coord.z, coord.x, coord.y);
    const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    polygons['cultures'] = buf;
    pushBuf(buf);
  }

  if (self.provincesVt) {
    const provPatch = self.compileProvincesTile(coord);
    for (const [k, buf] of Object.entries(provPatch.polygons)) {
      polygons[k] = buf;
      pushBuf(buf);
    }
    for (const [k, buf] of Object.entries(provPatch.lines)) {
      lines[k] = buf;
      pushBuf(buf);
    }
    for (const [k, buf] of Object.entries(provPatch.symbols)) {
      symbols[k] = buf;
      pushBuf(buf);
    }
  }

  if (self.municipalitiesVt) {
    const muniPatch = self.compileMunicipalitiesTile(coord);
    for (const [k, buf] of Object.entries(muniPatch.polygons)) {
      polygons[k] = buf;
      pushBuf(buf);
    }
    for (const [k, buf] of Object.entries(muniPatch.lines)) {
      lines[k] = buf;
      pushBuf(buf);
    }
    for (const [k, buf] of Object.entries(muniPatch.symbols)) {
      symbols[k] = buf;
      pushBuf(buf);
    }
  }

  if (self.seismicZonesVtIndex) {
    const vtTile = self.seismicZonesVtIndex.getTile(coord.z, coord.x, coord.y);
    const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    polygons['seismic-zones'] = buf;
    pushBuf(buf);
  }

  if (self.landUseVtIndex) {
    const vtTile = self.landUseVtIndex.getTile(coord.z, coord.x, coord.y);
    const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    polygons['land-use'] = buf;
    pushBuf(buf);
  }

  for (const src of LINE_SOURCES) {
    if (src === 'rivers') {
      const buf = bundle ? bundle.riverLines : compileRiverLinesTile(self.state, coord);
      lines[src] = buf;
      pushBuf(buf);
      continue;
    }
    if (staticBuffers && STATIC_LINE_LAYERS.has(src)) {
      const buf = staticBuffers.lines[src as 'coastlines' | 'borders' | 'map-frame'];
      lines[src] = buf;
      pushBuf(buf);
      continue;
    }
    let adjusted: VtLikeFeature[] | null = null;
    if (coord.z >= 7 && MACRO_TRANSIT_SOURCES.has(src)) {
      const indexed = self.getMacroTransitIndex(src as MacroTransitSource);
      if (indexed) {
        adjusted = compileCityAdjustedMacroLines(
          src as MacroTransitSource,
          indexed,
          coord,
          self.state,
          self.settlementBboxIndex,
          self.resolveSettlementGeometry,
        );
      }
    }
    const features =
      adjusted ??
      ((self.vtIndexes.get(src)?.getTile(coord.z, coord.x, coord.y)?.features ??
        []) as unknown as VtLikeFeature[]);
    const buf = extrudeVtLines(features);
    lines[src] = buf;
    pushBuf(buf);
  }

  if (self.faultLinesVtIndex) {
    const vtTile = self.faultLinesVtIndex.getTile(coord.z, coord.x, coord.y);
    const buf = extrudeVtLines((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    lines['fault-lines'] = buf;
    pushBuf(buf);
  }

  if (self.cellsVtIndex) {
    const vtTile = self.cellsVtIndex.getTile(coord.z, coord.x, coord.y);
    const buf = extrudeVtLines((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    lines['cells'] = buf;
    pushBuf(buf);
  }

  // Realm/province/municipality titles float independently in their own collision tree;
  // all point icons + names share one cross-layer collision tree in strict visual priority order.
  const countryBuf = layoutTileSymbols(
    self.getSourceFeatures(null, 'country-labels', coord),
    self.glyphAtlas,
    coord.z,
  );
  symbols['country-labels'] = countryBuf;
  pushBuf(countryBuf);

  const sharedPointTree = createSymbolCollisionTree();
  const pointOrder: Array<{
    name: string;
    primary: ReturnType<typeof geojsonvt> | null;
    fallback?: string;
    requirePrimary?: boolean;
  }> = [
    { name: 'city-labels', primary: null, fallback: 'city-labels' },
    { name: 'volcanoes', primary: self.volcanoesVtIndex, fallback: 'volcanoes' },
    { name: 'waterfall-labels', primary: null, fallback: 'waterfall-labels' },
    { name: 'natural-landmarks', primary: self.naturalLandmarksVtIndex, requirePrimary: true },
    { name: 'mines-quarries', primary: null, fallback: 'mines-quarries' },
    { name: 'rural-sites', primary: self.ruralSitesVtIndex, fallback: 'rural-sites' },
  ];
  for (const entry of pointOrder) {
    if (entry.requirePrimary && !entry.primary) continue;
    const buf = layoutTileSymbols(
      self.getSourceFeatures(entry.primary, entry.fallback, coord),
      self.glyphAtlas,
      coord.z,
      sharedPointTree,
    );
    symbols[entry.name] = buf;
    pushBuf(buf);
  }

  const city = compileCityTileLayers(
    self.state,
    coord,
    self.settlementBboxIndex,
    self.glyphAtlas,
    self.resolveSettlementGeometry,
    self.ruralSiteBboxIndex,
    self.resolveRuralSiteGeometry,
  );
  for (const [k, buf] of Object.entries(city.polygons)) {
    polygons[k] = buf;
    pushBuf(buf);
  }
  for (const [k, buf] of Object.entries(city.lines)) {
    lines[k] = buf;
    pushBuf(buf);
  }
  for (const [k, buf] of Object.entries(city.symbols)) {
    symbols[k] = buf;
    pushBuf(buf);
  }

  return {
    payload: { coord, terrainField, polygons, lines, symbols },
    transferables,
  };
}
