// `tilePipelineGetTile`.
import { compileCityAdjustedMacroLines, compileCityTileLayers, type MacroTransitSource } from '../city-tile.js';
import { extrudeVtLines, type LineGpuBuffers } from '../line-buffer.js';
import { type PolygonGpuBuffers, triangulateVtPolygons, type VtLikeFeature } from '../polygon-buffer.js';
import { capitalMarkerBoxes, layoutTileSymbols, type SymbolGpuBuffers } from '../symbol-buffer.js';
import { compileTilePointSymbolLayers } from './rebuild-monotonic-point-indexes.js';
import {
  type CompiledTilePayload,
  LINE_SOURCES,
  MACRO_TRANSIT_SOURCES,
  POLYGON_SOURCES,
} from './collect-world-atlas-charset.js';
import { compileTileBundle, type StaticLineLayerName, type TileBundleBuffers } from './tile-bundle-accel.js';
import type { TilePipeline } from './tile-pipeline.js';
import type { TileCoord } from '@fantasy-maps/core';

type GpuBuffers = { vertices: Float32Array; indices: Uint32Array };
type VtIndex = { getTile(z: number, x: number, y: number): { features: unknown[] } | null } | null | undefined;

/** The layers of one tile as they are gathered, and the buffers to transfer (each once). */
interface TileParts {
  polygons: Record<string, PolygonGpuBuffers>;
  lines: Record<string, LineGpuBuffers>;
  symbols: Record<string, SymbolGpuBuffers>;
  transferables: ArrayBuffer[];
  seen: Set<ArrayBuffer>;
}

const STATIC_LINE_SOURCES = new Set<string>(['coastlines', 'borders', 'map-frame']);

function transfer(parts: TileParts, buf: GpuBuffers): void {
  for (const view of [buf.vertices, buf.indices]) {
    const b = view.buffer as ArrayBuffer;
    if (view.byteLength > 0 && !parts.seen.has(b)) {
      parts.seen.add(b);
      parts.transferables.push(b);
    }
  }
}

function put<K extends 'polygons' | 'lines' | 'symbols'>(parts: TileParts, kind: K, name: string, buf: TileParts[K][string]): void {
  parts[kind][name] = buf;
  transfer(parts, buf);
}

function putPatch(parts: TileParts, patch: Pick<TileParts, 'polygons' | 'lines' | 'symbols'>): void {
  for (const [k, buf] of Object.entries(patch.polygons)) put(parts, 'polygons', k, buf);
  for (const [k, buf] of Object.entries(patch.lines)) put(parts, 'lines', k, buf);
  for (const [k, buf] of Object.entries(patch.symbols)) put(parts, 'symbols', k, buf);
}

function vtFeatures(index: VtIndex, coord: TileCoord): VtLikeFeature[] {
  return (index?.getTile(coord.z, coord.x, coord.y)?.features ?? []) as unknown as VtLikeFeature[];
}

/** Static polygons, river water and bars from the bundle, then the GeoJSON polygon overlays. */
function addPolygons(self: TilePipeline, coord: TileCoord, bundle: TileBundleBuffers, parts: TileParts): void {
  for (const src of POLYGON_SOURCES) put(parts, 'polygons', src, bundle.staticVectors.polygons[src]);
  put(parts, 'polygons', 'river-water', bundle.riverWater);
  put(parts, 'polygons', 'river-bars', bundle.riverBars);
  const overlays: Array<[string, VtIndex]> = [
    ['religions', self.religionsVtIndex],
    ['languages', self.languagesVtIndex],
    ['cultures', self.culturesVtIndex],
  ];
  for (const [name, index] of overlays) {
    if (index) put(parts, 'polygons', name, triangulateVtPolygons(vtFeatures(index, coord)));
  }
  if (self.provincesVt) putPatch(parts, self.compileProvincesTile(coord));
  if (self.municipalitiesVt) putPatch(parts, self.compileMunicipalitiesTile(coord));
  const lateOverlays: Array<[string, VtIndex]> = [
    ['seismic-zones', self.seismicZonesVtIndex],
    ['land-use', self.landUseVtIndex],
  ];
  for (const [name, index] of lateOverlays) {
    if (index) put(parts, 'polygons', name, triangulateVtPolygons(vtFeatures(index, coord)));
  }
}

function macroLineFeatures(self: TilePipeline, coord: TileCoord, src: string): VtLikeFeature[] | null {
  if (coord.z < 7 || !MACRO_TRANSIT_SOURCES.has(src)) return null;
  const indexed = self.getMacroTransitIndex(src as MacroTransitSource);
  if (!indexed) return null;
  return compileCityAdjustedMacroLines(
    src as MacroTransitSource,
    indexed,
    coord,
    self.state,
    self.settlementBboxIndex,
    self.resolveSettlementGeometry,
  );
}

/** Rivers and static lines from the bundle, the other line sources from `TileFeatureIndex`. */
function addLines(self: TilePipeline, coord: TileCoord, bundle: TileBundleBuffers, parts: TileParts): void {
  for (const src of LINE_SOURCES) {
    if (src === 'rivers') {
      put(parts, 'lines', src, bundle.riverLines);
    } else if (STATIC_LINE_SOURCES.has(src)) {
      put(parts, 'lines', src, bundle.staticVectors.lines[src as StaticLineLayerName]);
    } else {
      const features = macroLineFeatures(self, coord, src) ?? vtFeatures(self.vtIndexes.get(src), coord);
      put(parts, 'lines', src, extrudeVtLines(features));
    }
  }
  if (self.faultLinesVtIndex) put(parts, 'lines', 'fault-lines', extrudeVtLines(vtFeatures(self.faultLinesVtIndex, coord)));
  if (self.cellsVtIndex) put(parts, 'lines', 'cells', extrudeVtLines(vtFeatures(self.cellsVtIndex, coord)));
}

/**
 * Country titles float in their own collision tree, moved off any capital star they would cover;
 * point icons and names share one in visual priority order.
 */
function addSymbolsAndCity(self: TilePipeline, coord: TileCoord, parts: TileParts): void {
  const countryFeatures = self.getSourceFeatures(null, 'country-labels', coord);
  const capitals = capitalMarkerBoxes(self.getSourceFeatures(null, 'city-labels', coord), coord.z);
  put(parts, 'symbols', 'country-labels', layoutTileSymbols(countryFeatures, self.glyphAtlas, coord.z, undefined, capitals));
  for (const [name, buf] of Object.entries(compileTilePointSymbolLayers(self, coord))) put(parts, 'symbols', name, buf);
  const city = compileCityTileLayers(
    self.state,
    coord,
    self.settlementBboxIndex,
    self.glyphAtlas,
    self.resolveSettlementGeometry,
    self.ruralSiteBboxIndex,
    self.resolveRuralSiteGeometry,
  );
  putPatch(parts, city);
}

/** `TilePipeline.getTile`. */
export function tilePipelineGetTile(self: TilePipeline, coord: TileCoord): { payload: CompiledTilePayload; transferables: ArrayBuffer[] } {
  const bundle = compileTileBundle(self.state, coord);
  const terrainBuffer = bundle.terrainField.buffer as ArrayBuffer;
  const parts: TileParts = {
    polygons: {},
    lines: {},
    symbols: {},
    transferables: [terrainBuffer],
    seen: new Set([terrainBuffer]),
  };
  addPolygons(self, coord, bundle, parts);
  addLines(self, coord, bundle, parts);
  addSymbolsAndCity(self, coord, parts);
  const { polygons, lines, symbols } = parts;
  return {
    payload: { coord, terrainField: bundle.terrainField, polygons, lines, symbols },
    transferables: parts.transferables,
  };
}
