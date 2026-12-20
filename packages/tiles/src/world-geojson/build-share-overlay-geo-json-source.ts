// `buildCellsGeoJsonSource`, `buildWorldGeoJson`, `ShareOverlayConfig`, `buildShareOverlayGeoJsonSource`, `buildReligionGeoJsonSource`, `buildLanguageGeoJsonSource` and what goes with them.
import { buildVoronoiTopology } from './build-voronoi-topology.js';
import { buildWorldGeoJsonSources } from './build-world-geo-json-sources.js';
import { extractSmoothedRegionGraph } from './extract-smoothed-region-graph.js';
import type { VoronoiTopology } from './group-rings-into-polygons.js';
import { getLakeFillOwner } from './lake-fill-owner.js';
import { CULTURE_PALETTE, deriveSeed, LANGUAGE_PALETTE, RELIGION_PALETTE, type WorldState } from '@fantasy-maps/core';

/**
 * Lazily builds the land-cell grid outlines overlay (`cells`).
 * Intentionally NOT called by `buildWorldGeoJsonSources` so cold loads pay 0 ms and 0 KB while hidden.
 */
export function buildCellsGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection {
  const { mesh, cells } = state;
  const cellFeatures: GeoJSON.Feature[] = [];
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! < 0) continue;
    const ring: Array<[number, number]> = [];
    for (let k = mesh.cellVertexOffsets[c]!; k < mesh.cellVertexOffsets[c + 1]!; k++) {
      const v = mesh.cellVertexIds[k]!;
      ring.push([mesh.vertexLon[v]!, mesh.vertexLat[v]!]);
    }
    if (ring.length < 3) continue;
    ring.push(ring[0]!);
    cellFeatures.push({
      type: 'Feature',
      id: c + 1,
      properties: { category: 0, cell: c },
      geometry: { type: 'LineString', coordinates: ring },
    });
  }
  return { type: 'FeatureCollection', features: cellFeatures };
}

export const buildWorldGeoJson = buildWorldGeoJsonSources;

const OVERLAY_STRIPE_MIN_SHARE = 0.1;

export interface ShareOverlayConfig {
  palette: readonly string[];
  entities: ReadonlyArray<{ id: number; colorHex: string }>;
  primaryIdArr: Uint16Array;
  shareOffsets: Uint32Array;
  shareIds: Uint16Array;
  shareWeights: Uint8Array;
  seedKey: string;
  prebuiltTopo?: VoronoiTopology;
}

function buildEntitySlotMap(
  palette: readonly string[],
  entities: ReadonlyArray<{ id: number; colorHex: string }>,
): Map<number, number> {
  const paletteLookup = new Map<string, number>();
  for (let i = 0; i < palette.length; i++) {
    paletteLookup.set(palette[i]!.toLowerCase(), i);
  }
  const slotById = new Map<number, number>();
  for (const e of entities) {
    slotById.set(e.id, paletteLookup.get(e.colorHex.toLowerCase()) ?? ((e.id - 1) & 15));
  }
  return slotById;
}

function packCellQuantizedShares(
  c: number,
  primaryId: number,
  config: ShareOverlayConfig,
  hasCsr: boolean,
  slotById: ReadonlyMap<number, number>,
  slotShares: Float64Array,
  slotQuant: Uint8Array,
): [number, number, number] {
  slotShares.fill(0);
  if (hasCsr) {
    const start = config.shareOffsets[c]!;
    const end = config.shareOffsets[c + 1]!;
    for (let k = start; k < end; k++) {
      const entryId = config.shareIds[k]!;
      const w = config.shareWeights[k]! / 255;
      if (entryId <= 0 || w <= 0) continue;
      const slot = slotById.get(entryId) ?? ((entryId - 1) & 15);
      slotShares[slot] = slotShares[slot]! + w;
    }
  }
  let bestSlot = slotById.get(primaryId) ?? ((primaryId - 1) & 15);
  let bestVal = slotShares[bestSlot]!;
  if (bestVal <= 0) {
    slotShares[bestSlot] = 1;
    bestVal = 1;
  }

  slotQuant.fill(0);
  let anyActive = false;
  for (let s = 0; s < 16; s++) {
    const sh = slotShares[s]!;
    if (sh > bestVal) {
      bestVal = sh;
      bestSlot = s;
    }
    if (sh >= OVERLAY_STRIPE_MIN_SHARE) {
      slotQuant[s] = Math.max(1, Math.min(10, Math.round(sh * 10)));
      anyActive = true;
    }
  }
  if (!anyActive) slotQuant[bestSlot] = 10;

  const w0 =
    slotQuant[0]! | (slotQuant[1]! << 4) | (slotQuant[2]! << 8) | (slotQuant[3]! << 12) | (slotQuant[4]! << 16);
  const w1 =
    slotQuant[5]! | (slotQuant[6]! << 4) | (slotQuant[7]! << 8) | (slotQuant[8]! << 12) | (slotQuant[9]! << 16);
  const w2 =
    slotQuant[10]! |
    (slotQuant[11]! << 4) |
    (slotQuant[12]! << 8) |
    (slotQuant[13]! << 12) |
    (slotQuant[14]! << 16) |
    (slotQuant[15]! << 20);
  return [w0, w1, w2];
}

function assignShareRegions(
  state: WorldState,
  config: ShareOverlayConfig,
  slotById: ReadonlyMap<number, number>,
): { cellReg: Int32Array; regPacked: Array<[number, number, number]> } {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const cellReg = new Int32Array(n);
  const mixToRegId = new Map<string, number>();
  const regPacked: Array<[number, number, number]> = [[0, 0, 0]]; // 1-indexed
  const slotShares = new Float64Array(16);
  const slotQuant = new Uint8Array(16);
  const hasCsr = config.shareOffsets.length === n + 1;

  for (let c = 0; c < n; c++) {
    if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
    const primaryId = config.primaryIdArr[c]!;
    if (primaryId <= 0) continue;

    const packed = packCellQuantizedShares(c, primaryId, config, hasCsr, slotById, slotShares, slotQuant);
    const key = `${packed[0]}:${packed[1]}:${packed[2]}`;
    let regId = mixToRegId.get(key);
    if (regId === undefined) {
      regId = regPacked.length;
      mixToRegId.set(key, regId);
      regPacked.push(packed);
    }
    cellReg[c] = regId;
  }

  const fillOwner = getLakeFillOwner(state);
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c]! >= 1) {
      const src = fillOwner[c]!;
      cellReg[c] = src >= 0 ? cellReg[src]! : 0;
    }
  }
  return { cellReg, regPacked };
}

/**
 * Shared on-demand GeoJSON builder for multi-share hatched map overlays (Religions, Languages,
 * and future Cultures). Packs quantized 4-bit proportional weights (`0..10`) for ALL 16 palette
 * slots simultaneously across `category`, `scalarA`, and `scalarB` (20 + 20 + 24 = 64 exact
 * integer bits in IEEE-754 float32), supporting arbitrarily many overlapping shares per region.
 */
function buildShareOverlayGeoJsonSource(
  state: WorldState,
  config: ShareOverlayConfig,
): GeoJSON.FeatureCollection {
  const { meta, mesh } = state;
  if (config.entities.length === 0 || mesh.cellCount === 0) {
    return { type: 'FeatureCollection', features: [] };
  }

  const slotById = buildEntitySlotMap(config.palette, config.entities);
  const { cellReg, regPacked } = assignShareRegions(state, config, slotById);

  const topo = config.prebuiltTopo ?? buildVoronoiTopology(state);
  const graph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => cellReg[c]!,
    deriveSeed(meta.worldSeed, config.seedKey),
  );

  const features: GeoJSON.Feature[] = [];
  const sortedRegs = Array.from(graph.polygonsByRegion.keys()).sort((a, b) => a - b);
  for (const reg of sortedRegs) {
    const [w0, w1, w2] = regPacked[reg] ?? [0, 0, 0];
    for (const polyRings of graph.polygonsByRegion.get(reg)!) {
      features.push({
        type: 'Feature',
        id: features.length + 1,
        properties: { category: w0, scalarA: w1, scalarB: w2 },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }

  return { type: 'FeatureCollection', features };
}

/**
 * Standalone on-demand GeoJSON builder for the Religions map overlay.
 * Intentionally NOT called by `buildWorldGeoJsonSources` so cold loads pay 0 ms while hidden.
 */
export function buildReligionGeoJsonSource(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): GeoJSON.FeatureCollection {
  return buildShareOverlayGeoJsonSource(state, {
    palette: RELIGION_PALETTE,
    entities: state.religions,
    primaryIdArr: state.cells.religionId,
    shareOffsets: state.cells.religionShareOffsets,
    shareIds: state.cells.religionShareIds,
    shareWeights: state.cells.religionShareWeights,
    seedKey: 'tiles:religions',
    prebuiltTopo,
  });
}

/**
 * Standalone on-demand GeoJSON builder for the Languages map overlay.
 * Intentionally NOT called by `buildWorldGeoJsonSources` so cold loads pay 0 ms while hidden.
 */
export function buildLanguageGeoJsonSource(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): GeoJSON.FeatureCollection {
  return buildShareOverlayGeoJsonSource(state, {
    palette: LANGUAGE_PALETTE,
    entities: state.languages,
    primaryIdArr: state.cells.languageId,
    shareOffsets: state.cells.languageShareOffsets,
    shareIds: state.cells.languageShareIds,
    shareWeights: state.cells.languageShareWeights,
    seedKey: 'tiles:languages',
    prebuiltTopo,
  });
}

/**
 * Standalone on-demand GeoJSON builder for the Cultures map overlay.
 * Intentionally NOT called by `buildWorldGeoJsonSources` so cold loads pay 0 ms while hidden.
 */
export function buildCultureGeoJsonSource(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): GeoJSON.FeatureCollection {
  return buildShareOverlayGeoJsonSource(state, {
    palette: CULTURE_PALETTE,
    entities: state.cultures,
    primaryIdArr: state.cells.cultureId,
    shareOffsets: state.cells.cultureShareOffsets,
    shareIds: state.cells.cultureShareIds,
    shareWeights: state.cells.cultureShareWeights,
    seedKey: 'tiles:cultures',
    prebuiltTopo,
  });
}

export interface SubdivisionOverlaySources {
  polygons: GeoJSON.FeatureCollection;
  borders: GeoJSON.FeatureCollection;
  labels: GeoJSON.FeatureCollection;
}
