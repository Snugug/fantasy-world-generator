// `TilePipelineInitOptions`, `CompiledTileLayerPatch`, `CompiledTilePayload`, `SubdivisionVtBundle`, `collectWorldAtlasCharset`, `POLYGON_SOURCES` and what goes with them.
import type { LineGpuBuffers } from '../line-buffer.js';
import type { PolygonGpuBuffers } from '../polygon-buffer.js';
import { NATURAL_MARKER_CHARS } from '../sdf-atlas.js';
import type { SymbolGpuBuffers } from '../symbol-buffer.js';
import type { TerrainCacheSnapshot } from '../terrain-tile.js';
import type { SubdivisionOverlaySources, WorldGeoJsonCollections } from '../world-geojson.js';
import { ARCHITECTURAL_LABEL_EXTRA_CHARS, type RuralSiteGeometryResolver, type TileCoord, type WorldState } from '@fantasy-maps/core';
import type geojsonvt from 'geojson-vt';

export interface TilePipelineInitOptions {
  precomputedSources?: WorldGeoJsonCollections;
  /** Reuse static (non-transport) GeoJSON sources and geojson-vt indexes from a staged pipeline. */
  reuseStaticFrom?: {
    readonly geoJsonSources: WorldGeoJsonCollections;
    readonly vtIndexes: ReadonlyMap<string, ReturnType<typeof geojsonvt>>;
    readonly religionsVtIndex: ReturnType<typeof geojsonvt> | null;
    readonly languagesVtIndex: ReturnType<typeof geojsonvt> | null;
    readonly culturesVtIndex: ReturnType<typeof geojsonvt> | null;
    readonly provincesVt: SubdivisionVtBundle | null;
    readonly municipalitiesVt: SubdivisionVtBundle | null;
    readonly volcanoesVtIndex: ReturnType<typeof geojsonvt> | null;
    readonly volcanoesSourceOverride: GeoJSON.FeatureCollection | null;
    readonly seismicZonesVtIndex: ReturnType<typeof geojsonvt> | null;
    readonly faultLinesVtIndex: ReturnType<typeof geojsonvt> | null;
    readonly cellsVtIndex: ReturnType<typeof geojsonvt> | null;
    readonly landUseVtIndex: ReturnType<typeof geojsonvt> | null;
    readonly ruralSitesVtIndex: ReturnType<typeof geojsonvt> | null;
    readonly ruralSitesSourceOverride: GeoJSON.FeatureCollection | null;
    readonly naturalLandmarksVtIndex: ReturnType<typeof geojsonvt> | null;
    readonly naturalLandmarksSource: GeoJSON.FeatureCollection | null;
  };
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

export const POLYGON_SOURCES = ['map-ocean', 'landmass', 'lakes', 'biomes', 'polities'] as const;

export const LINE_SOURCES = [
  'coastlines',
  'borders',
  'rivers',
  'waterfalls',
  'routes',
  'rails',
  'rail-services',
  'airships',
  'teleportation',
  'map-frame',
] as const;

export const MACRO_TRANSIT_SOURCES = new Set<string>([
  'routes',
  'rails',
  'rail-services',
  'airships',
  'teleportation',
]);

export interface SubdivisionVtBundle {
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
    (state.waterfalls ?? []).map((w) => w.name).join('') +
    (state.volcanoes ?? []).map((v) => v.name).join('') +
    (state.ruralSites ?? []).map((rs) => rs.name).join('') +
    extraChars;
  return Array.from(new Set(Array.from(raw))).sort().join('');
}
