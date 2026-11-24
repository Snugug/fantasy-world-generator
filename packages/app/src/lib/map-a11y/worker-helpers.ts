import {
  localMetersToLonLat,
  type GeoBounds,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import type {
  CityA11yLandmark,
  CityA11yWard,
  PolityGeoSummary,
} from '../../worker/protocol.js';

/** Computes geographic bounds and centroid anchors for each polity from land cells, falling back to capital coordinates. */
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
      result[polity.id] = {
        anchorLon: entry.sumLon / entry.count,
        anchorLat: entry.sumLat / entry.count,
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
    const [lon, lat] = localMetersToLonLat(
      settlement.lon,
      settlement.lat,
      w.centroid[0],
      w.centroid[1],
      planetRadiusMeters,
    );
    return {
      id: w.wardId,
      name: w.name,
      landUse: w.landUse,
      lon,
      lat,
    };
  });

  const landmarks: CityA11yLandmark[] = geom.landmarks.map((lm) => {
    const [lon, lat] = localMetersToLonLat(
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
