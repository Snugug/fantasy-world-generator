// Polity label anchor/bounds summaries and street-level city accessibility coordinate projection.
import {
  CITY_METER_SCALE,
  degToRad,
  lonLatToMercatorNormalized,
  mercatorNormalizedToLonLat,
  type GeoBounds,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { computePolityLabelAnchors } from '@fantasy-maps/tiles';
import type { CityA11yLandmark, CityA11yWard, PolityGeoSummary } from '../../../worker/protocol.js';

/** Projects local settlement meters using the exact linearized Web Mercator basis used by city-tile.ts. */
function cityMetersToLonLat(
  originLon: number,
  originLat: number,
  dxMeters: number,
  dyMeters: number,
  planetRadiusMeters: number,
): [number, number] {
  const [originNx, originNy] = lonLatToMercatorNormalized(originLon, originLat);
  const cosLat = Math.max(1e-4, Math.cos(degToRad(originLat)));
  const worldMetersAtLat = 2 * Math.PI * planetRadiusMeters * cosLat;
  const nx = Math.min(1, Math.max(0, originNx + dxMeters / worldMetersAtLat));
  const ny = Math.min(1 - 1e-7, Math.max(1e-7, originNy - dyMeters / worldMetersAtLat));
  return mercatorNormalizedToLonLat(nx, ny);
}

/** Computes geographic bounds and exact country-label anchors for each polity, falling back to centroid/capital. */
export function computePolityGeoSummaries(state: WorldState): Record<number, PolityGeoSummary> {
  const accum = new Map<
    number,
    {
      minLon: number;
      minLat: number;
      maxLon: number;
      maxLat: number;
      sumLon: number;
      sumLat: number;
      count: number;
    }
  >();

  const { cells, mesh } = state;
  for (let i = 0; i < mesh.cellCount; i++) {
    if (cells.elevationMeters[i]! < 0) continue;
    const pid = cells.polityId[i]!;
    if (pid <= 0) continue;
    const lon = mesh.cellLon[i]!;
    const lat = mesh.cellLat[i]!;
    let entry = accum.get(pid);
    if (!entry) {
      entry = {
        minLon: lon,
        minLat: lat,
        maxLon: lon,
        maxLat: lat,
        sumLon: lon,
        sumLat: lat,
        count: 1,
      };
      accum.set(pid, entry);
    } else {
      if (lon < entry.minLon) entry.minLon = lon;
      if (lon > entry.maxLon) entry.maxLon = lon;
      if (lat < entry.minLat) entry.minLat = lat;
      if (lat > entry.maxLat) entry.maxLat = lat;
      entry.sumLon += lon;
      entry.sumLat += lat;
      entry.count++;
    }
  }

  const labelAnchors =
    mesh.cellNeighborOffsets && mesh.cellNeighborIds && mesh.cellBoundaryFlags
      ? computePolityLabelAnchors(state)
      : null;

  const settlementById = new Map(state.settlements.map((s) => [s.id, s]));
  const result: Record<number, PolityGeoSummary> = {};

  for (const polity of state.polities) {
    const entry = accum.get(polity.id);
    if (entry && entry.count > 0) {
      const bounds: GeoBounds = {
        minLon: entry.minLon,
        minLat: entry.minLat,
        maxLon: entry.maxLon,
        maxLat: entry.maxLat,
      };
      const labelAnchor = labelAnchors?.get(polity.id);
      result[polity.id] = {
        anchorLon: labelAnchor ? labelAnchor[0] : entry.sumLon / entry.count,
        anchorLat: labelAnchor ? labelAnchor[1] : entry.sumLat / entry.count,
        bounds,
      };
    } else {
      const cap = settlementById.get(polity.capitalSettlementId);
      const anchorLon = cap ? cap.lon : (state.meta.bounds.minLon + state.meta.bounds.maxLon) * 0.5;
      const anchorLat = cap ? cap.lat : (state.meta.bounds.minLat + state.meta.bounds.maxLat) * 0.5;
      const pad = 0.5;
      result[polity.id] = {
        anchorLon,
        anchorLat,
        bounds: {
          minLon: anchorLon - pad,
          minLat: anchorLat - pad,
          maxLon: anchorLon + pad,
          maxLat: anchorLat + pad,
        },
      };
    }
  }

  return result;
}

/** Projects street-level ward and landmark centroids from local settlement meters to geographic coordinates. */
export function extractCityA11yDetails(
  settlement: Settlement,
  geom: RealizedSettlementGeometry,
  planetRadiusMeters: number,
): { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] } {
  const wards: CityA11yWard[] = geom.wards.map((w) => {
    const [lon, lat] = cityMetersToLonLat(
      settlement.lon,
      settlement.lat,
      w.centroid[0],
      w.centroid[1],
      planetRadiusMeters,
    );
    const outline: number[] = [];
    for (let i = 0; i + 1 < w.ring.length; i += 2) {
      outline.push(
        ...cityMetersToLonLat(
          settlement.lon,
          settlement.lat,
          w.ring[i]! / CITY_METER_SCALE,
          w.ring[i + 1]! / CITY_METER_SCALE,
          planetRadiusMeters,
        ),
      );
    }
    return {
      id: w.wardId,
      name: w.name,
      landUse: w.landUse,
      lon,
      lat,
      outline,
    };
  });

  const landmarks: CityA11yLandmark[] = geom.landmarks.map((lm) => {
    const [lon, lat] = cityMetersToLonLat(
      settlement.lon,
      settlement.lat,
      lm.centroid[0],
      lm.centroid[1],
      planetRadiusMeters,
    );
    return {
      institutionId: lm.institutionId,
      localizedLabel: lm.localizedLabel,
      kind: lm.kind,
      scale: lm.scale,
      lon,
      lat,
    };
  });

  return { wards, landmarks };
}
