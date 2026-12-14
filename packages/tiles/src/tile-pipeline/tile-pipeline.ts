// `TilePipeline`, `tilePipelineSetReligionsSource`.
import {
  buildRuralSiteBBoxIndex,
  buildSettlementBBoxIndex,
  type IndexedMacroLineFeature,
  indexMacroLineCollection,
  type MacroTransitSource,
  type RuralSiteBBoxIndex,
  type SettlementBBoxIndex,
} from '../city-tile.js';
import { extrudeVtLines, type LineGpuBuffers } from '../line-buffer.js';
import { type PolygonGpuBuffers, triangulateVtPolygons, type VtLikeFeature } from '../polygon-buffer.js';
import { buildSdfGlyphAtlas, type SdfGlyphAtlas } from '../sdf-atlas.js';
import type { SymbolGpuBuffers } from '../symbol-buffer.js';
import { hydrateTerrainCache } from '../terrain-tile.js';
import { buildWorldGeoJsonSources, type SubdivisionOverlaySources, type WorldGeoJsonCollections } from '../world-geojson.js';
import {
  collectWorldAtlasCharset,
  type CompiledTileLayerPatch,
  type CompiledTilePayload,
  MACRO_TRANSIT_SOURCES,
  type SubdivisionVtBundle,
  type TilePipelineInitOptions,
} from './collect-world-atlas-charset.js';
import {
  tilePipelineBuildSubdivisionVtBundle,
  tilePipelineCompileLandUseTile,
  tilePipelineCompileSeismicTile,
  tilePipelineCompileSubdivisionBundle,
  tilePipelineCompileVolcanoesTile,
  tilePipelineSetCellsSource,
  tilePipelineSetCulturesSource,
  tilePipelineSetLandUseSources,
  tilePipelineSetLanguagesSource,
  tilePipelineSetNaturalLandmarksSource,
  tilePipelineSetSeismicSources,
  tilePipelineSetVolcanoesSource,
} from './tile-pipeline-build-subdivision-vt-bundle.js';
import {
  MONOTONIC_POINT_SOURCES,
  rebuildMonotonicPointIndexes,
} from './rebuild-monotonic-point-indexes.js';
import { tilePipelineGetTile } from './tile-pipeline-get-tile.js';
import type { RuralSiteGeometryResolver, SettlementGeometryResolver, TileCoord, WorldState } from '@fantasy-maps/core';
import geojsonvt from 'geojson-vt';

export class TilePipeline {
  readonly vtIndexes = new Map<string, ReturnType<typeof geojsonvt>>();
  readonly macroTransitIndexes = new Map<MacroTransitSource, IndexedMacroLineFeature[]>();
  religionsVtIndex: ReturnType<typeof geojsonvt> | null = null;
  languagesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  culturesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  provincesVt: SubdivisionVtBundle | null = null;
  municipalitiesVt: SubdivisionVtBundle | null = null;
  volcanoesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  seismicZonesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  faultLinesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  cellsVtIndex: ReturnType<typeof geojsonvt> | null = null;
  landUseVtIndex: ReturnType<typeof geojsonvt> | null = null;
  ruralSitesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  naturalLandmarksVtIndex: ReturnType<typeof geojsonvt> | null = null;
  volcanoesSourceOverride: GeoJSON.FeatureCollection | null = null;
  ruralSitesSourceOverride: GeoJSON.FeatureCollection | null = null;
  naturalLandmarksSource: GeoJSON.FeatureCollection | null = null;
  readonly resolveRuralSiteGeometry?: RuralSiteGeometryResolver;
  public readonly settlementBboxIndex: SettlementBBoxIndex;
  public readonly ruralSiteBboxIndex: RuralSiteBBoxIndex;
  public readonly geoJsonSources: WorldGeoJsonCollections;
  public readonly glyphAtlas: SdfGlyphAtlas;

  constructor(
    readonly state: WorldState,
    glyphAtlas?: SdfGlyphAtlas,
    readonly resolveSettlementGeometry?: SettlementGeometryResolver,
    options?: TilePipelineInitOptions,
  ) {
    if (options?.terrainSnapshot) {
      hydrateTerrainCache(state, options.terrainSnapshot);
    }
    const sources = options?.precomputedSources ?? buildWorldGeoJsonSources(state);
    this.geoJsonSources = sources;
    for (const [name, collection] of Object.entries(sources)) {
      if (MONOTONIC_POINT_SOURCES.has(name)) continue;
      this.vtIndexes.set(
        name,
        geojsonvt(collection, {
          maxZoom: 20,
          indexMaxZoom: 7,
          indexMaxPoints: 200_000,
          tolerance: 0.25,
          extent: 4096,
          buffer: name === 'country-labels' || name === 'rivers' ? 1024 : 128,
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
    if (options?.culturesSource) {
      this.setCulturesSource(options.culturesSource);
    }
    if (options?.provincesSources) {
      this.setProvincesSources(options.provincesSources);
    }
    if (options?.municipalitiesSources) {
      this.setMunicipalitiesSources(options.municipalitiesSources);
    }
    if (options?.volcanoesSource && options.volcanoesSource.features.length > 0) {
      this.volcanoesSourceOverride = options.volcanoesSource;
    }
    if (options?.seismicZonesSource || options?.faultLinesSource) {
      this.setSeismicSources(options.seismicZonesSource ?? null, options.faultLinesSource ?? null);
    }
    if (options?.cellsSource) {
      this.setCellsSource(options.cellsSource);
    }
    if (options?.landUseSource) {
      this.setLandUseSources(options.landUseSource, null);
    }
    if (options?.ruralSitesSource && options.ruralSitesSource.features.length > 0) {
      this.ruralSitesSourceOverride = options.ruralSitesSource;
    }
    if (options?.naturalLandmarksSource && options.naturalLandmarksSource.features.length > 0) {
      this.naturalLandmarksSource = options.naturalLandmarksSource;
    }
    rebuildMonotonicPointIndexes(this);
    this.resolveRuralSiteGeometry = options?.resolveRuralSiteGeometry;

    this.settlementBboxIndex = buildSettlementBBoxIndex(state);
    this.ruralSiteBboxIndex = buildRuralSiteBBoxIndex(state);

    if (glyphAtlas) {
      this.glyphAtlas = glyphAtlas;
    } else {
      this.glyphAtlas = buildSdfGlyphAtlas(
        collectWorldAtlasCharset(state, options?.extraAtlasChars ?? ''),
      );
    }
  }

  getSourceFeatures(
    primary: ReturnType<typeof geojsonvt> | null,
    fallbackKey?: string,
    coord?: TileCoord,
  ): VtLikeFeature[] {
    if (!coord) return [];
    const idx = primary ?? (fallbackKey ? this.vtIndexes.get(fallbackKey) : undefined);
    return (idx?.getTile(coord.z, coord.x, coord.y)?.features ?? []) as unknown as VtLikeFeature[];
  }

  /** Installs or clears the lazy Religions overlay vector-tile index on demand. */
  setReligionsSource(collection: GeoJSON.FeatureCollection | null): void {
    return tilePipelineSetReligionsSource(this, collection);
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
    return tilePipelineSetLanguagesSource(this, collection);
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

  /** Installs or clears the lazy Cultures overlay vector-tile index on demand. */
  setCulturesSource(collection: GeoJSON.FeatureCollection | null): void {
    return tilePipelineSetCulturesSource(this, collection);
  }

  /** Compiles ONLY the lazy `cultures` polygon buffer for `coord` (used to patch cached tiles). */
  compileCulturesTile(coord: TileCoord): { buffer: PolygonGpuBuffers; transferables: ArrayBuffer[] } {
    const vtTile = this.culturesVtIndex?.getTile(coord.z, coord.x, coord.y);
    const buffer = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    const transferables: ArrayBuffer[] = [];
    if (buffer.vertices.byteLength > 0) transferables.push(buffer.vertices.buffer as ArrayBuffer);
    if (buffer.indices.byteLength > 0) transferables.push(buffer.indices.buffer as ArrayBuffer);
    return { buffer, transferables };
  }

  private buildSubdivisionVtBundle(
    sources: SubdivisionOverlaySources | null,
  ): SubdivisionVtBundle | null {
    return tilePipelineBuildSubdivisionVtBundle(this, sources);
  }

  private compileSubdivisionBundle(
    vt: SubdivisionVtBundle | null,
    coord: TileCoord,
    keys: { polygon: string; border: string; label: string },
  ): CompiledTileLayerPatch {
    return tilePipelineCompileSubdivisionBundle(this, vt, coord, keys);
  }

  /** Installs or clears the lazy Provinces overlay vector-tile bundle on demand. */
  setProvincesSources(sources: SubdivisionOverlaySources | null): void {
    this.provincesVt = this.buildSubdivisionVtBundle(sources);
  }

  /** Compiles ONLY the lazy Provinces overlay layers (`provinces`, `province-borders`, `province-labels`). */
  compileProvincesTile(coord: TileCoord): CompiledTileLayerPatch {
    return this.compileSubdivisionBundle(this.provincesVt, coord, {
      polygon: 'provinces',
      border: 'province-borders',
      label: 'province-labels',
    });
  }

  /** Installs or clears the lazy Municipalities overlay vector-tile bundle on demand. */
  setMunicipalitiesSources(sources: SubdivisionOverlaySources | null): void {
    this.municipalitiesVt = this.buildSubdivisionVtBundle(sources);
  }

  /** Compiles ONLY the lazy Municipalities overlay layers (`municipalities`, `municipality-borders`, `municipality-labels`). */
  compileMunicipalitiesTile(coord: TileCoord): CompiledTileLayerPatch {
    return this.compileSubdivisionBundle(this.municipalitiesVt, coord, {
      polygon: 'municipalities',
      border: 'municipality-borders',
      label: 'municipality-labels',
    });
  }

  /** Installs or clears the lazy Volcanoes symbol vector-tile index on demand. */
  setVolcanoesSource(collection: GeoJSON.FeatureCollection | null): void {
    return tilePipelineSetVolcanoesSource(this, collection);
  }

  /** Compiles the `volcanoes` symbol buffer for `coord`, respecting higher-priority settlements. */
  compileVolcanoesTile(coord: TileCoord): { buffer: SymbolGpuBuffers; transferables: ArrayBuffer[] } {
    return tilePipelineCompileVolcanoesTile(this, coord);
  }

  /** Installs or clears the lazy Seismic Zones + Fault Lines vector-tile indexes on demand. */
  setSeismicSources(
    zones: GeoJSON.FeatureCollection | null,
    faults: GeoJSON.FeatureCollection | null,
  ): void {
    return tilePipelineSetSeismicSources(this, zones, faults);
  }

  /** Compiles ONLY the lazy `seismic-zones` polygon and `fault-lines` line buffers for `coord`. */
  compileSeismicTile(coord: TileCoord): {
    zones: PolygonGpuBuffers;
    faults: LineGpuBuffers;
    transferables: ArrayBuffer[];
  } {
    return tilePipelineCompileSeismicTile(this, coord);
  }

  /** Installs or clears the lazy land-cell outlines (`cells`) vector-tile index on demand. */
  setCellsSource(collection: GeoJSON.FeatureCollection | null): void {
    return tilePipelineSetCellsSource(this, collection);
  }

  /** Compiles ONLY the lazy `cells` line buffer for `coord` (used to patch cached tiles). */
  compileCellsTile(coord: TileCoord): { buffer: LineGpuBuffers; transferables: ArrayBuffer[] } {
    const vtTile = this.cellsVtIndex?.getTile(coord.z, coord.x, coord.y);
    const buffer = extrudeVtLines((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
    const transferables: ArrayBuffer[] = [];
    if (buffer.vertices.byteLength > 0) transferables.push(buffer.vertices.buffer as ArrayBuffer);
    if (buffer.indices.byteLength > 0) transferables.push(buffer.indices.buffer as ArrayBuffer);
    return { buffer, transferables };
  }

  /** Installs or clears the lazy Rural Land Use & Countryside Sites vector-tile indexes on demand. */
  setLandUseSources(
    landUse: GeoJSON.FeatureCollection | null,
    ruralSites: GeoJSON.FeatureCollection | null,
  ): void {
    return tilePipelineSetLandUseSources(this, landUse, ruralSites);
  }

  /** Installs or clears the Natural Landmarks (peaks, forests, lakes) vector-tile index. */
  setNaturalLandmarksSource(collection: GeoJSON.FeatureCollection | null): void {
    return tilePipelineSetNaturalLandmarksSource(this, collection);
  }

  /** Compiles ONLY the lazy `land-use` polygon and `rural-sites` symbol buffers for `coord`. */
  compileLandUseTile(coord: TileCoord): {
    landUse: PolygonGpuBuffers;
    ruralSites: SymbolGpuBuffers;
    transferables: ArrayBuffer[];
  } {
    return tilePipelineCompileLandUseTile(this, coord);
  }

  getTile(coord: TileCoord): { payload: CompiledTilePayload; transferables: ArrayBuffer[] } {
    return tilePipelineGetTile(this, coord);
  }
}

/** Installs or clears the lazy Religions overlay vector-tile index on demand. */
export function tilePipelineSetReligionsSource(self: TilePipeline, collection: GeoJSON.FeatureCollection | null): void {
  if (!collection || collection.features.length === 0) {
    self.religionsVtIndex = null;
    return;
  }
  self.religionsVtIndex = geojsonvt(collection, {
    maxZoom: 20,
    indexMaxZoom: 7,
    indexMaxPoints: 200_000,
    tolerance: 0.25,
    extent: 4096,
    buffer: 128,
    lineMetrics: false,
  });
}
