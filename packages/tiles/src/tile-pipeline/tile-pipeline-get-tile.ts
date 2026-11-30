// `tilePipelineGetTile`.
import { compileCityAdjustedMacroLines, compileCityTileLayers, type MacroTransitSource } from '../city-tile.js';
import { extrudeVtLines, type LineGpuBuffers } from '../line-buffer.js';
import { type PolygonGpuBuffers, triangulateVtPolygons, type VtLikeFeature } from '../polygon-buffer.js';
import { layoutTileSymbols, type SymbolGpuBuffers } from '../symbol-buffer.js';
import { buildTerrainFieldTile } from '../terrain-tile.js';
import {
  type CompiledTilePayload,
  LINE_SOURCES,
  MACRO_TRANSIT_SOURCES,
  POLYGON_SOURCES,
  SYMBOL_SOURCES,
} from './collect-world-atlas-charset.js';
import type { TilePipeline } from './tile-pipeline.js';
import type { TileCoord } from '@fantasy-maps/core';

/** `TilePipeline.getTile`. */
export function tilePipelineGetTile(self: TilePipeline, coord: TileCoord): { payload: CompiledTilePayload; transferables: ArrayBuffer[] } {
  const terrainField = buildTerrainFieldTile(self.state, coord);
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

  for (const src of POLYGON_SOURCES) {
    const vtTile = self.vtIndexes.get(src)?.getTile(coord.z, coord.x, coord.y);
    const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    polygons[src] = buf;
    pushBuf(buf);
  }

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
    let adjusted: VtLikeFeature[] | null = null;
    if (coord.z >= 7 && MACRO_TRANSIT_SOURCES.has(src)) {
      const indexed = self.macroTransitIndexes.get(src as MacroTransitSource);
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

  for (const src of SYMBOL_SOURCES) {
    const vtTile = self.vtIndexes.get(src)?.getTile(coord.z, coord.x, coord.y);
    const buf = layoutTileSymbols(
      (vtTile?.features ?? []) as unknown as VtLikeFeature[],
      self.glyphAtlas,
      coord.z,
    );
    symbols[src] = buf;
    pushBuf(buf);
  }

  if (self.volcanoesVtIndex) {
    const vtTile = self.volcanoesVtIndex.getTile(coord.z, coord.x, coord.y);
    const buf = layoutTileSymbols(
      (vtTile?.features ?? []) as unknown as VtLikeFeature[],
      self.glyphAtlas,
      coord.z,
    );
    symbols['volcanoes'] = buf;
    pushBuf(buf);
  }

  if (self.ruralSitesVtIndex) {
    const vtTile = self.ruralSitesVtIndex.getTile(coord.z, coord.x, coord.y);
    const buf = layoutTileSymbols(
      (vtTile?.features ?? []) as unknown as VtLikeFeature[],
      self.glyphAtlas,
      coord.z,
    );
    symbols['rural-sites'] = buf;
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
