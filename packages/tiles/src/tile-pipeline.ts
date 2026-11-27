/// <reference path="./vendor-types.d.ts" />
import geojsonvt from 'geojson-vt';
import {
  ARCHITECTURAL_LABEL_EXTRA_CHARS,
  type SettlementGeometryResolver,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildSettlementBBoxIndex,
  compileCityAdjustedMacroLines,
  compileCityTileLayers,
  indexMacroLineCollection,
  type IndexedMacroLineFeature,
  type MacroTransitSource,
  type SettlementBBoxIndex,
} from './city-tile.js';
import { extrudeVtLines, type LineGpuBuffers } from './line-buffer.js';
import { triangulateVtPolygons, type PolygonGpuBuffers, type VtLikeFeature } from './polygon-buffer.js';
import { buildSdfGlyphAtlas, type SdfGlyphAtlas } from './sdf-atlas.js';
import { layoutTileSymbols, type SymbolGpuBuffers } from './symbol-buffer.js';
import { buildTerrainFieldTile, hydrateTerrainCache, type TerrainCacheSnapshot } from './terrain-tile.js';
import { buildWorldGeoJsonSources, type WorldGeoJsonCollections } from './world-geojson.js';

export interface TilePipelineInitOptions {
  precomputedSources?: WorldGeoJsonCollections;
  terrainSnapshot?: TerrainCacheSnapshot;
  /** Optional lazy Religions GeoJSON collection; omit on cold load for 0 ms overhead. */
  religionsSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy Languages GeoJSON collection; omit on cold load for 0 ms overhead. */
  languagesSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy Volcanoes GeoJSON collection; omit on cold load for 0 ms overhead. */
  volcanoesSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy Seismic Zones polygon GeoJSON collection; omit on cold load for 0 ms overhead. */
  seismicZonesSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy Fault Lines GeoJSON collection; omit on cold load for 0 ms overhead. */
  faultLinesSource?: GeoJSON.FeatureCollection | null;
}

export interface CompiledTilePayload {
  coord: TileCoord;
  terrainField: Float32Array;
  polygons: Record<string, PolygonGpuBuffers>;
  lines: Record<string, LineGpuBuffers>;
  symbols: Record<string, SymbolGpuBuffers>;
}

const POLYGON_SOURCES = ['map-ocean', 'landmass', 'lakes', 'biomes', 'polities'] as const;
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
const MACRO_TRANSIT_SOURCES = new Set<string>([
  'routes',
  'rails',
  'rail-services',
  'airships',
  'teleportation',
]);
const SYMBOL_SOURCES = ['country-labels', 'city-labels'] as const;

export class TilePipeline {
  private readonly vtIndexes = new Map<string, ReturnType<typeof geojsonvt>>();
  private readonly macroTransitIndexes = new Map<MacroTransitSource, IndexedMacroLineFeature[]>();
  private religionsVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private languagesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private volcanoesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private seismicZonesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private faultLinesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  public readonly settlementBboxIndex: SettlementBBoxIndex;
  public readonly geoJsonSources: WorldGeoJsonCollections;
  public readonly glyphAtlas: SdfGlyphAtlas;

  constructor(
    private readonly state: WorldState,
    glyphAtlas?: SdfGlyphAtlas,
    private readonly resolveSettlementGeometry?: SettlementGeometryResolver,
    options?: TilePipelineInitOptions,
  ) {
    if (options?.terrainSnapshot) {
      hydrateTerrainCache(state, options.terrainSnapshot);
    }
    const sources = options?.precomputedSources ?? buildWorldGeoJsonSources(state);
    this.geoJsonSources = sources;
    for (const [name, collection] of Object.entries(sources)) {
      this.vtIndexes.set(
        name,
        geojsonvt(collection, {
          maxZoom: 20,
          indexMaxZoom: 7,
          indexMaxPoints: 200_000,
          tolerance: 0.25,
          extent: 4096,
          buffer:
            name === 'country-labels' || name === 'city-labels' || name === 'rivers' ? 1024 : 128,
          lineMetrics: true,
        }),
      );
      if (MACRO_TRANSIT_SOURCES.has(name)) {
        this.macroTransitIndexes.set(
          name as MacroTransitSource,
          indexMacroLineCollection(collection),
        );
      }
    }

    if (options?.religionsSource) {
      this.setReligionsSource(options.religionsSource);
    }
    if (options?.languagesSource) {
      this.setLanguagesSource(options.languagesSource);
    }
    if (options?.volcanoesSource) {
      this.setVolcanoesSource(options.volcanoesSource);
    }
    if (options?.seismicZonesSource || options?.faultLinesSource) {
      this.setSeismicSources(options.seismicZonesSource ?? null, options.faultLinesSource ?? null);
    }

    this.settlementBboxIndex = buildSettlementBBoxIndex(state);

    if (glyphAtlas) {
      this.glyphAtlas = glyphAtlas;
    } else {
      const extraChars =
        ARCHITECTURAL_LABEL_EXTRA_CHARS +
        state.settlements.map((s) => s.name + s.wards.map((w) => w.name).join('')).join('') +
        state.polities.map((p) => p.name).join('') +
        state.rivers.map((r) => r.name).join('') +
        (state.volcanoes ?? []).map((v) => v.name).join('');
      this.glyphAtlas = buildSdfGlyphAtlas(
        " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~" +
          extraChars,
      );
    }
  }

  /** Installs or clears the lazy Religions overlay vector-tile index on demand. */
  setReligionsSource(collection: GeoJSON.FeatureCollection | null): void {
    if (!collection || collection.features.length === 0) {
      this.religionsVtIndex = null;
      return;
    }
    this.religionsVtIndex = geojsonvt(collection, {
      maxZoom: 20,
      indexMaxZoom: 7,
      indexMaxPoints: 200_000,
      tolerance: 0.25,
      extent: 4096,
      buffer: 128,
      lineMetrics: false,
    });
  }

  /** Compiles ONLY the lazy `religions` polygon buffer for `coord` (used to patch cached tiles). */
  compileReligionsTile(coord: TileCoord): { buffer: PolygonGpuBuffers; transferables: ArrayBuffer[] } {
    const vtTile = this.religionsVtIndex?.getTile(coord.z, coord.x, coord.y);
    const buffer = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    const transferables: ArrayBuffer[] = [];
    if (buffer.vertices.byteLength > 0) transferables.push(buffer.vertices.buffer as ArrayBuffer);
    if (buffer.indices.byteLength > 0) transferables.push(buffer.indices.buffer as ArrayBuffer);
    return { buffer, transferables };
  }

  /** Installs or clears the lazy Languages overlay vector-tile index on demand. */
  setLanguagesSource(collection: GeoJSON.FeatureCollection | null): void {
    if (!collection || collection.features.length === 0) {
      this.languagesVtIndex = null;
      return;
    }
    this.languagesVtIndex = geojsonvt(collection, {
      maxZoom: 20,
      indexMaxZoom: 7,
      indexMaxPoints: 200_000,
      tolerance: 0.25,
      extent: 4096,
      buffer: 128,
      lineMetrics: false,
    });
  }

  /** Compiles ONLY the lazy `languages` polygon buffer for `coord` (used to patch cached tiles). */
  compileLanguagesTile(coord: TileCoord): { buffer: PolygonGpuBuffers; transferables: ArrayBuffer[] } {
    const vtTile = this.languagesVtIndex?.getTile(coord.z, coord.x, coord.y);
    const buffer = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    const transferables: ArrayBuffer[] = [];
    if (buffer.vertices.byteLength > 0) transferables.push(buffer.vertices.buffer as ArrayBuffer);
    if (buffer.indices.byteLength > 0) transferables.push(buffer.indices.buffer as ArrayBuffer);
    return { buffer, transferables };
  }

  /** Installs or clears the lazy Volcanoes symbol vector-tile index on demand. */
  setVolcanoesSource(collection: GeoJSON.FeatureCollection | null): void {
    if (!collection || collection.features.length === 0) {
      this.volcanoesVtIndex = null;
      return;
    }
    this.volcanoesVtIndex = geojsonvt(collection, {
      maxZoom: 20,
      indexMaxZoom: 7,
      indexMaxPoints: 200_000,
      tolerance: 0.25,
      extent: 4096,
      buffer: 1024,
      lineMetrics: false,
    });
  }

  /** Compiles ONLY the lazy `volcanoes` symbol buffer for `coord` (used to patch cached tiles). */
  compileVolcanoesTile(coord: TileCoord): { buffer: SymbolGpuBuffers; transferables: ArrayBuffer[] } {
    const vtTile = this.volcanoesVtIndex?.getTile(coord.z, coord.x, coord.y);
    const buffer = layoutTileSymbols(
      (vtTile?.features ?? []) as unknown as VtLikeFeature[],
      this.glyphAtlas,
      coord.z,
    );
    const transferables: ArrayBuffer[] = [];
    if (buffer.vertices.byteLength > 0) transferables.push(buffer.vertices.buffer as ArrayBuffer);
    if (buffer.indices.byteLength > 0) transferables.push(buffer.indices.buffer as ArrayBuffer);
    return { buffer, transferables };
  }

  /** Installs or clears the lazy Seismic Zones + Fault Lines vector-tile indexes on demand. */
  setSeismicSources(
    zones: GeoJSON.FeatureCollection | null,
    faults: GeoJSON.FeatureCollection | null,
  ): void {
    this.seismicZonesVtIndex =
      zones && zones.features.length > 0
        ? geojsonvt(zones, {
            maxZoom: 20,
            indexMaxZoom: 7,
            indexMaxPoints: 200_000,
            tolerance: 0.25,
            extent: 4096,
            buffer: 128,
            lineMetrics: false,
          })
        : null;
    this.faultLinesVtIndex =
      faults && faults.features.length > 0
        ? geojsonvt(faults, {
            maxZoom: 20,
            indexMaxZoom: 7,
            indexMaxPoints: 200_000,
            tolerance: 0.25,
            extent: 4096,
            buffer: 128,
            lineMetrics: true,
          })
        : null;
  }

  /** Compiles ONLY the lazy `seismic-zones` polygon and `fault-lines` line buffers for `coord`. */
  compileSeismicTile(coord: TileCoord): {
    zones: PolygonGpuBuffers;
    faults: LineGpuBuffers;
    transferables: ArrayBuffer[];
  } {
    const zTile = this.seismicZonesVtIndex?.getTile(coord.z, coord.x, coord.y);
    const zones = triangulateVtPolygons((zTile?.features ?? []) as unknown as VtLikeFeature[]);
    const fTile = this.faultLinesVtIndex?.getTile(coord.z, coord.x, coord.y);
    const faults = extrudeVtLines((fTile?.features ?? []) as unknown as VtLikeFeature[]);
    const transferables: ArrayBuffer[] = [];
    const push = (buf: { vertices: Float32Array; indices: Uint32Array }) => {
      if (buf.vertices.byteLength > 0) transferables.push(buf.vertices.buffer as ArrayBuffer);
      if (buf.indices.byteLength > 0) transferables.push(buf.indices.buffer as ArrayBuffer);
    };
    push(zones);
    push(faults);
    return { zones, faults, transferables };
  }
  getTile(coord: TileCoord): { payload: CompiledTilePayload; transferables: ArrayBuffer[] } {
    const terrainField = buildTerrainFieldTile(this.state, coord);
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
      const vtTile = this.vtIndexes.get(src)?.getTile(coord.z, coord.x, coord.y);
      const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      polygons[src] = buf;
      pushBuf(buf);
    }

    if (this.religionsVtIndex) {
      const vtTile = this.religionsVtIndex.getTile(coord.z, coord.x, coord.y);
      const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      polygons['religions'] = buf;
      pushBuf(buf);
    }

    if (this.languagesVtIndex) {
      const vtTile = this.languagesVtIndex.getTile(coord.z, coord.x, coord.y);
      const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      polygons['languages'] = buf;
      pushBuf(buf);
    }

    if (this.seismicZonesVtIndex) {
      const vtTile = this.seismicZonesVtIndex.getTile(coord.z, coord.x, coord.y);
      const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      polygons['seismic-zones'] = buf;
      pushBuf(buf);
    }

    for (const src of LINE_SOURCES) {
      let adjusted: VtLikeFeature[] | null = null;
      if (coord.z >= 7 && MACRO_TRANSIT_SOURCES.has(src)) {
        const indexed = this.macroTransitIndexes.get(src as MacroTransitSource);
        if (indexed) {
          adjusted = compileCityAdjustedMacroLines(
            src as MacroTransitSource,
            indexed,
            coord,
            this.state,
            this.settlementBboxIndex,
            this.resolveSettlementGeometry,
          );
        }
      }
      const features =
        adjusted ??
        ((this.vtIndexes.get(src)?.getTile(coord.z, coord.x, coord.y)?.features ??
          []) as unknown as VtLikeFeature[]);
      const buf = extrudeVtLines(features);
      lines[src] = buf;
      pushBuf(buf);
    }

    if (this.faultLinesVtIndex) {
      const vtTile = this.faultLinesVtIndex.getTile(coord.z, coord.x, coord.y);
      const buf = extrudeVtLines((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      lines['fault-lines'] = buf;
      pushBuf(buf);
    }

    for (const src of SYMBOL_SOURCES) {
      const vtTile = this.vtIndexes.get(src)?.getTile(coord.z, coord.x, coord.y);
      const buf = layoutTileSymbols(
        (vtTile?.features ?? []) as unknown as VtLikeFeature[],
        this.glyphAtlas,
        coord.z,
      );
      symbols[src] = buf;
      pushBuf(buf);
    }

    if (this.volcanoesVtIndex) {
      const vtTile = this.volcanoesVtIndex.getTile(coord.z, coord.x, coord.y);
      const buf = layoutTileSymbols(
        (vtTile?.features ?? []) as unknown as VtLikeFeature[],
        this.glyphAtlas,
        coord.z,
      );
      symbols['volcanoes'] = buf;
      pushBuf(buf);
    }

    const city = compileCityTileLayers(
      this.state,
      coord,
      this.settlementBboxIndex,
      this.glyphAtlas,
      this.resolveSettlementGeometry,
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
}
