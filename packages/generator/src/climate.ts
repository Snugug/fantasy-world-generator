import { degToRad, PIN_CLIMATE, type WorldState } from '@fantasy-maps/core';

function prevailingWindVector(latDeg: number): [number, number] {
  const absLat = Math.abs(latDeg);
  const hemi = latDeg >= 0 ? 1 : -1;
  if (absLat < 30) {
    // Trade winds blowing west-equatorward
    return [-0.88, -0.47 * hemi];
  }
  if (absLat < 60) {
    // Westerlies blowing east-poleward
    return [0.89, 0.45 * hemi];
  }
  // Polar easterlies
  return [-0.85, -0.52 * hemi];
}

export function generateClimate(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const tempOffset = meta.params.temperatureOffsetC ?? 0;

  // 1. Temperature: solar insolation by latitude + mountain lapse rate + temperatureOffsetC
  for (let c = 0; c < mesh.cellCount; c++) {
    if ((cells.pinnedMask[c]! & PIN_CLIMATE) !== 0) continue;
    const lat = mesh.cellLat[c]!;
    const cosLat = Math.max(0, Math.cos(degToRad(Math.abs(lat))));
    const seaLevelTemp = -18.5 + 45.0 * Math.pow(cosLat, 1.35);
    const altKm = Math.max(0, cells.elevationMeters[c]!) / 1000;
    const highSummitCool = altKm > 2.0 ? (altKm - 2.0) * 1.2 : 0;
    cells.tempMeanC[c] = seaLevelTemp - 6.8 * altKm - highSummitCool + tempOffset;
    cells.tempSeasonalityC[c] = 2.0 + 22.0 * Math.pow(Math.sin(degToRad(Math.abs(lat))), 1.4);
  }

  // 2. Precipitation: iterative upwind moisture advection + orographic rain shadow
  const humidity = new Float32Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! < 0) {
      const warmthFactor = Math.max(0.32, Math.min(1.4, (cells.tempMeanC[c]! + 16) / 30));
      humidity[c] = 1.0 * warmthFactor;
    } else {
      humidity[c] = 0.22;
    }
  }

  const nextHumidity = new Float32Array(mesh.cellCount);
  const precipAccum = new Float32Array(mesh.cellCount);

  for (let pass = 0; pass < 14; pass++) {
    for (let c = 0; c < mesh.cellCount; c++) {
      if (cells.elevationMeters[c]! < 0) {
        nextHumidity[c] = humidity[c]!;
        precipAccum[c] = precipAccum[c]! + humidity[c]! * 85;
        continue;
      }

      const [wx, wy] = prevailingWindVector(mesh.cellLat[c]!);
      const start = mesh.cellNeighborOffsets[c]!;
      const end = mesh.cellNeighborOffsets[c + 1]!;
      let weightedHum = 0;
      let weightSum = 0;
      let upwindElev = cells.elevationMeters[c]!;

      for (let i = start; i < end; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        const dx = mesh.cellLon[c]! - mesh.cellLon[nb]!;
        const dy = mesh.cellLat[c]! - mesh.cellLat[nb]!;
        const len = Math.hypot(dx, dy) || 1;
        const align = (dx * wx + dy * wy) / len;
        if (align > 0.05) {
          weightedHum += humidity[nb]! * align;
          weightSum += align;
          upwindElev = cells.elevationMeters[nb]!;
        }
      }

      const incoming = weightSum > 0 ? weightedHum / weightSum : humidity[c]! * 0.7;
      const elev = Math.max(0, cells.elevationMeters[c]!);
      const rise = Math.max(0, elev - Math.max(0, upwindElev));
      const orographic = Math.min(0.55, rise / 1800);
      const baseDrop = 0.09 + orographic;
      const rainedOut = incoming * baseDrop;
      precipAccum[c] = precipAccum[c]! + rainedOut * 1150;
      nextHumidity[c] = Math.max(0.03, incoming - rainedOut * 0.85);
    }
    humidity.set(nextHumidity);
  }

  for (let c = 0; c < mesh.cellCount; c++) {
    if ((cells.pinnedMask[c]! & PIN_CLIMATE) !== 0) continue;
    cells.precipMm[c] = Math.max(25, precipAccum[c]! * meta.params.rainfallMultiplier);
  }
}
