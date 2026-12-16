// `buildProvinceOverlaySources`.
import type { SubdivisionOverlaySources } from './build-share-overlay-geo-json-source.js';
import { buildVoronoiTopology } from './build-voronoi-topology.js';
import { extractSmoothedRegionGraph } from './extract-smoothed-region-graph.js';
import type { Point2D, VoronoiTopology } from './group-rings-into-polygons.js';
import { getLakeFillOwner } from './lake-fill-owner.js';
import { anchoredRegionLabels, provinceLabelAnchors } from './label-anchor-accel.js';
import { deriveSeed, type WorldState } from '@fantasy-maps/core';

/**
 * Standalone on-demand GeoJSON builder for the Provinces overlay (tonal polygons, strictly internal
 * intra-polity borders, and interior uppercase labels). Intentionally NOT called by
 * `buildWorldGeoJsonSources` so cold loads pay 0 ms while hidden.
 */
export function buildProvinceOverlaySources(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): SubdivisionOverlaySources {
  const { meta, mesh, cells } = state;
  const provinces = state.provinces ?? [];
  if (provinces.length === 0 || mesh.cellCount === 0) {
    return {
      polygons: { type: 'FeatureCollection', features: [] },
      borders: { type: 'FeatureCollection', features: [] },
      labels: { type: 'FeatureCollection', features: [] },
    };
  }

  const provById = new Map(provinces.map((p) => [p.id, p]));

  const topo = prebuiltTopo ?? buildVoronoiTopology(state);
  const fillOwner = getLakeFillOwner(state);
  const graph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => {
      const src = fillOwner[c]!;
      return src >= 0 ? cells.provinceId[src]! : 0;
    },
    deriveSeed(meta.worldSeed, 'tiles:polities'),
  );

  const polygonFeatures: GeoJSON.Feature[] = [];
  const sortedRegs = Array.from(graph.polygonsByRegion.keys()).sort((a, b) => a - b);
  for (const provId of sortedRegs) {
    const prov = provById.get(provId);
    if (!prov) continue;
    for (const polyRings of graph.polygonsByRegion.get(provId)!) {
      polygonFeatures.push({
        type: 'Feature',
        id: provId,
        properties: { category: prov.polityId, scalarA: prov.tintIndex, scalarB: prov.id },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }

  // Strictly internal intra-polity borders only (never double-draw national borders)
  const borderFeatures: GeoJSON.Feature[] = [];
  for (const ch of graph.chains) {
    if (!ch.isLandBorder) continue;
    if (ch.regLeft <= 0 || ch.regRight <= 0) continue;
    if (ch.pts.length < 2) continue;
    const pLeft = provById.get(ch.regLeft);
    const pRight = provById.get(ch.regRight);
    if (!pLeft || !pRight || pLeft.polityId !== pRight.polityId) continue;
    borderFeatures.push({
      type: 'Feature',
      id: borderFeatures.length + 1,
      properties: { category: pLeft.polityId, scalarA: 1, scalarB: 0 },
      geometry: {
        type: 'LineString',
        coordinates: ch.pts.map((p): Point2D => [p[0], p[1]]),
      },
    });
  }

  const labelFeatures = anchoredRegionLabels(provinces, provinceLabelAnchors(state), 300_000, { category: 6, priority: 60, minZoom: 4 });

  return {
    polygons: { type: 'FeatureCollection', features: polygonFeatures },
    borders: { type: 'FeatureCollection', features: borderFeatures },
    labels: { type: 'FeatureCollection', features: labelFeatures },
  };
}
