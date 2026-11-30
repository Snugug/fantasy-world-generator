import {
  bisectConvexPoly,
  buildOrganicVoronoiCells,
  clipPolygonHalfPlane,
  insetConvexPoly,
  pointInPoly,
  polygonStats,
  resolveParcelProduce,
  type VoronoiParcelSeed,
} from '../cadastral-fields.js';
import { distPointToSegmentSq, type Pt } from '../geom-helpers.js';
import { onStationFootprint } from '../station-layout.js';
import type { BuildPeriUrbanBeltArgs } from './build-peri-urban-belt-args.js';
import type { PeriUrbanBeltClipVoronoiCell } from './clip-voronoi-cell.js';
import type { PeriUrbanBeltCollectPassingRoutes } from './collect-passing-routes.js';
import type { PeriUrbanBeltPopulateOrchardCanopies } from './populate-orchard-canopies.js';
import type { PeriUrbanBeltPushCanopy } from './push-canopy.js';
import type { PeriUrbanBeltSettlement } from './settlement.js';
import { clearanceBoxesOf, type CorridorSeg, splitPolyAcrossSegments } from './split-poly-across-segments.js';
import { dequantizeCityMeters } from '@fantasy-maps/core';

/**
 * Part of `buildPeriUrbanBelt`: `layOutIntramuralPlots`, `windmillsPlaced`, `maxWindmills`, `draftPaddocksPlaced`, `maxDraftPaddocks`.
 */
export function periUrbanBeltLayOutIntramuralPlots(
  args: BuildPeriUrbanBeltArgs, settlementPart: PeriUrbanBeltSettlement, collectPassingRoutesPart: PeriUrbanBeltCollectPassingRoutes,
  pushCanopyPart: PeriUrbanBeltPushCanopy, populateOrchardCanopiesPart: PeriUrbanBeltPopulateOrchardCanopies,
  clipVoronoiCellPart: PeriUrbanBeltClipVoronoiCell,
) {
  const { buildings, ctx, landmarks, rng, streets, wallsWater } = args;
  const { biome, center, scaleBand, style } = settlementPart;
  const { corridorSegs, meanUrbanR, precip, regime, tempC, wallRAt, wallSegs } = collectPassingRoutesPart;
  const { isAridNoRiver, isPastoralOnly, orchardAxisA, orchardOk, pushEnclosure, pushGround, vineyardAxisRad } = pushCanopyPart;
  const { isPolyStrictlyDry, polyPerimeter, populateOrchardCanopies } = populateOrchardCanopiesPart;
  const { polyCrossesCorridor, trimPolyToDryLand } = clipVoronoiCellPart;
  // 5C. Intramural gardens, orchards & siege-provision fields STRICTLY INSIDE fortified walls where open space exists!
  // Uses exact densified wall geometry & two-sided street/wall splitting so every open walled block is cleanly
  // populated without EVER crossing a wall curtain or touching any urban building or landmark.
  // Kept in its own function so this hot loop is compiled on its own, not together with the whole belt builder.
  const layOutIntramuralPlots = (): void => {
    if (wallsWater.walls.length > 0 && !isPastoralOnly) {
      const bClear: Array<[number, number, number]> = [];
      const pushFootprintClear = (ring: Int16Array): void => {
        if (ring.length < 6) return;
        let sx = 0;
        let sy = 0;
        const nPts = ring.length >>> 1;
        for (let k = 0; k < nPts; k++) {
          sx += dequantizeCityMeters(ring[k * 2]!);
          sy += dequantizeCityMeters(ring[k * 2 + 1]!);
        }
        const cx = sx / nPts;
        const cy = sy / nPts;
        let maxR2 = 0;
        for (let k = 0; k < nPts; k++) {
          const dx = dequantizeCityMeters(ring[k * 2]!) - cx;
          const dy = dequantizeCityMeters(ring[k * 2 + 1]!) - cy;
          const r2 = dx * dx + dy * dy;
          if (r2 > maxR2) maxR2 = r2;
        }
        bClear.push([cx, cy, Math.sqrt(maxR2) + 4.0]);
      };
      for (const b of buildings) pushFootprintClear(b.ring);
      for (const lm of landmarks) {
        for (const p of lm.parts) pushFootprintClear(p.ring);
      }

      const intraSegs: CorridorSeg[] = [...corridorSegs, ...wallSegs];
      for (const st of streets.rawLines) {
        const clear = Math.max(4.5, st.widthM * 0.65 + 2.0);
        for (let i = 0; i < st.pts.length - 1; i++) {
          const a = st.pts[i]!;
          const b = st.pts[i + 1]!;
          intraSegs.push([a[0], a[1], b[0], b[1], clear]);
        }
      }

      const intraSplitBoxes = clearanceBoxesOf(intraSegs);

      const isIntraSeedClear = (x: number, y: number): boolean => {
        if (!ctx.isDry(x, y, 7) || onStationFootprint(ctx.station, x, y, 16)) return false;
        for (let bi = 0; bi < bClear.length; bi++) {
          const bc = bClear[bi]!;
          const dx = x - bc[0];
          const dy = y - bc[1];
          const r = bc[2] + 5;
          if (dx * dx + dy * dy < r * r) return false;
        }
        for (let si = 0; si < intraSegs.length; si++) {
          const seg = intraSegs[si]!;
          const r = seg[4] + 3;
          if (distPointToSegmentSq(x, y, seg[0], seg[1], seg[2], seg[3]) < r * r) return false;
        }
        return true;
      };

      const intraSeeds: VoronoiParcelSeed[] = [];
      const INTRA_SAMPLES = 40;
      const radialBands = [0.56, 0.70, 0.82, 0.92];
      for (let i = 0; i < INTRA_SAMPLES; i++) {
        const baseA = (i / INTRA_SAMPLES) * Math.PI * 2;
        const wR = wallRAt(baseA);
        if (wR < 115) continue;
        let addedHere = false;
        for (let bi = 0; bi < radialBands.length; bi++) {
          const a = baseA + rng.range(-0.03, 0.03) + ((bi % 2) === 1 ? Math.PI / INTRA_SAMPLES : 0);
          const wRa = wallRAt(a);
          if (wRa < 115) continue;
          const r = wRa * radialBands[bi]!;
          const x = center[0] + Math.cos(a) * r;
          const y = center[1] + Math.sin(a) * r;
          if (!isIntraSeedClear(x, y)) continue;
          intraSeeds.push({ x, y, ringFrac: radialBands[bi]!, isGuard: false });
          addedHere = true;
        }
        if (addedHere) {
          intraSeeds.push({
            x: center[0] + Math.cos(baseA) * Math.max(25, wR * 0.42),
            y: center[1] + Math.sin(baseA) * Math.max(25, wR * 0.42),
            ringFrac: -1,
            isGuard: true,
          });
          intraSeeds.push({
            x: center[0] + Math.cos(baseA) * (wR + 30),
            y: center[1] + Math.sin(baseA) * (wR + 30),
            ringFrac: 2,
            isGuard: true,
          });
        }
      }
      if (intraSeeds.length >= 6) {
        const intraExt = meanUrbanR.now + 240;
        const intraCells = buildOrganicVoronoiCells(intraSeeds, [
          center[0] - intraExt,
          center[1] - intraExt,
          center[0] + intraExt,
          center[1] + intraExt,
        ]);
        const placedCenters: Pt[] = [];
        // One parcel per call, so the work is compiled as a small function of its own rather than as a loop inside the whole belt builder.
        const placeIntramuralCell = (ii: number): void => {
          const { seed, poly: raw } = intraCells[ii]!;
          const a = Math.atan2(seed.y - center[1], seed.x - center[0]);
          const wR = wallRAt(a) - 6;
          const coreR = Math.max(45, wR * 0.46);
          if (wR - coreR < 28) return;
          const cosA = Math.cos(a);
          const sinA = Math.sin(a);
          // Clip strictly INSIDE the outer wall and OUTSIDE the dense civic core
          let basePoly = clipPolygonHalfPlane(raw, center[0] + cosA * coreR, center[1] + sinA * coreR, cosA, sinA);
          if (basePoly.length < 3) return;
          basePoly = clipPolygonHalfPlane(basePoly, center[0] + cosA * wR, center[1] + sinA * wR, -cosA, -sinA);
          if (basePoly.length < 3) return;

          // Split cleanly against every street, road, river, and inner/outer wall curtain!
          const subPolys = splitPolyAcrossSegments(basePoly, intraSegs, intraSplitBoxes, 550);

          for (let sp = 0; sp < subPolys.length; sp++) {
            const drySub = trimPolyToDryLand(subPolys[sp]!, 5);
            if (drySub.length < 3) continue;
            const poly = insetConvexPoly(drySub, 1.6);
            if (poly.length < 3) continue;
            const st = polygonStats(poly);
            const intraThickness = st.area / Math.max(1, polyPerimeter(poly));
            if (st.area < 950 || intraThickness < 6.5) continue;
            if (!isPolyStrictlyDry(poly, 5)) continue;
            if (polyCrossesCorridor(poly)) continue;

            // Verify centroid AND every vertex stay strictly INSIDE the outer wall curtain!
            const cAng = Math.atan2(st.cy - center[1], st.cx - center[0]);
            const cRad = Math.hypot(st.cx - center[0], st.cy - center[1]);
            const cWallR = wallRAt(cAng);
            if (cWallR <= 0 || cRad >= cWallR - 5) continue;
            let outsideWall = false;
            for (const v of poly) {
              const va = Math.atan2(v[1] - center[1], v[0] - center[0]);
              const vr = Math.hypot(v[0] - center[0], v[1] - center[1]);
              const vw = wallRAt(va);
              if (vw <= 0 || vr >= vw - 2) {
                outsideWall = true;
                break;
              }
            }
            if (outsideWall) continue;

            // Deduplicate overlapping split pockets from adjacent Voronoi seeds
            let dup = false;
            for (let pc = 0; pc < placedCenters.length; pc++) {
              const prev = placedCenters[pc]!;
              if (Math.hypot(st.cx - prev[0], st.cy - prev[1]) < 14) {
                dup = true;
                break;
              }
            }
            if (dup) continue;

            // Skip if any urban building or landmark sits inside or right next to this intramural pocket
            let hasBuilding = false;
            for (let bi = 0; bi < bClear.length; bi++) {
              const bc = bClear[bi]!;
              if (bc[0] + bc[2] < st.minX || bc[0] - bc[2] > st.maxX || bc[1] + bc[2] < st.minY || bc[1] - bc[2] > st.maxY) {
                continue;
              }
              if (pointInPoly(bc[0], bc[1], poly)) {
                hasBuilding = true;
                break;
              }
              const r2 = bc[2] * bc[2];
              for (let ei = 0; ei < poly.length; ei++) {
                const pa = poly[ei]!;
                const pb = poly[(ei + 1) % poly.length]!;
                if (distPointToSegmentSq(bc[0], bc[1], pa[0], pa[1], pb[0], pb[1]) < r2) {
                  hasBuilding = true;
                  break;
                }
              }
              if (hasBuilding) break;
            }
            if (hasBuilding) continue;

            placedCenters.push([st.cx, st.cy]);
            const rRoll = rng.next();
            // Only genuinely large walled open grounds (>= 3,200 m²) can hold an intramural orchard,
            // vineyard, or siege field; smaller urban pockets become vegetable or herb gardens only!
            const largeEnoughForOrchardOrField = st.area >= 3200 && intraThickness >= 12.5;
            if (orchardOk && largeEnoughForOrchardOrField && rRoll < 0.34) {
              const p = resolveParcelProduce('orchard', regime, style, biome, tempC, precip, rng.next(), { isInner: true });
              pushGround(poly, 'orchard', (ii + sp) % 4, 10, p.label, p.good, 'Intramural orchard');
              pushEnclosure(poly);
              populateOrchardCanopies(poly, p.isTrellis ? vineyardAxisRad : orchardAxisA, Boolean(p.isTrellis));
            } else if (!largeEnoughForOrchardOrField || rRoll < 0.74) {
              const plots = st.area > 5000 ? bisectConvexPoly(poly, 1, 2.0, rng, 1050, 15) : [poly];
              for (let pi = 0; pi < plots.length; pi++) {
                const p = resolveParcelProduce('garden', regime, style, biome, tempC, precip, rng.next(), { isInner: true });
                pushGround(plots[pi]!, 'garden', (ii + sp + pi) % 4, 10, p.label, p.good, 'Intramural garden');
                pushEnclosure(plots[pi]!);
              }
            } else {
              const p = resolveParcelProduce('field', regime, style, biome, tempC, precip, rng.next());
              pushGround(poly, 'field', (ii + sp) % 4, 10, p.label, p.good, 'Intramural field');
              pushEnclosure(poly);
            }
          }
        };
        for (let ii = 0; ii < intraCells.length; ii++) placeIntramuralCell(ii);
      }
    }
  };
  layOutIntramuralPlots();
  const windmillsPlaced = { now: 0 };
  const maxWindmills = ctx.localRiverRuns.length === 0 && !isAridNoRiver ? 2 : 1;
  const draftPaddocksPlaced = { now: 0 };
  const maxDraftPaddocks = scaleBand === 'metropolis' ? 4 : scaleBand === 'city' ? 3 : 2;
  return { draftPaddocksPlaced, maxDraftPaddocks, maxWindmills, windmillsPlaced };
}

export type PeriUrbanBeltLayOutIntramuralPlots = ReturnType<typeof periUrbanBeltLayOutIntramuralPlots>;
