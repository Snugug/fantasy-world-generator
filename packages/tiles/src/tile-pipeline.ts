/// <reference path="./vendor-types.d.ts" />
import geojsonvt from 'geojson-vt';
import type { TileCoord, WorldState } from '@fantasy-maps/core';
import { extrudeVtLines, type LineGpuBuffers } from './line-buffer.js';
import { triangulateVtPolygons, type PolygonGpuBuffers, type VtLikeFeature } from './polygon-buffer.js';
import { buildSdfGlyphAtlas, type SdfGlyphAtlas } from './sdf-atlas.js';
import { layoutTileSymbols, type SymbolGpuBuffers } from './symbol-buffer.js';
import { buildTerrainFieldTile } from './terrain-tile.js';
import { buildWorldGeoJsonSources } from './world-geojson.js';

export interface CompiledTilePayload {
  coord: TileCoord;
  terrainField: Float32Array;
  polygons: Record<string, PolygonGpuBuffers>;
  lines: Record<string, LineGpuBuffers>;
  symbols: Record<string, SymbolGpuBuffers>;
}

const POLYGON_SOURCES = ['map-ocean', 'landmass', 'lakes', 'biomes', 'polities', 'settlements'] as const;
const LINE_SOURCES = [
  'coastlines',
  'borders',
  'rivers',
  'routes',
  'rails',
  'rail-services',
  'cells',
  'airships',
  'teleportation',
  'map-frame',
] as const;
const SYMBOL_SOURCES = ['country-labels', 'city-labels', 'cell-labels'] as const;

export class TilePipeline {
  private readonly vtIndexes = new Map<string, ReturnType<typeof geojsonvt>>();
  public readonly glyphAtlas: SdfGlyphAtlas;

  constructor(private readonly state: WorldState, glyphAtlas?: SdfGlyphAtlas) {
    const sources = buildWorldGeoJsonSources(state);
    for (const [name, collection] of Object.entries(sources)) {
      this.vtIndexes.set(
        name,
        geojsonvt(collection, {
          maxZoom: 16,
          indexMaxZoom: 7,
          indexMaxPoints: 200_000,
          tolerance: 0.25,
          extent: 4096,
          buffer: name === 'country-labels' || name === 'city-labels' ? 1024 : 128,
          lineMetrics: true,
        }),
      );
    }

    if (glyphAtlas) {
      this.glyphAtlas = glyphAtlas;
    } else {
      const extraChars =
        state.settlements.map((s) => s.name).join('') +
        state.polities.map((p) => p.name).join('') +
        state.rivers.map((r) => r.name).join('');
      this.glyphAtlas = buildSdfGlyphAtlas(
        " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~" +
          extraChars,
      );
    }
  }

  getTile(coord: TileCoord): { payload: CompiledTilePayload; transferables: ArrayBuffer[] } {
    const terrainField = buildTerrainFieldTile(this.state, coord);
    const polygons: Record<string, PolygonGpuBuffers> = {};
    const lines: Record<string, LineGpuBuffers> = {};
    const symbols: Record<string, SymbolGpuBuffers> = {};
    const transferables: ArrayBuffer[] = [terrainField.buffer as ArrayBuffer];

    for (const src of POLYGON_SOURCES) {
      const vtTile = this.vtIndexes.get(src)?.getTile(coord.z, coord.x, coord.y);
      const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      polygons[src] = buf;
      if (buf.vertices.byteLength > 0) transferables.push(buf.vertices.buffer as ArrayBuffer);
      if (buf.indices.byteLength > 0) transferables.push(buf.indices.buffer as ArrayBuffer);
    }

    for (const src of LINE_SOURCES) {
      const vtTile = this.vtIndexes.get(src)?.getTile(coord.z, coord.x, coord.y);
      const buf = extrudeVtLines((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      lines[src] = buf;
      if (buf.vertices.byteLength > 0) transferables.push(buf.vertices.buffer as ArrayBuffer);
      if (buf.indices.byteLength > 0) transferables.push(buf.indices.buffer as ArrayBuffer);
    }

    for (const src of SYMBOL_SOURCES) {
      const vtTile = this.vtIndexes.get(src)?.getTile(coord.z, coord.x, coord.y);
      const buf = layoutTileSymbols(
        (vtTile?.features ?? []) as unknown as VtLikeFeature[],
        this.glyphAtlas,
        coord.z,
      );
      symbols[src] = buf;
      if (buf.vertices.byteLength > 0) transferables.push(buf.vertices.buffer as ArrayBuffer);
      if (buf.indices.byteLength > 0) transferables.push(buf.indices.buffer as ArrayBuffer);
    }

    return {
      payload: { coord, terrainField, polygons, lines, symbols },
      transferables,
    };
  }
}
