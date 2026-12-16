import { describe, expect, it } from 'vitest';
import {
  computeGroundField,
  lonLatToMercatorNormalized,
  lonLatToTileXY,
  type River,
  type Waterfall,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/worldgen';
import { polygonCoverage, TERRAIN_TILE_SIZE, TERRAIN_TILE_SKIRT, terrainFieldTile, tileBundle } from './helpers/wasm-tiles.js';
import { buildProvinceOverlaySources } from '../src/world-geojson/build-province-overlay-sources.js';
import { buildVoronoiTopology } from '../src/world-geojson/build-voronoi-topology.js';
import { extractSmoothedRegionGraph } from '../src/world-geojson/extract-smoothed-region-graph.js';
import { getLakeFillOwner } from '../src/world-geojson/lake-fill-owner.js';

/** Exact CPU equivalent of WebGL LINEAR + CLAMP_TO_EDGE sampling on the 260x260 terrain texture. */
function sampleBilinearElev(buf: Float32Array, u: number, v: number): number {
  const dim = TERRAIN_TILE_SIZE;
  const x = Math.max(0, Math.min(dim - 1, u * dim - 0.5));
  const y = Math.max(0, Math.min(dim - 1, v * dim - 0.5));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(dim - 1, x0 + 1);
  const y1 = Math.min(dim - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const h00 = Math.max(0, buf[(y0 * dim + x0) * 4]!);
  const h10 = Math.max(0, buf[(y0 * dim + x1) * 4]!);
  const h01 = Math.max(0, buf[(y1 * dim + x0) * 4]!);
  const h11 = Math.max(0, buf[(y1 * dim + x1) * 4]!);
  return (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
}

/** Exact CPU equivalent of RELIEF_HILLSHADE_FRAG Sobel gradient evaluation at unit-quad UV (qx, qy) in [0, 1]. */
function evalShaderSobel(buf: Float32Array, qx: number, qy: number): [number, number] {
  const dim = TERRAIN_TILE_SIZE;
  const interior = dim - 2 * TERRAIN_TILE_SKIRT;
  const u = (qx * interior + TERRAIN_TILE_SKIRT) / dim;
  const v = (qy * interior + TERRAIN_TILE_SKIRT) / dim;
  const tcPxX = u * dim;
  const tcPxY = v * dim;
  const uL = Math.max(tcPxX - 1.0, 0.5) / dim;
  const uR = Math.min(tcPxX + 1.0, dim - 0.5) / dim;
  const vT = Math.max(tcPxY - 1.0, 0.5) / dim;
  const vB = Math.min(tcPxY + 1.0, dim - 0.5) / dim;
  const spanX = Math.max((uR - uL) * dim, 1e-3);
  const spanY = Math.max((vB - vT) * dim, 1e-3);

  const hTL = sampleBilinearElev(buf, uL, vT);
  const hT = sampleBilinearElev(buf, u, vT);
  const hTR = sampleBilinearElev(buf, uR, vT);
  const hL = sampleBilinearElev(buf, uL, v);
  const hR = sampleBilinearElev(buf, uR, v);
  const hBL = sampleBilinearElev(buf, uL, vB);
  const hB = sampleBilinearElev(buf, u, vB);
  const hBR = sampleBilinearElev(buf, uR, vB);

  const sobelX = ((hTL + 2 * hL + hBL) - (hTR + 2 * hR + hBR)) * (0.125 * interior) * (2 / spanX);
  const sobelY = ((hTL + 2 * hT + hTR) - (hBL + 2 * hB + hBR)) * (0.125 * interior) * (2 / spanY);
  return [sobelX, sobelY];
}

function pointInRing(lon: number, lat: number, ring: ReadonlyArray<ReadonlyArray<number>>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0]!;
    const yi = ring[i]![1]!;
    const xj = ring[j]![0]!;
    const yj = ring[j]![1]!;
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-18) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInPolygonCoords(lon: number, lat: number, rings: ReadonlyArray<ReadonlyArray<ReadonlyArray<number>>>): boolean {
  if (rings.length === 0 || !pointInRing(lon, lat, rings[0]!)) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i]!)) return false;
  }
  return true;
}

interface PolyEntry {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  rings: ReadonlyArray<ReadonlyArray<ReadonlyArray<number>>>;
}

function indexPolygonFeatures(fc: GeoJSON.FeatureCollection): PolyEntry[] {
  const out: PolyEntry[] = [];
  for (const f of fc.features) {
    if (f.geometry.type !== 'Polygon') continue;
    const rings = f.geometry.coordinates;
    const outer = rings[0];
    if (!outer || outer.length < 4) continue;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const pt of outer) {
      const x = pt[0]!;
      const y = pt[1]!;
      if (x < minLon) minLon = x;
      if (x > maxLon) maxLon = x;
      if (y < minLat) minLat = y;
      if (y > maxLat) maxLat = y;
    }
    out.push({ minLon, maxLon, minLat, maxLat, rings });
  }
  return out;
}

function isPointCovered(lon: number, lat: number, entries: readonly PolyEntry[]): boolean {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (lon < e.minLon || lon > e.maxLon || lat < e.minLat || lat > e.maxLat) continue;
    if (pointInPolygonCoords(lon, lat, e.rings)) return true;
  }
  return false;
}

function nearestDryCell(w: WorldState, lon: number, lat: number): number {
  const { mesh, cells } = w;
  let best = -1;
  let bestD2 = Infinity;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
    const d2 = (mesh.cellLon[c]! - lon) ** 2 + (mesh.cellLat[c]! - lat) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = c;
    }
  }
  return best;
}

/**
 * For about 24 segments of every lake ring, the two points 50 m off the segment's middle on either
 * side (inside the map), in that order.
 */
function lakeShoreProbePairs(w: WorldState): Array<Array<[number, number]>> {
  const mPerDegLat = (w.meta.planetRadiusMeters * Math.PI) / 180;
  const { minLon, maxLon, minLat, maxLat } = w.meta.bounds;
  const out: Array<Array<[number, number]>> = [];
  for (const lake of w.waterbodies.filter((wb) => wb.kind !== 'ocean')) {
    for (const ring of lake.polygonRings) {
      if (ring.length < 4) continue;
      const step = Math.max(1, Math.floor(ring.length / 24));
      for (let i = 0; i + 1 < ring.length; i += step) {
        const [p0, p1] = [ring[i]!, ring[i + 1]!];
        const mx = (p0[0] + p1[0]) * 0.5;
        const my = (p0[1] + p1[1]) * 0.5;
        const mPerDegLon = mPerDegLat * Math.max(0.15, Math.cos((my * Math.PI) / 180));
        const dxM = (p1[0] - p0[0]) * mPerDegLon;
        const dyM = (p1[1] - p0[1]) * mPerDegLat;
        const segLen = Math.hypot(dxM, dyM);
        if (segLen < 1e-3) continue;
        const pair = [1, -1].map((sign): [number, number] => [
          mx + (sign * (-dyM / segLen) * 50) / mPerDegLon,
          my + (sign * (dxM / segLen) * 50) / mPerDegLat,
        ]);
        out.push(pair.filter(([px, py]) => px > minLon && px < maxLon && py > minLat && py < maxLat));
      }
    }
  }
  return out;
}

/**
 * Probes just outside every lake on dry land (whichever side of the shore is outside lake fills
 * and inside land fills), and how many of them the biome, country and province fills miss.
 */
function lakeShoreFillCoverage(w: WorldState) {
  // One tile over the whole world: every fill, uncut by tile edges.
  const wholeWorld = { z: 0, x: 0, y: 0 };
  const { polygons } = tileBundle(w, wholeWorld).staticVectors;
  const biomeCovers = polygonCoverage(polygons.biomes, wholeWorld);
  const polityCovers = polygonCoverage(polygons.polities, wholeWorld);
  const landCovers = polygonCoverage(polygons.landmass, wholeWorld);
  const lakeCovers = polygonCoverage(polygons.lakes, wholeWorld);
  const hasLakes = w.waterbodies.some((wb) => wb.kind !== 'ocean');
  const provincePolys = hasLakes ? indexPolygonFeatures(buildProvinceOverlaySources(w).polygons) : [];
  const c = { probes: 0, claimedProbes: 0, missingBiome: 0, missingPolity: 0, missingProvince: 0 };
  for (const pair of lakeShoreProbePairs(w)) {
    const probe = pair.find(([px, py]) => !lakeCovers(px, py) && landCovers(px, py));
    if (!probe) continue;
    const [px, py] = probe;
    c.probes++;
    if (!biomeCovers(px, py)) c.missingBiome++;
    const nearDry = nearestDryCell(w, px, py);
    if (nearDry < 0 || w.cells.polityId[nearDry]! === 0) continue;
    c.claimedProbes++;
    if (!polityCovers(px, py)) c.missingPolity++;
    if (w.cells.provinceId[nearDry]! > 0 && provincePolys.length > 0 && !isPointCovered(px, py, provincePolys)) c.missingProvince++;
  }
  return c;
}

/** Land-border chains of the country graph (lake cells filled by their owner) that are not smoothable. */
function landBordersOverLakeWater(w: WorldState) {
  const topo = buildVoronoiTopology(w);
  const fillOwner = getLakeFillOwner(w);
  const polityGraph = extractSmoothedRegionGraph(
    w,
    topo,
    (c) => {
      const src = fillOwner[c]!;
      return src >= 0 ? w.cells.polityId[src]! : 0;
    },
    12345,
  );
  return polityGraph.chains.filter((ch) => ch.isLandBorder && !ch.isSmoothable);
}

/** A braided river along `lat0` with one braidplain water polygon, a braid thread partly outside it and an anabranch. */
function braidedRiver(lon0: number, lat0: number): River {
  // Unified braidplain waterPolygon covers lat in [lat0 - 0.01, lat0 + 0.01].
  const polyRing = new Float32Array([
    lon0 - 0.04, lat0 + 0.01,
    lon0 + 0.04, lat0 + 0.01,
    lon0 + 0.04, lat0 - 0.01,
    lon0 - 0.04, lat0 - 0.01,
  ]);
  // Deliberately place a Braid thread partially OUTSIDE the polygon (lat0 + 0.025) to verify the guard!
  const braidCoords = new Float32Array([
    lon0 - 0.03, lat0 + 0.025,
    lon0, lat0 + 0.025,
    lon0 + 0.03, lat0 + 0.025,
  ]);
  // Place an anabranch channel outside the polygon to verify non-braid channels still emit normally.
  const anabranchCoords = new Float32Array([
    lon0 - 0.03, lat0 - 0.025,
    lon0, lat0 - 0.025,
    lon0 + 0.03, lat0 - 0.025,
  ]);

  return {
    id: 77,
    name: 'Braided Floodplain River',
    coordinates: new Float32Array([lon0 - 0.035, lat0, lon0, lat0, lon0 + 0.035, lat0]),
    dischargeAtVertex: new Float32Array([120, 130, 140]),
    widthMetersAtVertex: new Float32Array([120, 130, 140]),
    mouthWaterbodyId: 0,
    channels: [
      {
        kind: 'braid',
        coordinates: braidCoords,
        dischargeAtVertex: new Float32Array([25, 25, 25]),
        widthMetersAtVertex: new Float32Array([18, 18, 18]),
        mouthWaterbodyId: -1,
        navigable: false,
      },
      {
        kind: 'anabranch',
        coordinates: anabranchCoords,
        dischargeAtVertex: new Float32Array([40, 40, 40]),
        widthMetersAtVertex: new Float32Array([30, 30, 30]),
        mouthWaterbodyId: -1,
        navigable: true,
      },
    ],
    waterPolygons: [
      {
        outerRing: polyRing,
        outerMouthBlend: new Float32Array([0, 0, 0, 0]),
        mouthTarget: 0,
        islands: [],
        islandKinds: [],
      },
    ],
    pinned: false,
  };
}

describe('Wave 6B systemic invariants: 2-texel Sobel continuity, lake Voronoi fill continuity, and braid line guard', () => {
  const world2026 = generateWorld({
    worldSeed: 2026,
    template: 'continents',
    targetCellCount: 10000,
    polityCount: 5,
    settlementCount: 16,
    transportTech: { rail: false, airship: false, teleportation: false },
  });

  it('produces mathematically identical (< 1e-4) Sobel gradients across adjacent z14 terrain tiles crossing a waterfall', () => {
    const ground = computeGroundField(world2026);
    // Find a steep upland cell so the waterfall gorge has strong curvature right across a z14 tile boundary.
    let bestCell = -1;
    let bestGrad = 0;
    for (let c = 0; c < world2026.mesh.cellCount; c++) {
      if (world2026.cells.elevationMeters[c]! < 300 || world2026.cells.waterbodyId[c] !== -1) continue;
      const g = Math.hypot(ground.gradLon[c]!, ground.gradLat[c]!);
      if (g > bestGrad) {
        bestGrad = g;
        bestCell = c;
      }
    }
    expect(bestCell).toBeGreaterThanOrEqual(0);
    const cellLon = world2026.mesh.cellLon[bestCell]!;
    const cellLat = world2026.mesh.cellLat[bestCell]!;
    const z = 14;
    const scale = 2 ** z;
    const baseCoord = lonLatToTileXY(cellLon, cellLat, z);

    // Place the waterfall crest right at the exact shared corner between (x, y), (x+1, y), and (x, y+1)!
    const seamLon = ((baseCoord.x + 1) / scale) * 360 - 180;
    const seamNy = (baseCoord.y + 1) / scale;
    const seamLat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * seamNy))) * 180) / Math.PI;
    const cosLat = Math.max(0.15, Math.cos((seamLat * Math.PI) / 180));
    const bearingRad = Math.atan2(-ground.gradLat[bestCell]!, -ground.gradLon[bestCell]! / cosLat);

    const wf: Waterfall = {
      id: 950,
      name: 'Seam Gorge Falls',
      riverId: 1,
      vertexIndex: 2,
      lon: seamLon,
      lat: seamLat,
      bearingRad,
      dropMeters: 95,
      discharge: 120,
      widthMeters: 50,
      kind: 'plunge',
      blocksNavigation: true,
    };
    const wfWorld: WorldState = { ...world2026, waterfalls: [wf] };

    const tl = terrainFieldTile(wfWorld, baseCoord);
    const tr = terrainFieldTile(wfWorld, { z, x: baseCoord.x + 1, y: baseCoord.y });
    const bl = terrainFieldTile(wfWorld, { z, x: baseCoord.x, y: baseCoord.y + 1 });

    // Check 64 sample points along the shared vertical seam (tl right edge qx=1 vs tr left edge qx=0)
    // and 64 points along the shared horizontal seam (tl bottom edge qy=1 vs bl top edge qy=0).
    let maxVertDiff = 0;
    let maxHorizDiff = 0;
    let maxSobelMag = 0;
    for (let k = 0; k <= 64; k++) {
      const t = k / 64;
      const [sxL, syL] = evalShaderSobel(tl, 1.0, t);
      const [sxR, syR] = evalShaderSobel(tr, 0.0, t);
      maxVertDiff = Math.max(maxVertDiff, Math.abs(sxL - sxR), Math.abs(syL - syR));
      maxSobelMag = Math.max(maxSobelMag, Math.hypot(sxL, syL));

      const [sxT, syT] = evalShaderSobel(tl, t, 1.0);
      const [sxB, syB] = evalShaderSobel(bl, t, 0.0);
      maxHorizDiff = Math.max(maxHorizDiff, Math.abs(sxT - sxB), Math.abs(syT - syB));
      maxSobelMag = Math.max(maxSobelMag, Math.hypot(sxT, syT));
    }

    // Confirm there really is non-trivial high-curvature relief right on the tile seams!
    expect(maxSobelMag).toBeGreaterThan(50);
    expect(maxVertDiff).toBeLessThan(1e-4);
    expect(maxHorizDiff).toBeLessThan(1e-4);
  });

  it('covers 100% of exterior points 50 m outside every lake ring with biomes & polities fills (zero cream Voronoi wedges) across all 5 templates', () => {
    const templates = ['continents', 'pangea', 'archipelago', 'shattered', 'mediterranean'] as const;
    let totalProbes = 0;
    let totalClaimedProbes = 0;

    for (const template of templates) {
      const w =
        template === 'continents'
          ? world2026
          : generateWorld({
              worldSeed: 77,
              template,
              targetCellCount: 8000,
              polityCount: 5,
              settlementCount: 12,
              transportTech: { rail: false, airship: false, teleportation: false },
            });
      const c = lakeShoreFillCoverage(w);
      totalProbes += c.probes;
      totalClaimedProbes += c.claimedProbes;
      expect(c.missingBiome, `template ${template}: exposed cream wedges missing biome fill`).toBe(0);
      expect(c.missingPolity, `template ${template}: exposed cream wedges missing polity fill`).toBe(0);
      expect(c.missingProvince, `template ${template}: exposed cream wedges missing province fill`).toBe(0);
      // Terrestrial political borders NEVER draw across lake water even with lake fill continuity enabled.
      expect(landBordersOverLakeWater(w), `template ${template}: border drawn over lake water`).toEqual([]);
    }

    expect(totalProbes).toBeGreaterThan(50);
    expect(totalClaimedProbes).toBeGreaterThan(20);
  });

  it('never emits standalone un-backed hairline strokes for Braid channels when a river has waterPolygons', () => {
    const z = 11;
    const lon0 = 5.0;
    const lat0 = 42.0;
    const coord = lonLatToTileXY(lon0, lat0, z);
    const [nx0] = lonLatToMercatorNormalized(lon0, lat0);
    expect(nx0).toBeGreaterThan(0);

    const riverWithPolys = braidedRiver(lon0, lat0);

    const stateWithPolys: WorldState = { ...world2026, rivers: [riverWithPolys] };
    // 1. The drawn river lines skip the braid channel (id = 77*1000 + 1 = 77001) and keep the
    //    main stem (77) and the anabranch (77002).
    const gpuBuf = tileBundle(stateWithPolys, coord).riverLines;
    const gpuIds = new Set<number>();
    for (let i = 6; i < gpuBuf.vertices.length; i += 10) {
      gpuIds.add(gpuBuf.vertices[i]!);
    }
    expect(gpuIds.has(77)).toBe(true);
    expect(gpuIds.has(77001)).toBe(false);
    expect(gpuIds.has(77002)).toBe(true);

    // 2. When a river has NO waterPolygons, braid channels ARE still drawn.
    const riverNoPolys: River = { ...riverWithPolys, waterPolygons: [] };
    const stateNoPolys: WorldState = { ...world2026, rivers: [riverNoPolys] };
    const noPolyGpu = tileBundle(stateNoPolys, coord).riverLines;
    const noPolyGpuIds = new Set<number>();
    for (let i = 6; i < noPolyGpu.vertices.length; i += 10) {
      noPolyGpuIds.add(noPolyGpu.vertices[i]!);
    }
    expect(noPolyGpuIds.has(77001)).toBe(true);
  });
});
