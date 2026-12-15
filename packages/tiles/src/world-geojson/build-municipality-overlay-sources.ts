// `buildMunicipalityOverlaySources`, `buildVolcanoesGeoJsonSource`, `buildSeismicZonesGeoJsonSource`, `buildFaultLinesGeoJsonSource`, `buildLandUseGeoJsonSource`.
import { computeRegionLabelAnchors } from './build-province-overlay-sources.js';
import type { SubdivisionOverlaySources } from './build-share-overlay-geo-json-source.js';
import { buildVoronoiTopology } from './build-voronoi-topology.js';
import { extractSmoothedRegionGraph } from './extract-smoothed-region-graph.js';
import { flatCoordsToLine, type Point2D, type VoronoiTopology } from './group-rings-into-polygons.js';
import { getLakeFillOwner } from './lake-fill-owner.js';
import { deriveSeed, type WorldState } from '@fantasy-maps/core';

/**
 * Standalone on-demand GeoJSON builder for the Municipalities overlay (tonal polygons, strictly
 * internal intra-province borders, and closer-zoom interior labels). Intentionally NOT called by
 * `buildWorldGeoJsonSources` so cold loads pay 0 ms while hidden.
 */
export function buildMunicipalityOverlaySources(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): SubdivisionOverlaySources {
  const { meta, mesh, cells } = state;
  const municipalities = state.municipalities ?? [];
  const muniArr = cells.municipalityId;
  if (municipalities.length === 0 || mesh.cellCount === 0 || !muniArr) {
    return {
      polygons: { type: 'FeatureCollection', features: [] },
      borders: { type: 'FeatureCollection', features: [] },
      labels: { type: 'FeatureCollection', features: [] },
    };
  }

  const muniById = new Map<number, (typeof municipalities)[number]>();
  for (const m of municipalities) muniById.set(m.id, m);

  const topo = prebuiltTopo ?? buildVoronoiTopology(state);
  const fillOwner = getLakeFillOwner(state);
  const graph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => {
      const src = fillOwner[c]!;
      return src >= 0 ? muniArr[src]! : 0;
    },
    deriveSeed(meta.worldSeed, 'tiles:polities'),
  );

  const polygonFeatures: GeoJSON.Feature[] = [];
  const sortedRegs = Array.from(graph.polygonsByRegion.keys()).sort((a, b) => a - b);
  for (const muniId of sortedRegs) {
    const muni = muniById.get(muniId);
    if (!muni) continue;
    for (const polyRings of graph.polygonsByRegion.get(muniId)!) {
      polygonFeatures.push({
        type: 'Feature',
        id: muniId,
        properties: { category: muni.polityId, scalarA: muni.tintIndex, scalarB: muni.id },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }

  // Strictly internal intra-province borders only (never double-draw national or provincial borders)
  const borderFeatures: GeoJSON.Feature[] = [];
  for (const ch of graph.chains) {
    if (!ch.isLandBorder) continue;
    if (ch.regLeft <= 0 || ch.regRight <= 0) continue;
    if (ch.pts.length < 2) continue;
    const mLeft = muniById.get(ch.regLeft);
    const mRight = muniById.get(ch.regRight);
    if (!mLeft || !mRight || mLeft.provinceId !== mRight.provinceId) continue;
    borderFeatures.push({
      type: 'Feature',
      id: borderFeatures.length + 1,
      properties: { category: mLeft.polityId, scalarA: 1, scalarB: 0 },
      geometry: {
        type: 'LineString',
        coordinates: ch.pts.map((p): Point2D => [p[0], p[1]]),
      },
    });
  }

  const avoidByMuni = new Map<number, Array<[number, number]>>();
  for (const m of municipalities) avoidByMuni.set(m.id, []);
  for (const s of state.settlements) {
    const muniId = s.municipalityId ?? muniArr[s.cellId] ?? 0;
    if (muniId > 0) {
      avoidByMuni.get(muniId)?.push([s.lon, s.lat]);
    }
  }

  const anchors = computeRegionLabelAnchors(state, muniArr, avoidByMuni);
  const labelFeatures: GeoJSON.Feature[] = [];
  for (const m of municipalities) {
    const coords = anchors.get(m.id);
    if (!coords) continue;
    labelFeatures.push({
      type: 'Feature',
      id: 400_000 + m.id,
      properties: {
        name: m.name,
        category: 7,
        priority: 15,
        minZoom: 6,
      },
      geometry: { type: 'Point', coordinates: coords },
    });
  }

  return {
    polygons: { type: 'FeatureCollection', features: polygonFeatures },
    borders: { type: 'FeatureCollection', features: borderFeatures },
    labels: { type: 'FeatureCollection', features: labelFeatures },
  };
}

/**
 * Builds the always-visible Volcanoes point GeoJSON source.
 * Categories: `30` = dormant volcano, `31` = active volcano.
 */
export function buildVolcanoesGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection {
  if (!state.volcanoes || state.volcanoes.length === 0) {
    return { type: 'FeatureCollection', features: [] };
  }
  const features: GeoJSON.Feature[] = state.volcanoes.map((v) => ({
    type: 'Feature',
    id: v.id,
    properties: {
      name: v.name,
      kind: v.kind,
      activity: v.activity,
      tectonicSetting: v.tectonicSetting,
      elevationMeters: v.elevationMeters,
      category: v.activity === 'active' ? 31 : 30,
      priority: v.activity === 'active' ? 100 + v.elevationMeters * 0.01 : 50 + v.elevationMeters * 0.01,
      minZoom: 0,
    },
    geometry: {
      type: 'Point',
      coordinates: [v.lon, v.lat],
    },
  }));
  return { type: 'FeatureCollection', features };
}

/**
 * Lazily builds the Seismic Zones dissolved polygon GeoJSON source (0 ms overhead when off).
 * Categories: `1` = moderate (65..124), `2` = high (125..189), `3` = severe (190..255).
 */
export function buildSeismicZonesGeoJsonSource(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): GeoJSON.FeatureCollection {
  const { meta, mesh, cells } = state;
  if (mesh.cellCount === 0 || !cells.seismicHazard || cells.seismicHazard.length !== mesh.cellCount) {
    return { type: 'FeatureCollection', features: [] };
  }

  let anySeismic = false;
  const bandByCell = new Int32Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) {
    const h = cells.seismicHazard[c]!;
    if (h >= 190) {
      bandByCell[c] = 3;
      anySeismic = true;
    } else if (h >= 125) {
      bandByCell[c] = 2;
      anySeismic = true;
    } else if (h >= 65) {
      bandByCell[c] = 1;
      anySeismic = true;
    }
  }
  if (!anySeismic) {
    return { type: 'FeatureCollection', features: [] };
  }

  const topo = prebuiltTopo ?? buildVoronoiTopology(state);
  const seisGraph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => bandByCell[c]!,
    deriveSeed(meta.worldSeed, 'tiles:seismic-zones'),
  );

  const features: GeoJSON.Feature[] = [];
  for (const band of [1, 2, 3]) {
    const polys = seisGraph.polygonsByRegion.get(band);
    if (!polys) continue;
    for (const polyRings of polys) {
      features.push({
        type: 'Feature',
        id: features.length + 1,
        properties: { category: band, scalarA: band / 3, scalarB: 0 },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Lazily builds the active Fault Lines GeoJSON source from `state.tectonicBoundaries`
 * (0 ms overhead when Seismic Zones overlay is off).
 */
export function buildFaultLinesGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection {
  if (!state.tectonicBoundaries || state.tectonicBoundaries.length === 0) {
    return { type: 'FeatureCollection', features: [] };
  }
  const features: GeoJSON.Feature[] = [];
  for (const b of state.tectonicBoundaries) {
    if (b.intensity < 0.25) continue;
    const pts = flatCoordsToLine(b.coordinates);
    if (pts.length < 2) continue;
    const cat =
      b.kind === 'convergent-subduction'
        ? 1
        : b.kind === 'convergent-collision'
          ? 2
          : b.kind === 'transform'
            ? 3
            : 4;
    features.push({
      type: 'Feature',
      id: b.id,
      properties: {
        kind: b.kind,
        category: cat,
        scalarA: b.intensity,
        scalarB: 0,
      },
      geometry: {
        type: 'LineString',
        coordinates: pts,
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Lazily builds the dissolved Rural Land Use polygon GeoJSON source (0 ms overhead when off).
 * Categories match `RURAL_LAND_USE_CODE` (`1..8`).
 */
export function buildLandUseGeoJsonSource(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): GeoJSON.FeatureCollection {
  const { meta, mesh, cells } = state;
  const lu = cells.ruralLandUse;
  if (mesh.cellCount === 0 || !lu || lu.length !== mesh.cellCount) {
    return { type: 'FeatureCollection', features: [] };
  }

  let anyUse = false;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (lu[c]! > 0) {
      anyUse = true;
      break;
    }
  }
  if (!anyUse) {
    return { type: 'FeatureCollection', features: [] };
  }

  const topo = prebuiltTopo ?? buildVoronoiTopology(state);
  const fillOwner = getLakeFillOwner(state);
  const luGraph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => {
      const src = fillOwner[c]!;
      return src >= 0 ? lu[src]! : 0;
    },
    deriveSeed(meta.worldSeed, 'tiles:land-use'),
  );

  const features: GeoJSON.Feature[] = [];
  for (let code = 1; code <= 8; code++) {
    const polys = luGraph.polygonsByRegion.get(code);
    if (!polys) continue;
    for (const polyRings of polys) {
      features.push({
        type: 'Feature',
        id: features.length + 1,
        properties: { category: code, scalarA: code / 8, scalarB: 0 },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}
