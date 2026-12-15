import type { BuildTerrainFieldTileArgs } from './build-terrain-field-tile-args.js';
import { TERRAIN_TILE_SIZE } from './get-cached-delaunay-terrain.js';
import type { TerrainFieldTileLoadTri } from './load-tri.js';
import type { TerrainFieldTileLonOfCol } from './lon-of-col.js';
import type { TerrainFieldTileTryWalkTri } from './try-walk-tri.js';
import {
  applyWaterfallEscarpmentElevation,
  collectTileWaterfallEscarpments,
  evaluateVolcanicReliefSpecsAtLonLat,
  filterGroundCandidatesForBox,
  groundCandidatesOf,
  smoothGroundElevationWithCandidates,
  surfaceElevationInTriangle,
} from '@fantasy-maps/core';

/** Part of `buildTerrainFieldTile`: Set-up. */
export function terrainFieldTileStep4(
  args: BuildTerrainFieldTileArgs, lonOfColPart: TerrainFieldTileLonOfCol, loadTriPart: TerrainFieldTileLoadTri,
  tryWalkTriPart: TerrainFieldTileTryWalkTri,
) {
  const { coord, state } = args;
  const { decayCutoff, kd, latOfRow, lonOfCol, maxLat, maxLon, minLat, minLon, out, terrain, tileMaxLat, tileMaxLon, tileMinLat, tileMinLon } = lonOfColPart;
  const {
    avgSpacing, baseElev, candTable, cellElev, cellLat, cellLon, curTri, delaunay, elev, fullyInside, gradLat, gradLon, ground, hitWa, hitWb,
    hitWc, invDecayScale, landEdgeMaxDist, lastCell, loadTri, minHalfDistSq, precip, pts, qBoxMaxLat, qBoxMaxLon, qBoxMinLat, qBoxMinLon,
    realCellCount, siteStartTri, tValid, ta, tax, tay, tb, tc, temp, tileCandMap, tileVolcanoSpecs, tinvDen, tpa, tpb, tpc, triCount, tta, ttb, ttc, tv0x,
    tv0y, tv1x, tv1y, volcanoRelief,
  } = loadTriPart;
  const tileEscarpments =
    coord.z >= 7
      ? collectTileWaterfallEscarpments(state, tileMinLon, tileMaxLon, tileMinLat, tileMaxLat, ground)
      : [];
  const hasEscarpments = tileEscarpments.length > 0;
  const { lastCandCell, lastCandElev, lastCandLat, lastCandLon, lastCandObj, rowStartCell, rowStartTri, tryWalkTri } = tryWalkTriPart;
  // Row/col 2..257 cover [0..1] inside tile at texel centers ((i - 1.5) / 256).
  // Row/col 0..1 sample (-1.5..-0.5 / 256) == neighbor tile's col 256..257, giving a full 2-texel Sobel skirt!
  for (let row = 0; row < TERRAIN_TILE_SIZE; row++) {
    const lat = latOfRow[row]!;
    const dyOut = fullyInside ? 0 : Math.max(0, minLat - lat, lat - maxLat);
    const qLat = fullyInside ? lat : Math.min(maxLat, Math.max(minLat, lat));

    // Seed each row from col=0 of the previous row (1 texel away instead of 257!)
    if (row > 0 && rowStartTri.now >= 0 && rowStartTri.now !== curTri.now) {
      loadTri(rowStartTri.now);
    }
    if (row > 0) {
      lastCell.now = rowStartCell.now;
    }

    const rowBase = row * TERRAIN_TILE_SIZE;

    for (let col = 0; col < TERRAIN_TILE_SIZE; col++) {
      const lon = lonOfCol[col]!;
      const base = (rowBase + col) * 4;

      let distOut = 0;
      if (!fullyInside) {
        const dxOut = Math.max(0, minLon - lon, lon - maxLon);
        if (dxOut > 0 || dyOut > 0) {
          distOut = Math.sqrt(dxOut * dxOut + dyOut * dyOut);
          if (distOut >= decayCutoff) {
            out[base] = -2400;
            out[base + 1] = 400;
            out[base + 2] = 12;
            out[base + 3] = 0;
            continue;
          }
        }
      }

      // 1. Locate enclosing Delaunay triangle (fast path checks current cached triangle first)
      let foundHit = false;
      if (tValid.now) {
        const v2x = lon - tax.now;
        const v2y = lat - tay.now;
        const wb = (v2x * tv1y.now - tv1x.now * v2y) * tinvDen.now;
        const wc = (tv0x.now * v2y - v2x * tv0y.now) * tinvDen.now;
        const wa = 1 - wb - wc;
        if (wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6) {
          hitWa.now = wa;
          hitWb.now = wb;
          hitWc.now = wc;
          foundHit = true;
        }
      }
      if (!foundHit && triCount > 0) {
        if (curTri.now >= 0) {
          foundHit = tryWalkTri(curTri.now, 6, lon, lat);
        }
        if (!foundHit) {
          const c0 = delaunay.find(lon, lat, lastCell.now);
          lastCell.now = c0;
          const seedTri = siteStartTri[c0]!;
          if (seedTri >= 0) {
            foundHit = tryWalkTri(seedTri, 32, lon, lat);
          }
        }
      }

      let finalElev = -2200;
      let finalPrecip = 400;
      let finalTemp = 12;
      let nearestRealIsLand = 0;

      if (foundHit) {
        // Exact Voronoi cell-center fast path
        if (distOut === 0) {
          let exactCell = -1;
          if (ta.now < realCellCount) {
            const dx = tax.now - lon;
            const dy = tay.now - lat;
            if (dx * dx + dy * dy < 1e-11) exactCell = ta.now;
          }
          if (exactCell < 0 && tb.now < realCellCount) {
            const dx = pts[tb.now * 2]! - lon;
            const dy = pts[tb.now * 2 + 1]! - lat;
            if (dx * dx + dy * dy < 1e-11) exactCell = tb.now;
          }
          if (exactCell < 0 && tc.now < realCellCount) {
            const dx = pts[tc.now * 2]! - lon;
            const dy = pts[tc.now * 2 + 1]! - lat;
            if (dx * dx + dy * dy < 1e-11) exactCell = tc.now;
          }
          if (exactCell >= 0) {
            let h = elev[exactCell]!;
            if (hasEscarpments) {
              h = applyWaterfallEscarpmentElevation(h, tileEscarpments, lon, lat);
            }
            out[base] = h;
            out[base + 1] = precip[exactCell]!;
            out[base + 2] = temp[exactCell]!;
            out[base + 3] = h >= 0 ? 1 : 0;
            if (col === 0) {
              rowStartTri.now = curTri.now;
              rowStartCell.now = lastCell.now;
            }
            continue;
          }
        }

        const qLon = fullyInside ? lon : Math.min(maxLon, Math.max(minLon, lon));

        // Fast exact inscribed-circle Voronoi test avoids halfedge traversal for ~65-95% of pixels
        let near = lastCell.now;
        let knownNearest = false;
        if (near >= 0 && near < realCellCount) {
          const ndx = qLon - cellLon[near]!;
          const ndy = qLat - cellLat[near]!;
          if (ndx * ndx + ndy * ndy < minHalfDistSq[near]!) {
            knownNearest = true;
          }
        }
        if (!knownNearest) {
          near = delaunay.find(qLon, qLat, lastCell.now);
          if (near >= realCellCount) {
            const ids = kd.within(qLon, qLat, avgSpacing * 3);
            let best = Infinity;
            for (let i = 0; i < ids.length; i++) {
              const id = ids[i]!;
              const d = (pts[id * 2]! - qLon) ** 2 + (pts[id * 2 + 1]! - qLat) ** 2;
              if (d < best) {
                best = d;
                near = id;
              }
            }
          } else {
            lastCell.now = near;
          }
        }

        if (near < realCellCount) {
          if (near !== lastCandCell.now) {
            lastCandCell.now = near;
            lastCandLon.now = cellLon[near]!;
            lastCandLat.now = cellLat[near]!;
            lastCandElev.now = cellElev[near]!;
            if (tileCandMap) {
              let filtered = tileCandMap.get(near);
              if (!filtered) {
                const full = groundCandidatesOf(state, ground, near, candTable, baseElev);
                filtered = filterGroundCandidatesForBox(full, qBoxMinLon, qBoxMaxLon, qBoxMinLat, qBoxMaxLat);
                tileCandMap.set(near, filtered);
              }
              lastCandObj.now = filtered;
            } else {
              lastCandObj.now = groundCandidatesOf(state, ground, near, candTable, baseElev);
            }
          }
          finalElev = smoothGroundElevationWithCandidates(
            lastCandObj.now!,
            lastCandLon.now,
            lastCandLat.now,
            lastCandElev.now,
            qLon,
            qLat,
          );
          if (tileVolcanoSpecs.length > 0) {
            finalElev += evaluateVolcanicReliefSpecsAtLonLat(volcanoRelief, tileVolcanoSpecs, qLon, qLat);
          }
        } else {
          finalElev = surfaceElevationInTriangle(
            pts,
            elev,
            gradLon,
            gradLat,
            ta.now,
            tb.now,
            tc.now,
            hitWa.now,
            hitWb.now,
            hitWc.now,
            lon,
            lat,
          );
        }

        const cwa = hitWa.now > 0 ? hitWa.now : 0;
        const cwb = hitWb.now > 0 ? hitWb.now : 0;
        const cwc = hitWc.now > 0 ? hitWc.now : 0;
        const wSumRaw = cwa + cwb + cwc;
        const invWSum = 1 / (wSumRaw > 1e-12 ? wSumRaw : 1e-12);
        const wa = cwa * invWSum;
        const wb = cwb * invWSum;
        const wc = cwc * invWSum;
        finalPrecip = wa * tpa.now + wb * tpb.now + wc * tpc.now;
        finalTemp = wa * tta.now + wb * ttb.now + wc * ttc.now;

        if (distOut <= landEdgeMaxDist && finalElev >= 0) {
          nearestRealIsLand = 1;
        }
      } else {
        const c0 = delaunay.find(lon, lat, lastCell.now);
        lastCell.now = c0;
        finalElev = elev[c0]!;
        finalPrecip = precip[c0]!;
        finalTemp = temp[c0]!;
        nearestRealIsLand = distOut <= landEdgeMaxDist && finalElev >= 0 ? 1 : 0;
      }

      if (distOut > 0) {
        const ratio = distOut * invDecayScale;
        const abyssMix = 1 - Math.exp(-ratio * ratio);
        finalElev = finalElev + (-2400 - finalElev) * abyssMix;
        finalPrecip = finalPrecip + (400 - finalPrecip) * abyssMix;
        finalTemp = finalTemp + (12 - finalTemp) * abyssMix;
      } else if (hasEscarpments) {
        finalElev = applyWaterfallEscarpmentElevation(finalElev, tileEscarpments, lon, lat);
      }

      out[base] = finalElev;
      out[base + 1] = finalPrecip;
      out[base + 2] = finalTemp;
      out[base + 3] = nearestRealIsLand;

      if (col === 0) {
        rowStartTri.now = curTri.now;
        rowStartCell.now = lastCell.now;
      }
    }
  }
  terrain.lastTri = curTri.now >= 0 ? curTri.now : 0;
  terrain.lastCell = lastCell.now;
}

export type TerrainFieldTileStep4 = ReturnType<typeof terrainFieldTileStep4>;
