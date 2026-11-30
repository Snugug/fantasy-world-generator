/// <reference path="./vendor-types.d.ts" />
import geojsonvt from 'geojson-vt';
import {
  ARCHITECTURAL_LABEL_EXTRA_CHARS,
  type RuralSiteGeometryResolver,
  type SettlementGeometryResolver,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildRuralSiteBBoxIndex,
  buildSettlementBBoxIndex,
  compileCityAdjustedMacroLines,
  compileCityTileLayers,
  indexMacroLineCollection,
  type IndexedMacroLineFeature,
  type MacroTransitSource,
  type RuralSiteBBoxIndex,
  type SettlementBBoxIndex,
} from './city-tile.js';
import { extrudeVtLines, type LineGpuBuffers } from './line-buffer.js';
import { triangulateVtPolygons, type PolygonGpuBuffers, type VtLikeFeature } from './polygon-buffer.js';
import { buildSdfGlyphAtlas, NATURAL_MARKER_CHARS, type SdfGlyphAtlas } from './sdf-atlas.js';
import {
  createSymbolCollisionTree,
  layoutTileSymbols,
  type SymbolGpuBuffers,
} from './symbol-buffer.js';
import { buildTerrainFieldTile, hydrateTerrainCache, type TerrainCacheSnapshot } from './terrain-tile.js';
import {
  buildWorldGeoJsonSources,
  type SubdivisionOverlaySources,
  type WorldGeoJsonCollections,
} from './world-geojson.js';

export interface TilePipelineInitOptions {
  precomputedSources?: WorldGeoJsonCollections;
  terrainSnapshot?: TerrainCacheSnapshot;
  /** Optional lazy Religions GeoJSON collection; omit on cold load for 0 ms overhead. */
  religionsSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy Languages GeoJSON collection; omit on cold load for 0 ms overhead. */
  languagesSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy Cultures GeoJSON collection; omit on cold load for 0 ms overhead. */
  culturesSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy Provinces GeoJSON bundle; omit on cold load for 0 ms overhead. */
  provincesSources?: SubdivisionOverlaySources | null;
  /** Optional lazy Municipalities GeoJSON bundle; omit on cold load for 0 ms overhead. */
  municipalitiesSources?: SubdivisionOverlaySources | null;
  /** Optional lazy Volcanoes GeoJSON collection; omit on cold load for 0 ms overhead. */
  volcanoesSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy Seismic Zones polygon GeoJSON collection; omit on cold load for 0 ms overhead. */
  seismicZonesSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy Fault Lines GeoJSON collection; omit on cold load for 0 ms overhead. */
  faultLinesSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy land-cell outlines GeoJSON collection; omit on cold load for 0 ms overhead. */
  cellsSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy Rural Land Use polygon GeoJSON collection; omit on cold load for 0 ms overhead. */
  landUseSource?: GeoJSON.FeatureCollection | null;
  /** Optional lazy Countryside Rural Sites point GeoJSON collection; omit on cold load for 0 ms overhead. */
  ruralSitesSource?: GeoJSON.FeatureCollection | null;
  /** Optional Natural Landmarks (peaks, forests, lakes) point GeoJSON collection. */
  naturalLandmarksSource?: GeoJSON.FeatureCollection | null;
  /** Extra label characters (e.g. from extracted forests/peaks/lakes) to include in the SDF atlas. */
  extraAtlasChars?: string;
  /** Optional lazy synthesizer for high-zoom (`z>=9`) countryside rural site complexes. */
  resolveRuralSiteGeometry?: RuralSiteGeometryResolver;
}

export interface CompiledTileLayerPatch {
  polygons: Record<string, PolygonGpuBuffers>;
  lines: Record<string, LineGpuBuffers>;
  symbols: Record<string, SymbolGpuBuffers>;
  transferables: ArrayBuffer[];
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

interface SubdivisionVtBundle {
  polygons: ReturnType<typeof geojsonvt> | null;
  borders: ReturnType<typeof geojsonvt> | null;
  labels: ReturnType<typeof geojsonvt> | null;
}

/**
 * Returns the canonical sorted deduplicated character set needed for `state`'s SDF glyph atlas.
 * Used both to construct the atlas and as a cache key so identical charsets reuse one atlas.
 */
export function collectWorldAtlasCharset(state: WorldState, extraChars = ''): string {
  const raw =
    " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~" +
    ARCHITECTURAL_LABEL_EXTRA_CHARS +
    Object.values(NATURAL_MARKER_CHARS).join('') +
    state.settlements.map((s) => s.name + s.wards.map((w) => w.name).join('')).join('') +
    state.polities.map((p) => p.name).join('') +
    (state.provinces ?? []).map((p) => p.name + p.name.toUpperCase()).join('') +
    (state.municipalities ?? []).map((m) => m.name).join('') +
    state.rivers.map((r) => r.name).join('') +
    (state.volcanoes ?? []).map((v) => v.name).join('') +
    (state.ruralSites ?? []).map((rs) => rs.name).join('') +
    extraChars;
  return Array.from(new Set(Array.from(raw))).sort().join('');
}

export class TilePipeline {
  private readonly vtIndexes = new Map<string, ReturnType<typeof geojsonvt>>();
  private readonly macroTransitIndexes = new Map<MacroTransitSource, IndexedMacroLineFeature[]>();
  private religionsVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private languagesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private culturesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private provincesVt: SubdivisionVtBundle | null = null;
  private municipalitiesVt: SubdivisionVtBundle | null = null;
  private volcanoesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private seismicZonesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private faultLinesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private cellsVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private landUseVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private ruralSitesVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private naturalLandmarksVtIndex: ReturnType<typeof geojsonvt> | null = null;
  private readonly resolveRuralSiteGeometry?: RuralSiteGeometryResolver;
  public readonly settlementBboxIndex: SettlementBBoxIndex;
  public readonly ruralSiteBboxIndex: RuralSiteBBoxIndex;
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
            name === 'country-labels' || name === 'city-labels' || name === 'rivers'
              ? 1024
              : name === 'volcanoes' || name === 'rural-sites' || name === 'mines-quarries'
                ? 512
                : 128,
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
    if (options?.volcanoesSource) {
      this.setVolcanoesSource(options.volcanoesSource);
    }
    if (options?.seismicZonesSource || options?.faultLinesSource) {
      this.setSeismicSources(options.seismicZonesSource ?? null, options.faultLinesSource ?? null);
    }
    if (options?.cellsSource) {
      this.setCellsSource(options.cellsSource);
    }
    if (options?.landUseSource || options?.ruralSitesSource) {
      this.setLandUseSources(options.landUseSource ?? null, options.ruralSitesSource ?? null);
    }
    if (options?.naturalLandmarksSource) {
      this.setNaturalLandmarksSource(options.naturalLandmarksSource);
    }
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

  /** Installs or clears the lazy Cultures overlay vector-tile index on demand. */
  setCulturesSource(collection: GeoJSON.FeatureCollection | null): void {
    if (!collection || collection.features.length === 0) {
      this.culturesVtIndex = null;
      return;
    }
    this.culturesVtIndex = geojsonvt(collection, {
      maxZoom: 20,
      indexMaxZoom: 7,
      indexMaxPoints: 200_000,
      tolerance: 0.25,
      extent: 4096,
      buffer: 128,
      lineMetrics: false,
    });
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
    if (!sources) return null;
    const hasAny =
      sources.polygons.features.length > 0 ||
      sources.borders.features.length > 0 ||
      sources.labels.features.length > 0;
    if (!hasAny) return null;
    return {
      polygons:
        sources.polygons.features.length > 0
          ? geojsonvt(sources.polygons, {
              maxZoom: 20,
              indexMaxZoom: 7,
              indexMaxPoints: 200_000,
              tolerance: 0.25,
              extent: 4096,
              buffer: 128,
              lineMetrics: false,
            })
          : null,
      borders:
        sources.borders.features.length > 0
          ? geojsonvt(sources.borders, {
              maxZoom: 20,
              indexMaxZoom: 7,
              indexMaxPoints: 200_000,
              tolerance: 0.25,
              extent: 4096,
              buffer: 128,
              lineMetrics: true,
            })
          : null,
      labels:
        sources.labels.features.length > 0
          ? geojsonvt(sources.labels, {
              maxZoom: 20,
              indexMaxZoom: 7,
              indexMaxPoints: 200_000,
              tolerance: 0.25,
              extent: 4096,
              buffer: 1024,
              lineMetrics: false,
            })
          : null,
    };
  }

  private compileSubdivisionBundle(
    vt: SubdivisionVtBundle | null,
    coord: TileCoord,
    keys: { polygon: string; border: string; label: string },
  ): CompiledTileLayerPatch {
    const polyVt = vt?.polygons?.getTile(coord.z, coord.x, coord.y);
    const borderVt = vt?.borders?.getTile(coord.z, coord.x, coord.y);
    const labelVt = vt?.labels?.getTile(coord.z, coord.x, coord.y);

    const polyBuf = triangulateVtPolygons((polyVt?.features ?? []) as unknown as VtLikeFeature[]);
    const borderBuf = extrudeVtLines((borderVt?.features ?? []) as unknown as VtLikeFeature[]);
    const labelBuf = layoutTileSymbols(
      (labelVt?.features ?? []) as unknown as VtLikeFeature[],
      this.glyphAtlas,
      coord.z,
    );

    const transferables: ArrayBuffer[] = [];
    const seen = new Set<ArrayBuffer>();
    const pushBuf = (buf: { vertices: Float32Array; indices: Uint32Array }) => {
      const vb = buf.vertices.buffer as ArrayBuffer;
      const ib = buf.indices.buffer as ArrayBuffer;
      if (buf.vertices.byteLength > 0 && !seen.has(vb)) {
        seen.add(vb);
        transferables.push(vb);
      }
      if (buf.indices.byteLength > 0 && !seen.has(ib)) {
        seen.add(ib);
        transferables.push(ib);
      }
    };
    pushBuf(polyBuf);
    pushBuf(borderBuf);
    pushBuf(labelBuf);

    return {
      polygons: { [keys.polygon]: polyBuf },
      lines: { [keys.border]: borderBuf },
      symbols: { [keys.label]: labelBuf },
      transferables,
    };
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

  private getSourceFeatures(
    primary: ReturnType<typeof geojsonvt> | null,
    fallbackKey?: string,
    coord?: TileCoord,
  ): VtLikeFeature[] {
    if (!coord) return [];
    const idx = primary ?? (fallbackKey ? this.vtIndexes.get(fallbackKey) : undefined);
    return (idx?.getTile(coord.z, coord.x, coord.y)?.features ?? []) as unknown as VtLikeFeature[];
  }

  /** Compiles the `volcanoes` symbol buffer for `coord`, respecting higher-priority settlements. */
  compileVolcanoesTile(coord: TileCoord): { buffer: SymbolGpuBuffers; transferables: ArrayBuffer[] } {
    const sharedTree = createSymbolCollisionTree();
    layoutTileSymbols(
      this.getSourceFeatures(null, 'city-labels', coord),
      this.glyphAtlas,
      coord.z,
      sharedTree,
    );
    const buffer = layoutTileSymbols(
      this.getSourceFeatures(this.volcanoesVtIndex, 'volcanoes', coord),
      this.glyphAtlas,
      coord.z,
      sharedTree,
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

  /** Installs or clears the lazy land-cell outlines (`cells`) vector-tile index on demand. */
  setCellsSource(collection: GeoJSON.FeatureCollection | null): void {
    if (!collection || collection.features.length === 0) {
      this.cellsVtIndex = null;
      return;
    }
    this.cellsVtIndex = geojsonvt(collection, {
      maxZoom: 20,
      indexMaxZoom: 7,
      indexMaxPoints: 200_000,
      tolerance: 0.25,
      extent: 4096,
      buffer: 128,
      lineMetrics: true,
    });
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
    this.landUseVtIndex =
      landUse && landUse.features.length > 0
        ? geojsonvt(landUse, {
            maxZoom: 20,
            indexMaxZoom: 7,
            indexMaxPoints: 200_000,
            tolerance: 0.25,
            extent: 4096,
            buffer: 128,
            lineMetrics: false,
          })
        : null;
    this.ruralSitesVtIndex =
      ruralSites && ruralSites.features.length > 0
        ? geojsonvt(ruralSites, {
            maxZoom: 20,
            indexMaxZoom: 7,
            indexMaxPoints: 200_000,
            tolerance: 0.25,
            extent: 4096,
            buffer: 512,
            lineMetrics: false,
          })
        : null;
  }

  /** Installs or clears the Natural Landmarks (peaks, forests, lakes) vector-tile index. */
  setNaturalLandmarksSource(collection: GeoJSON.FeatureCollection | null): void {
    this.naturalLandmarksVtIndex =
      collection && collection.features.length > 0
        ? geojsonvt(collection, {
            maxZoom: 20,
            indexMaxZoom: 7,
            indexMaxPoints: 200_000,
            tolerance: 0.25,
            extent: 4096,
            buffer: 512,
            lineMetrics: false,
          })
        : null;
  }

  /** Compiles ONLY the lazy `land-use` polygon and `rural-sites` symbol buffers for `coord`. */
  compileLandUseTile(coord: TileCoord): {
    landUse: PolygonGpuBuffers;
    ruralSites: SymbolGpuBuffers;
    transferables: ArrayBuffer[];
  } {
    const luTile = this.landUseVtIndex?.getTile(coord.z, coord.x, coord.y);
    const landUse = triangulateVtPolygons((luTile?.features ?? []) as unknown as VtLikeFeature[]);
    const sharedTree = createSymbolCollisionTree();
    layoutTileSymbols(this.getSourceFeatures(null, 'city-labels', coord), this.glyphAtlas, coord.z, sharedTree);
    layoutTileSymbols(
      this.getSourceFeatures(this.volcanoesVtIndex, 'volcanoes', coord),
      this.glyphAtlas,
      coord.z,
      sharedTree,
    );
    if (this.naturalLandmarksVtIndex) {
      layoutTileSymbols(
        this.getSourceFeatures(this.naturalLandmarksVtIndex, undefined, coord),
        this.glyphAtlas,
        coord.z,
        sharedTree,
      );
    }
    layoutTileSymbols(
      this.getSourceFeatures(null, 'mines-quarries', coord),
      this.glyphAtlas,
      coord.z,
      sharedTree,
    );
    const ruralSites = layoutTileSymbols(
      this.getSourceFeatures(this.ruralSitesVtIndex, 'rural-sites', coord),
      this.glyphAtlas,
      coord.z,
      sharedTree,
    );
    const transferables: ArrayBuffer[] = [];
    const push = (buf: { vertices: Float32Array; indices: Uint32Array }) => {
      if (buf.vertices.byteLength > 0) transferables.push(buf.vertices.buffer as ArrayBuffer);
      if (buf.indices.byteLength > 0) transferables.push(buf.indices.buffer as ArrayBuffer);
    };
    push(landUse);
    push(ruralSites);
    return { landUse, ruralSites, transferables };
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

    if (this.culturesVtIndex) {
      const vtTile = this.culturesVtIndex.getTile(coord.z, coord.x, coord.y);
      const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      polygons['cultures'] = buf;
      pushBuf(buf);
    }

    if (this.provincesVt) {
      const provPatch = this.compileProvincesTile(coord);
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

    if (this.municipalitiesVt) {
      const muniPatch = this.compileMunicipalitiesTile(coord);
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

    if (this.seismicZonesVtIndex) {
      const vtTile = this.seismicZonesVtIndex.getTile(coord.z, coord.x, coord.y);
      const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      polygons['seismic-zones'] = buf;
      pushBuf(buf);
    }

    if (this.landUseVtIndex) {
      const vtTile = this.landUseVtIndex.getTile(coord.z, coord.x, coord.y);
      const buf = triangulateVtPolygons((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      polygons['land-use'] = buf;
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

    if (this.cellsVtIndex) {
      const vtTile = this.cellsVtIndex.getTile(coord.z, coord.x, coord.y);
      const buf = extrudeVtLines((vtTile?.features ?? []) as unknown as VtLikeFeature[]);
      lines['cells'] = buf;
      pushBuf(buf);
    }

    // Realm/province/municipality titles float independently in their own collision tree;
    // all point icons + names share one cross-layer collision tree in strict visual priority order.
    const countryBuf = layoutTileSymbols(
      this.getSourceFeatures(null, 'country-labels', coord),
      this.glyphAtlas,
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
      { name: 'volcanoes', primary: this.volcanoesVtIndex, fallback: 'volcanoes' },
      { name: 'natural-landmarks', primary: this.naturalLandmarksVtIndex, requirePrimary: true },
      { name: 'mines-quarries', primary: null, fallback: 'mines-quarries' },
      { name: 'rural-sites', primary: this.ruralSitesVtIndex, fallback: 'rural-sites' },
    ];
    for (const entry of pointOrder) {
      if (entry.requirePrimary && !entry.primary) continue;
      const buf = layoutTileSymbols(
        this.getSourceFeatures(entry.primary, entry.fallback, coord),
        this.glyphAtlas,
        coord.z,
        sharedPointTree,
      );
      symbols[entry.name] = buf;
      pushBuf(buf);
    }

    const city = compileCityTileLayers(
      this.state,
      coord,
      this.settlementBboxIndex,
      this.glyphAtlas,
      this.resolveSettlementGeometry,
      this.ruralSiteBboxIndex,
      this.resolveRuralSiteGeometry,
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
