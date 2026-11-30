// `tilePipelineSetLanguagesSource`, `tilePipelineSetCulturesSource`, `tilePipelineBuildSubdivisionVtBundle`, `tilePipelineCompileSubdivisionBundle`, `tilePipelineSetVolcanoesSource`, `tilePipelineSetSeismicSources` and what goes with them.
import { extrudeVtLines, type LineGpuBuffers } from '../line-buffer.js';
import { type PolygonGpuBuffers, triangulateVtPolygons, type VtLikeFeature } from '../polygon-buffer.js';
import { createSymbolCollisionTree, layoutTileSymbols, type SymbolGpuBuffers } from '../symbol-buffer.js';
import type { SubdivisionOverlaySources } from '../world-geojson.js';
import type { CompiledTileLayerPatch, SubdivisionVtBundle } from './collect-world-atlas-charset.js';
import type { TilePipeline } from './tile-pipeline.js';
import type { TileCoord } from '@fantasy-maps/core';
import geojsonvt from 'geojson-vt';

/** Installs or clears the lazy Languages overlay vector-tile index on demand. */
export function tilePipelineSetLanguagesSource(self: TilePipeline, collection: GeoJSON.FeatureCollection | null): void {
  if (!collection || collection.features.length === 0) {
    self.languagesVtIndex = null;
    return;
  }
  self.languagesVtIndex = geojsonvt(collection, {
    maxZoom: 20,
    indexMaxZoom: 7,
    indexMaxPoints: 200_000,
    tolerance: 0.25,
    extent: 4096,
    buffer: 128,
    lineMetrics: false,
  });
}

/** Installs or clears the lazy Cultures overlay vector-tile index on demand. */
export function tilePipelineSetCulturesSource(self: TilePipeline, collection: GeoJSON.FeatureCollection | null): void {
  if (!collection || collection.features.length === 0) {
    self.culturesVtIndex = null;
    return;
  }
  self.culturesVtIndex = geojsonvt(collection, {
    maxZoom: 20,
    indexMaxZoom: 7,
    indexMaxPoints: 200_000,
    tolerance: 0.25,
    extent: 4096,
    buffer: 128,
    lineMetrics: false,
  });
}

/** `TilePipeline.buildSubdivisionVtBundle`. */
export function tilePipelineBuildSubdivisionVtBundle(self: TilePipeline, sources: SubdivisionOverlaySources | null): SubdivisionVtBundle | null {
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

/** `TilePipeline.compileSubdivisionBundle`. */
export function tilePipelineCompileSubdivisionBundle(self: TilePipeline, vt: SubdivisionVtBundle | null, coord: TileCoord, keys: { polygon: string; border: string; label: string }): CompiledTileLayerPatch {
  const polyVt = vt?.polygons?.getTile(coord.z, coord.x, coord.y);
  const borderVt = vt?.borders?.getTile(coord.z, coord.x, coord.y);
  const labelVt = vt?.labels?.getTile(coord.z, coord.x, coord.y);

  const polyBuf = triangulateVtPolygons((polyVt?.features ?? []) as unknown as VtLikeFeature[]);
  const borderBuf = extrudeVtLines((borderVt?.features ?? []) as unknown as VtLikeFeature[]);
  const labelBuf = layoutTileSymbols(
    (labelVt?.features ?? []) as unknown as VtLikeFeature[],
    self.glyphAtlas,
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

/** Installs or clears the lazy Volcanoes symbol vector-tile index on demand. */
export function tilePipelineSetVolcanoesSource(self: TilePipeline, collection: GeoJSON.FeatureCollection | null): void {
  if (!collection || collection.features.length === 0) {
    self.volcanoesVtIndex = null;
    return;
  }
  self.volcanoesVtIndex = geojsonvt(collection, {
    maxZoom: 20,
    indexMaxZoom: 7,
    indexMaxPoints: 200_000,
    tolerance: 0.25,
    extent: 4096,
    buffer: 1024,
    lineMetrics: false,
  });
}

/** Installs or clears the lazy Seismic Zones + Fault Lines vector-tile indexes on demand. */
export function tilePipelineSetSeismicSources(self: TilePipeline, zones: GeoJSON.FeatureCollection | null, faults: GeoJSON.FeatureCollection | null): void {
  self.seismicZonesVtIndex =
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
  self.faultLinesVtIndex =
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
export function tilePipelineCompileSeismicTile(self: TilePipeline, coord: TileCoord): {
    zones: PolygonGpuBuffers;
    faults: LineGpuBuffers;
    transferables: ArrayBuffer[];
  } {
  const zTile = self.seismicZonesVtIndex?.getTile(coord.z, coord.x, coord.y);
  const zones = triangulateVtPolygons((zTile?.features ?? []) as unknown as VtLikeFeature[]);
  const fTile = self.faultLinesVtIndex?.getTile(coord.z, coord.x, coord.y);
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
export function tilePipelineSetCellsSource(self: TilePipeline, collection: GeoJSON.FeatureCollection | null): void {
  if (!collection || collection.features.length === 0) {
    self.cellsVtIndex = null;
    return;
  }
  self.cellsVtIndex = geojsonvt(collection, {
    maxZoom: 20,
    indexMaxZoom: 7,
    indexMaxPoints: 200_000,
    tolerance: 0.25,
    extent: 4096,
    buffer: 128,
    lineMetrics: true,
  });
}

/** Installs or clears the lazy Rural Land Use & Countryside Sites vector-tile indexes on demand. */
export function tilePipelineSetLandUseSources(self: TilePipeline, landUse: GeoJSON.FeatureCollection | null, ruralSites: GeoJSON.FeatureCollection | null): void {
  self.landUseVtIndex =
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
  self.ruralSitesVtIndex =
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

/** Compiles the `volcanoes` symbol buffer for `coord`, respecting higher-priority settlements. */
export function tilePipelineCompileVolcanoesTile(
  self: TilePipeline,
  coord: TileCoord,
): { buffer: SymbolGpuBuffers; transferables: ArrayBuffer[] } {
  const sharedTree = createSymbolCollisionTree();
  layoutTileSymbols(
    self.getSourceFeatures(null, 'city-labels', coord),
    self.glyphAtlas,
    coord.z,
    sharedTree,
  );
  const buffer = layoutTileSymbols(
    self.getSourceFeatures(self.volcanoesVtIndex, 'volcanoes', coord),
    self.glyphAtlas,
    coord.z,
    sharedTree,
  );
  const transferables: ArrayBuffer[] = [];
  if (buffer.vertices.byteLength > 0) transferables.push(buffer.vertices.buffer as ArrayBuffer);
  if (buffer.indices.byteLength > 0) transferables.push(buffer.indices.buffer as ArrayBuffer);
  return { buffer, transferables };
}

/** Installs or clears the Natural Landmarks (peaks, forests, lakes) vector-tile index. */
export function tilePipelineSetNaturalLandmarksSource(
  self: TilePipeline,
  collection: GeoJSON.FeatureCollection | null,
): void {
  self.naturalLandmarksVtIndex =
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
export function tilePipelineCompileLandUseTile(self: TilePipeline, coord: TileCoord): {
    landUse: PolygonGpuBuffers;
    ruralSites: SymbolGpuBuffers;
    transferables: ArrayBuffer[];
  } {
  const luTile = self.landUseVtIndex?.getTile(coord.z, coord.x, coord.y);
  const landUse = triangulateVtPolygons((luTile?.features ?? []) as unknown as VtLikeFeature[]);
  const sharedTree = createSymbolCollisionTree();
  layoutTileSymbols(self.getSourceFeatures(null, 'city-labels', coord), self.glyphAtlas, coord.z, sharedTree);
  layoutTileSymbols(
    self.getSourceFeatures(self.volcanoesVtIndex, 'volcanoes', coord),
    self.glyphAtlas,
    coord.z,
    sharedTree,
  );
  if (self.naturalLandmarksVtIndex) {
    layoutTileSymbols(
      self.getSourceFeatures(self.naturalLandmarksVtIndex, undefined, coord),
      self.glyphAtlas,
      coord.z,
      sharedTree,
    );
  }
  layoutTileSymbols(
    self.getSourceFeatures(null, 'mines-quarries', coord),
    self.glyphAtlas,
    coord.z,
    sharedTree,
  );
  const ruralSites = layoutTileSymbols(
    self.getSourceFeatures(self.ruralSitesVtIndex, 'rural-sites', coord),
    self.glyphAtlas,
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
