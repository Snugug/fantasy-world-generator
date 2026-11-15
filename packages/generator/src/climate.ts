import { degToRad, PIN_CLIMATE, type WorldState } from '@fantasy-maps/core';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Smooth, continuous planetary surface wind vector `(wx, wy)` by latitude (eastward `wx`, northward `wy`),
 * avoiding any discontinuous flip across the subtropical ridge (~28°–30°).
 */
function prevailingWindVector(latDeg: number): [number, number] {
  const absLat = Math.abs(latDeg);
  const hemi = latDeg >= 0 ? 1 : -1;

  // Zonal transition: Trade easterlies -> Mid-latitude westerlies (21°..35°) -> Polar easterlies (55°..66°)
  const tSub = smoothstep(21, 35, absLat);
  const tPol = smoothstep(55, 66, absLat);
  const zonalLowMid = -0.84 * (1 - tSub) + 0.88 * tSub;
  const wx = zonalLowMid * (1 - tPol) - 0.76 * tPol;

  // Meridional component: equatorward Hadley convergence in tropics, poleward Ferrel drift in mid-latitudes
  const wyHadley = -0.34 * hemi * (1 - smoothstep(16, 29, absLat));
  const wyFerrel = 0.32 * hemi * smoothstep(27, 41, absLat) * (1 - tPol);
  const wyPolar = -0.34 * hemi * tPol;
  const wy = wyHadley + wyFerrel + wyPolar;

  return [wx, wy];
}

function latitudinalCirculationFactor(absLat: number): {
  convectiveFactor: number;
  itczBoost: number;
  eddyMix: number;
} {
  // Strong convective uplift in the Equatorial/Tropical ITCZ (0°–18°)
  const itczBoost = 0.58 * Math.exp(-Math.pow(absLat / 15.5, 2));
  // Gentle subtropical ridge modulation (~27°), never starving continents
  const subtropicalDip = -0.08 * Math.exp(-Math.pow((absLat - 27.5) / 6.5, 2));
  // Mid-latitude baroclinic storm track uplift (~46°)
  const stormTrackBoost = 0.14 * Math.exp(-Math.pow((absLat - 46) / 10.5, 2));
  const convectiveFactor = Math.max(0.82, 1.0 + itczBoost + subtropicalDip + stormTrackBoost);

  // Stronger monsoon / sea-breeze / synoptic eddy dispersion across subtropics & tropics
  const subtropicalZone = Math.exp(-Math.pow((absLat - 24) / 15, 2));
  const eddyMix = 0.32 + 0.18 * subtropicalZone;

  return { convectiveFactor, itczBoost, eddyMix };
}

const GRID_X = 72;
const GRID_Y = 48;
const NEIGHBOR_OFFSETS: ReadonlyArray< readonly [number, number, number] > = [
  [-1, 0, 1],
  [1, 0, 1],
  [0, -1, 1],
  [0, 1, 1],
  [-1, -1, Math.SQRT1_2],
  [1, -1, Math.SQRT1_2],
  [-1, 1, Math.SQRT1_2],
  [1, 1, Math.SQRT1_2],
];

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

  // 2. Scale-invariant 2D atmospheric moisture transport + monsoon/eddy dispersion + rain shadows
  const { minLon, maxLon, minLat, maxLat } = meta.bounds;
  const spanLon = Math.max(1e-5, maxLon - minLon);
  const spanLat = Math.max(1e6 * 1e-11, maxLat - minLat);
  const totalGrid = GRID_X * GRID_Y;

  const gridCount = new Uint32Array(totalGrid);
  const gridOceanCount = new Uint32Array(totalGrid);
  const gridElevSum = new Float64Array(totalGrid);
  const gridTempSum = new Float64Array(totalGrid);

  for (let c = 0; c < mesh.cellCount; c++) {
    const u = clamp((mesh.cellLon[c]! - minLon) / spanLon, 0, 0.999999);
    const v = clamp((mesh.cellLat[c]! - minLat) / spanLat, 0, 0.999999);
    const gx = Math.floor(u * GRID_X);
    const gy = Math.floor(v * GRID_Y);
    const g = gy * GRID_X + gx;
    gridCount[g] = gridCount[g]! + 1;
    const elev = cells.elevationMeters[c]!;
    if (elev < 0) {
      gridOceanCount[g] = gridOceanCount[g]! + 1;
    }
    gridElevSum[g] = gridElevSum[g]! + elev;
    gridTempSum[g] = gridTempSum[g]! + cells.tempMeanC[c]!;
  }

  const gridOceanFrac = new Float32Array(totalGrid);
  const gridElev = new Float32Array(totalGrid);
  const gridTemp = new Float32Array(totalGrid);
  const gridLat = new Float32Array(totalGrid);

  for (let gy = 0; gy < GRID_Y; gy++) {
    const cellLat = minLat + ((gy + 0.5) / GRID_Y) * spanLat;
    const cosLat = Math.max(0, Math.cos(degToRad(Math.abs(cellLat))));
    const fallbackSeaTemp = -18.5 + 45.0 * Math.pow(cosLat, 1.35) + tempOffset;
    for (let gx = 0; gx < GRID_X; gx++) {
      const g = gy * GRID_X + gx;
      gridLat[g] = cellLat;
      const cnt = gridCount[g]!;
      if (cnt > 0) {
        gridOceanFrac[g] = gridOceanCount[g]! / cnt;
        gridElev[g] = gridElevSum[g]! / cnt;
        gridTemp[g] = gridTempSum[g]! / cnt;
      } else {
        gridOceanFrac[g] = 0;
        gridElev[g] = 120;
        gridTemp[g] = fallbackSeaTemp;
      }
    }
  }

  // Fill any empty coarse grid bins from immediate populated neighbors
  for (let gy = 0; gy < GRID_Y; gy++) {
    for (let gx = 0; gx < GRID_X; gx++) {
      const g = gy * GRID_X + gx;
      if (gridCount[g]! > 0) continue;
      let sumO = 0;
      let sumE = 0;
      let sumT = 0;
      let nPop = 0;
      for (const [ox, oy] of NEIGHBOR_OFFSETS) {
        const nx = gx + ox;
        const ny = gy + oy;
        if (nx < 0 || nx >= GRID_X || ny < 0 || ny >= GRID_Y) continue;
        const ng = ny * GRID_X + nx;
        if (gridCount[ng]! > 0) {
          sumO += gridOceanFrac[ng]!;
          sumE += gridElev[ng]!;
          sumT += gridTemp[ng]!;
          nPop++;
        }
      }
      if (nPop > 0) {
        gridOceanFrac[g] = sumO / nPop;
        gridElev[g] = sumE / nPop;
        gridTemp[g] = sumT / nPop;
      }
    }
  }

  const widthKm = Math.max(300, meta.params.mapWidthKm || 1600);
  const stepKm = widthKm / GRID_X;
  const stepScale = clamp(stepKm / 28, 0.35, 1.85);

  const oceanSourceHum = new Float32Array(totalGrid);
  const boundaryInflowHum = new Float32Array(totalGrid);
  const gridHum = new Float32Array(totalGrid);
  const nextGridHum = new Float32Array(totalGrid);

  for (let g = 0; g < totalGrid; g++) {
    const temp = gridTemp[g]!;
    const absLat = Math.abs(gridLat[g]!);
    const { convectiveFactor } = latitudinalCirculationFactor(absLat);

    // Clausius-Clapeyron maritime moisture capacity (higher over warm subtropical/tropical seas)
    const maritimeCap = clamp(0.46 + 0.030 * temp, 0.34, 1.38);
    oceanSourceHum[g] = maritimeCap;

    // Ambient synoptic moisture entering open lowland sheet borders, blocked by high perimeter rims (e.g. Taklamakan)
    const rimBlock = Math.exp(-Math.max(0, gridElev[g]!) / 1200);
    boundaryInflowHum[g] = clamp(0.72 * maritimeCap * Math.min(1.18, convectiveFactor) * rimBlock, 0.07, 1.16);

    const oFrac = gridOceanFrac[g]!;
    gridHum[g] = oFrac * maritimeCap + (1 - oFrac) * boundaryInflowHum[g]! * 0.75;
  }

  const gridUpwindElev = new Float32Array(totalGrid);

  // Relax 2D advection-diffusion + evapotranspiration recycling + mountain rainout to steady state
  for (let iter = 0; iter < 56; iter++) {
    for (let gy = 0; gy < GRID_Y; gy++) {
      for (let gx = 0; gx < GRID_X; gx++) {
        const g = gy * GRID_X + gx;
        const lat = gridLat[g]!;
        const absLat = Math.abs(lat);
        const [wx, wy] = prevailingWindVector(lat);
        const { convectiveFactor, itczBoost, eddyMix } = latitudinalCirculationFactor(absLat);

        let advWeightedHum = 0;
        let advWeightSum = 0;
        let upwindElevSum = 0;
        let eddyHumSum = 0;
        let eddyWeightSum = 0;

        for (const [ox, oy, invDist] of NEIGHBOR_OFFSETS) {
          const nx = gx + ox;
          const ny = gy + oy;
          const inBounds = nx >= 0 && nx < GRID_X && ny >= 0 && ny < GRID_Y;
          const nbHum = inBounds ? gridHum[ny * GRID_X + nx]! : boundaryInflowHum[g]!;
          const nbElev = inBounds ? Math.max(0, gridElev[ny * GRID_X + nx]!) : Math.max(0, gridElev[g]!);

          eddyHumSum += nbHum * invDist;
          eddyWeightSum += invDist;

          // Vector from neighbor (gx+ox, gy+oy) to current cell (gx, gy) is (-ox, -oy)
          const align = (-ox * wx - oy * wy) * invDist;
          if (align > 0.02) {
            advWeightedHum += nbHum * align;
            upwindElevSum += nbElev * align;
            advWeightSum += align;
          }
        }

        const eddyHum = eddyHumSum / eddyWeightSum;
        const advHum = advWeightSum > 0 ? advWeightedHum / advWeightSum : eddyHum;
        const upElev = advWeightSum > 0 ? upwindElevSum / advWeightSum : Math.max(0, gridElev[g]!);
        gridUpwindElev[g] = upElev;

        const incoming = (1 - eddyMix) * advHum + eddyMix * eddyHum;
        const oFrac = gridOceanFrac[g]!;

        if (oFrac >= 0.98) {
          nextGridHum[g] = oceanSourceHum[g]!;
          continue;
        }

        const elev = Math.max(0, gridElev[g]!);
        const rise = Math.max(0, elev - upElev);
        const descent = Math.max(0, upElev - elev);

        // Orographic uplift strips moisture on windward mountain climbs; Foehn descent dries leeward basins
        const orographicStrip = Math.min(0.34, rise / 1700);
        const foehnDrying = descent > 80 ? Math.min(0.14, descent / 3000) : 0;

        // Warm vegetated lowlands recycle ~45-66% of convective rainfall via evapotranspiration
        const recycle = elev < 1600 ? clamp(0.40 + 0.011 * gridTemp[g]!, 0.28, 0.66) : 0.18;
        const baseDecay = 0.029 * convectiveFactor * (1 - recycle) * stepScale;
        const itczRecharge = elev < 1400 ? 0.018 * itczBoost * stepScale : 0;

        const landHum = clamp(
          incoming * (1 - baseDecay - orographicStrip - foehnDrying * 0.35) + itczRecharge,
          0.05,
          1.42,
        );

        nextGridHum[g] = oFrac > 0
          ? oFrac * oceanSourceHum[g]! + (1 - oFrac) * landHum
          : landHum;
      }
    }
    gridHum.set(nextGridHum);
  }

  // Compute steady-state annual precipitation rate (mm/yr) on the grid before smooth bilinear sampling
  const gridPrecipMm = new Float32Array(totalGrid);
  for (let g = 0; g < totalGrid; g++) {
    const absLat = Math.abs(gridLat[g]!);
    const { convectiveFactor } = latitudinalCirculationFactor(absLat);
    const hum = gridHum[g]!;
    if (gridOceanFrac[g]! >= 0.85 && gridElev[g]! < 0) {
      gridPrecipMm[g] = 1050 * hum * convectiveFactor;
      continue;
    }
    const elev = Math.max(0, gridElev[g]!);
    const upElev = gridUpwindElev[g]!;
    const rise = Math.max(0, elev - upElev);
    const descent = Math.max(0, upElev - elev);
    const orographicFactor = 1.0 + Math.min(1.45, rise / 420);
    const foehnFactor = Math.exp(-descent / 950);
    gridPrecipMm[g] = 1120 * hum * convectiveFactor * orographicFactor * foehnFactor;
  }

  // Bilinearly interpolate onto Voronoi cells + apply fine-scale local Voronoi slope rain-shadow/uplift
  const rainMult = meta.params.rainfallMultiplier;
  for (let c = 0; c < mesh.cellCount; c++) {
    if ((cells.pinnedMask[c]! & PIN_CLIMATE) !== 0) continue;

    const u = clamp(((mesh.cellLon[c]! - minLon) / spanLon) * GRID_X - 0.5, 0, GRID_X - 1.0001);
    const v = clamp(((mesh.cellLat[c]! - minLat) / spanLat) * GRID_Y - 0.5, 0, GRID_Y - 1.0001);
    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const x1 = Math.min(GRID_X - 1, x0 + 1);
    const y1 = Math.min(GRID_Y - 1, y0 + 1);
    const tx = u - x0;
    const ty = v - y0;

    const p00 = gridPrecipMm[y0 * GRID_X + x0]!;
    const p10 = gridPrecipMm[y0 * GRID_X + x1]!;
    const p01 = gridPrecipMm[y1 * GRID_X + x0]!;
    const p11 = gridPrecipMm[y1 * GRID_X + x1]!;
    let precip =
      (p00 * (1 - tx) + p10 * tx) * (1 - ty) +
      (p01 * (1 - tx) + p11 * tx) * ty;

    const cellElev = cells.elevationMeters[c]!;
    if (cellElev >= 0) {
      const [wx, wy] = prevailingWindVector(mesh.cellLat[c]!);
      const start = mesh.cellNeighborOffsets[c]!;
      const end = mesh.cellNeighborOffsets[c + 1]!;
      let upElevSum = 0;
      let wSum = 0;
      for (let i = start; i < end; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        const dx = mesh.cellLon[c]! - mesh.cellLon[nb]!;
        const dy = mesh.cellLat[c]! - mesh.cellLat[nb]!;
        const len = Math.hypot(dx, dy) || 1;
        const align = (dx * wx + dy * wy) / len;
        if (align > 0.05) {
          upElevSum += Math.max(0, cells.elevationMeters[nb]!) * align;
          wSum += align;
        }
      }
      if (wSum > 0) {
        const localUpElev = upElevSum / wSum;
        const localRise = Math.max(0, cellElev - localUpElev);
        const localDescent = Math.max(0, localUpElev - cellElev);
        const localMod = (1.0 + Math.min(0.45, localRise / 900)) * Math.exp(-localDescent / 1800);
        precip *= localMod;
      }
    }

    cells.precipMm[c] = Math.max(25, precip * rainMult);
  }
}
