// `NaturalLandmarkGeoInput`, `buildNaturalLandmarksGeoJsonSource`.

export interface NaturalLandmarkGeoInput {
  id: string;
  kind: 'peak' | 'forest' | 'lake';
  name: string;
  lon: number;
  lat: number;
  elevationM?: number;
  areaKm2?: number;
  cellCount?: number;
}

function rankNaturalLandmark(lm: NaturalLandmarkGeoInput): {
  category: number;
  priority: number;
  minZoom: number;
} {
  if (lm.kind === 'peak') {
    const elev = lm.elevationM ?? 0;
    if (elev >= 3200) return { category: 60, priority: 78, minZoom: 3 };
    if (elev >= 2200) return { category: 60, priority: 64, minZoom: 4 };
    return { category: 60, priority: 50, minZoom: 5 };
  }
  if (lm.kind === 'forest') {
    const areaKm2 = lm.areaKm2 ?? 0;
    if (areaKm2 >= 6000) return { category: 61, priority: 72, minZoom: 3 };
    if (areaKm2 >= 3000) return { category: 61, priority: 60, minZoom: 5 };
    return { category: 61, priority: 48, minZoom: 6 };
  }
  const areaKm2 = lm.areaKm2 ?? 0;
  const cellCount = lm.cellCount ?? 0;
  if (areaKm2 >= 1800 || cellCount >= 8) return { category: 62, priority: 74, minZoom: 3 };
  if (areaKm2 >= 450 || cellCount >= 3) return { category: 62, priority: 62, minZoom: 4 };
  return { category: 62, priority: 50, minZoom: 5 };
}

/**
 * Builds the Point GeoJSON source for named mountain peaks (`60`), subdivided forests (`61`),
 * and lakes (`62`), ordered by prominence so major landmarks appear early and all landmarks label cleanly.
 */
export function buildNaturalLandmarksGeoJsonSource(
  landmarks: readonly NaturalLandmarkGeoInput[],
): GeoJSON.FeatureCollection {
  if (landmarks.length === 0) {
    return { type: 'FeatureCollection', features: [] };
  }
  const features: GeoJSON.Feature[] = landmarks.map((lm, index) => {
    const { category, priority, minZoom } = rankNaturalLandmark(lm);
    return {
      type: 'Feature',
      id: 700_000 + index,
      properties: {
        name: lm.name,
        landmarkId: lm.id,
        kind: lm.kind,
        category,
        priority,
        minZoom,
      },
      geometry: {
        type: 'Point',
        coordinates: [lm.lon, lm.lat],
      },
    };
  });
  return { type: 'FeatureCollection', features };
}
