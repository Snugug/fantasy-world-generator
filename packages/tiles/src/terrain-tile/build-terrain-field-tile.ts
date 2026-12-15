// `buildTerrainFieldTile`.
import type { BuildTerrainFieldTileArgs } from './build-terrain-field-tile-args.js';
import { TERRAIN_TILE_SIZE } from './get-cached-delaunay-terrain.js';
import { terrainFieldTileLoadTri } from './load-tri.js';
import { terrainFieldTileLonOfCol } from './lon-of-col.js';
import { terrainFieldTileStep4 } from './step4.js';
import { terrainFieldTileTryWalkTri } from './try-walk-tri.js';
import {
  applyCoastalShelfElevation,
  applyWaterfallEscarpmentElevation,
  collectTileWaterfallEscarpments,
  evaluateVolcanicReliefSpecsAtLonLat,
  filterGroundCandidatesForBox,
  findSurfaceTriangle,
  groundCandidatesOf,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';

export type TerrainFieldTileAccelerator = (state: WorldState, coord: TileCoord) => Float32Array | null;

let terrainTileAccelerator: TerrainFieldTileAccelerator | null = null;

/** Registers an optional WASM accelerator for `buildTerrainFieldTile`. */
export function setTerrainTileAccelerator(fn: TerrainFieldTileAccelerator | null): void {
  terrainTileAccelerator = fn;
}

export function buildTerrainFieldTile(state: WorldState, coord: TileCoord): Float32Array {
  if (terrainTileAccelerator) {
    const accelerated = terrainTileAccelerator(state, coord);
    if (accelerated) return accelerated;
  }
  const args: BuildTerrainFieldTileArgs = { state, coord };
  const lonOfColPart = terrainFieldTileLonOfCol(args);
  const { decayCutoff, out, tileDxOut, tileDyOut } = lonOfColPart;
  if (Math.hypot(tileDxOut, tileDyOut) >= decayCutoff) {
    for (let i = 0; i < out.length; i += 4) {
      out[i] = -2400;
      out[i + 1] = 400;
      out[i + 2] = 12;
      out[i + 3] = 0;
    }
    return out;
  }
  const loadTriPart = terrainFieldTileLoadTri(args, lonOfColPart);
  const {
    baseElev, candTable, cellElev, cellLat, cellLon, delaunay, fullyInside, ground, lastCell, loadTri, pts, realCellCount, siteStartTri, tValid,
    ta, tax, tay, tb, tc, tileVolcanoSpecs, tinvDen, tpa, tpb, tpc, triCount, tta, ttb, ttc, tv0x, tv0y, tv1x, tv1y, volcanoRelief,
  } = loadTriPart;
  const { latOfRow, lonOfCol, terrain, tileMaxLat, tileMaxLon, tileMinLat, tileMinLon } = lonOfColPart;
  const tileEscarpments =
    coord.z >= 7
      ? collectTileWaterfallEscarpments(state, tileMinLon, tileMaxLon, tileMinLat, tileMaxLat, ground)
      : [];
  const hasEscarpments = tileEscarpments.length > 0;
  // Convexity fast path for interior high-zoom tiles (z >= 8):
  // Both Voronoi cells and Delaunay triangles are convex, so if all 4 tile corners share the
  // exact same enclosing triangle and nearest real cell (and none of the triangle's 3 vertices
  // falls inside the tile), every single pixel in the 260x260 tile has the same triangle & cell!
  if (fullyInside && coord.z >= 8 && triCount > 0) {
    const c00 = delaunay.find(tileMinLon, tileMinLat, lastCell.now);
    if (c00 < realCellCount) {
      const c10 = delaunay.find(tileMaxLon, tileMinLat, c00);
      const c01 = delaunay.find(tileMinLon, tileMaxLat, c00);
      const c11 = delaunay.find(tileMaxLon, tileMaxLat, c00);
      if (c10 === c00 && c01 === c00 && c11 === c00) {
        // Check if all 4 corners lie strictly inside the same Delaunay triangle
        const seedTri = siteStartTri[c00]!;
        let sameTri = -1;
        if (seedTri >= 0) {
          const corners: ReadonlyArray<[number, number]> = [
            [tileMinLon, tileMinLat],
            [tileMaxLon, tileMinLat],
            [tileMinLon, tileMaxLat],
            [tileMaxLon, tileMaxLat],
          ];
          const firstHit = findSurfaceTriangle(terrain, corners[0]![0], corners[0]![1]);
          if (firstHit) {
            const triIdx = terrain.lastTri;
            loadTri(triIdx);
            if (tValid.now) {
              let allIn = true;
              for (let ci = 0; ci < 4; ci++) {
                const [clon, clat] = corners[ci]!;
                const v2x = clon - tax.now;
                const v2y = clat - tay.now;
                const wb = (v2x * tv1y.now - tv1x.now * v2y) * tinvDen.now;
                const wc = (tv0x.now * v2y - v2x * tv0y.now) * tinvDen.now;
                const wa = 1 - wb - wc;
                if (wa < 1e-5 || wb < 1e-5 || wc < 1e-5) {
                  allIn = false;
                  break;
                }
              }
              if (allIn) sameTri = triIdx;
            }
          }
        }

        if (sameTri >= 0) {
          // Ensure none of the 3 vertices is within exact-center tolerance of the tile
          const eps = 4e-6;
          const vNearTile = (vi: number): boolean => {
            if (vi >= realCellCount) return false;
            const vx = pts[vi * 2]!;
            const vy = pts[vi * 2 + 1]!;
            return (
              vx >= tileMinLon - eps &&
              vx <= tileMaxLon + eps &&
              vy >= tileMinLat - eps &&
              vy <= tileMaxLat + eps
            );
          };
          if (!vNearTile(ta.now) && !vNearTile(tb.now) && !vNearTile(tc.now)) {
            const fullCands = groundCandidatesOf(state, ground, c00, candTable, baseElev);
            const filtered = filterGroundCandidatesForBox(
              fullCands,
              tileMinLon,
              tileMaxLon,
              tileMinLat,
              tileMaxLat,
            );
            const nearLon = cellLon[c00]!;
            const nearLat = cellLat[c00]!;
            const nearElev = cellElev[c00]!;
            const data = filtered.data;
            const end = filtered.count * 7;

            for (let row = 0; row < TERRAIN_TILE_SIZE; row++) {
              const lat = latOfRow[row]!;
              const v2y = lat - tay.now;
              const nearDy = lat - nearLat;
              const nearDySq = nearDy * nearDy;
              const rowBase = row * TERRAIN_TILE_SIZE;
              for (let col = 0; col < TERRAIN_TILE_SIZE; col++) {
                const lon = lonOfCol[col]!;
                const base = (rowBase + col) * 4;
                const v2x = lon - tax.now;
                const wb = (v2x * tv1y.now - tv1x.now * v2y) * tinvDen.now;
                const wc = (tv0x.now * v2y - v2x * tv0y.now) * tinvDen.now;
                const wa = 1 - wb - wc;

                // Inline Renka-Shepard smooth ground evaluation
                const nearDx = lon - nearLon;
                const nearD = Math.sqrt(nearDx * nearDx + nearDySq) * 1.000001 + 1e-9;
                let wSum = 0;
                let hSum = 0;
                let landW = 0;
                let landH = 0;
                let exactHit = false;
                let finalElev = nearElev;
                for (let off = 0; off < end; off += 7) {
                  if (data[off]! > nearD) continue;
                  const dx = lon - data[off + 1]!;
                  const dy = lat - data[off + 2]!;
                  const R = data[off + 3]!;
                  const d2 = dx * dx + dy * dy;
                  if (d2 > R * R * 1.000001) continue;
                  const d = Math.sqrt(d2);
                  const h0 = data[off + 4]!;
                  if (d < 1e-9) {
                    finalElev = h0;
                    exactHit = true;
                    break;
                  }
                  if (d >= R) continue;
                  const t = (R - d) / (R * d);
                  const w = t * t;
                  const plane = h0 + data[off + 5]! * dx + data[off + 6]! * dy;
                  wSum += w;
                  hSum += w * plane;
                  if (h0 >= 0) {
                    landW += w;
                    landH += w * (plane > 0 ? plane : 0);
                  }
                }
                if (!exactHit && wSum > 0) {
                  finalElev = applyCoastalShelfElevation(hSum / wSum, landW, landH, wSum);
                }
                if (hasEscarpments) {
                  finalElev = applyWaterfallEscarpmentElevation(finalElev, tileEscarpments, lon, lat);
                }

                if (tileVolcanoSpecs.length > 0) {
                  finalElev += evaluateVolcanicReliefSpecsAtLonLat(volcanoRelief, tileVolcanoSpecs, lon, lat);
                }

                out[base] = finalElev;
                out[base + 1] = wa * tpa.now + wb * tpb.now + wc * tpc.now;
                out[base + 2] = wa * tta.now + wb * ttb.now + wc * ttc.now;
                out[base + 3] = finalElev >= 0 ? 1 : 0;
              }
            }

            terrain.lastTri = sameTri;
            terrain.lastCell = c00;
            return out;
          }
        }
      }
    }
  }
  const tryWalkTriPart = terrainFieldTileTryWalkTri(loadTriPart);
  const step4Part = terrainFieldTileStep4(args, lonOfColPart, loadTriPart, tryWalkTriPart);
  return out;
}
