import { type Point2D, sampleCentripetalCatmullRomSpans } from '../spline.js';
import { getSharedVoronoiEdge } from '../voronoi-geom.js';
import type { HydrologyCellRunoff } from './cell-runoff.js';
import { clamp, SYLLABLES_A, SYLLABLES_B } from './fractal-displace-chain.js';
import type { GenerateHydrologyArgs } from './generate-hydrology-args.js';
import type { HydrologyMajorBasins } from './major-basins.js';
import { cleanRiverCellChain, isDryLandAtFloat32, sanitizeRiverPolyline } from './sanitize-river-polyline.js';
import { haversineMeters } from '@fantasy-maps/core';

/** Part of `generateHydrology`: Set-up. */
export function hydrologyStep3(args: GenerateHydrologyArgs, majorBasinsPart: HydrologyMajorBasins, cellRunoffPart: HydrologyCellRunoff) {
  const { state } = args;
  const { cells, mesh, meta, n, rng } = majorBasinsPart;
  const { downhill, inRiverCount, lakeOutletStartPt, nextRiverId, previouslyVisited, rivers, sources, visitedRiverCell } = cellRunoffPart;
  for (const src of sources) {
    if (cells.waterbodyId[src] !== -1 || cells.elevationMeters[src]! < 0) continue;

    previouslyVisited.set(visitedRiverCell);
    const rawChain: number[] = [];
    let cur = src;
    let mouthWid = 0;
    let terminalPt: [number, number] | null = null;
    let terminalFlux = cells.runoffFlux[src]!;
    let guard = 0;

    while (
      cur >= 0 &&
      cells.waterbodyId[cur] === -1 &&
      cells.elevationMeters[cur]! >= 0 &&
      guard++ < n
    ) {
      rawChain.push(cur);
      visitedRiverCell[cur] = 1;

      const nxt = downhill[cur]!;
      if (nxt < 0) break;

      const nxtWid = cells.waterbodyId[nxt]!;
      if (nxtWid >= 1) {
        // Lake termination: stop at the shared Voronoi shoreline midpoint
        mouthWid = nxtWid;
        const edge = getSharedVoronoiEdge(mesh, cur, nxt);
        terminalPt = edge
          ? edge.midpoint
          : [
              (mesh.cellLon[cur]! + mesh.cellLon[nxt]!) * 0.5,
              (mesh.cellLat[cur]! + mesh.cellLat[nxt]!) * 0.5,
            ];
        terminalFlux = cells.runoffFlux[cur]!;
        break;
      }

      if (nxtWid === 0 || cells.elevationMeters[nxt]! < 0) {
        // Ocean termination: stop at the shared Voronoi coastline midpoint
        mouthWid = 0;
        const edge = getSharedVoronoiEdge(mesh, cur, nxt);
        terminalPt = edge
          ? edge.midpoint
          : [
              (mesh.cellLon[cur]! + mesh.cellLon[nxt]!) * 0.5,
              (mesh.cellLat[cur]! + mesh.cellLat[nxt]!) * 0.5,
            ];
        terminalFlux = cells.runoffFlux[cur]!;
        break;
      }

      if (previouslyVisited[nxt] === 1) {
        // Tributary confluence: append `nxt`'s exact dry-land cell center for zero-gap join and stop
        rawChain.push(nxt);
        mouthWid = 0;
        terminalPt = null;
        break;
      }

      cur = nxt;
    }

    const chain = cleanRiverCellChain(
      mesh,
      rawChain,
      inRiverCount,
      previouslyVisited,
      visitedRiverCell,
    );

    if (chain.length < 2 || (chain.length === 2 && terminalPt === null)) continue;

    // Build meandering control points along the cleaned dry-land cell chain with sharp-turn damping
    const controlPts: Array<Point2D> = [];
    const controlHints: number[] = [];
    const controlFlux: number[] = [];
    let runningDischarge = 0;
    const phaseSign = rng.next() < 0.5 ? 1 : -1;

    const sillStart = lakeOutletStartPt.get(chain[0]!);
    if (sillStart) {
      runningDischarge = cells.runoffFlux[chain[0]!]!;
      controlPts.push(sillStart);
      controlHints.push(chain[0]!);
      controlFlux.push(runningDischarge);
    }

    const turnCosAtNode = (idx: number): number => {
      if (idx <= 0) return 1.0;
      const pPrev: Point2D = [mesh.cellLon[chain[idx - 1]!]!, mesh.cellLat[chain[idx - 1]!]!];
      const pCur: Point2D = [mesh.cellLon[chain[idx]!]!, mesh.cellLat[chain[idx]!]!];
      const pNext: Point2D | null =
        idx + 1 < chain.length
          ? [mesh.cellLon[chain[idx + 1]!]!, mesh.cellLat[chain[idx + 1]!]!]
          : terminalPt;
      if (!pNext) return 1.0;
      const ux = pCur[0] - pPrev[0];
      const uy = pCur[1] - pPrev[1];
      const vx = pNext[0] - pCur[0];
      const vy = pNext[1] - pCur[1];
      const lu = Math.hypot(ux, uy);
      const lv = Math.hypot(vx, vy);
      if (lu < 1e-7 || lv < 1e-7) return 1.0;
      return clamp((ux * vx + uy * vy) / (lu * lv), -1, 1);
    };

    for (let i = 0; i < chain.length; i++) {
      const cid = chain[i]!;
      const lon = mesh.cellLon[cid]!;
      const lat = mesh.cellLat[cid]!;
      runningDischarge = Math.max(runningDischarge, cells.runoffFlux[cid]!);
      controlPts.push([lon, lat]);
      controlHints.push(cid);
      controlFlux.push(runningDischarge);

      if (i < chain.length - 1) {
        const nid = chain[i + 1]!;
        const nLon = mesh.cellLon[nid]!;
        const nLat = mesh.cellLat[nid]!;
        const edge = getSharedVoronoiEdge(mesh, cid, nid);
        const elev = cells.elevationMeters[cid]!;
        const baseMeanderAmp = elev < 250 ? 0.28 : elev < 750 ? 0.17 : 0.08;
        const cosTurn = Math.min(turnCosAtNode(i), turnCosAtNode(i + 1));
        const turnDamp = clamp((1 + cosTurn) * 0.5, 0.1, 1.0);
        const meanderAmp = baseMeanderAmp * turnDamp;
        const side = (i % 2 === 0 ? 1 : -1) * phaseSign;

        let midPt: Point2D | null = null;
        if (edge) {
          const t = clamp(0.5 + side * meanderAmp * (0.65 + 0.35 * rng.next()), 0.18, 0.82);
          const ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * t;
          const ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * t;
          const candLon = ex * 0.72 + (lon + nLon) * 0.5 * 0.28;
          const candLat = ey * 0.72 + (lat + nLat) * 0.5 * 0.28;
          const segDx = nLon - lon;
          const segDy = nLat - lat;
          const fwd1 = (candLon - lon) * segDx + (candLat - lat) * segDy;
          const fwd2 = (nLon - candLon) * segDx + (nLat - candLat) * segDy;
          if (fwd1 > 0 && fwd2 > 0 && isDryLandAtFloat32(state, candLon, candLat, cid)) {
            midPt = [candLon, candLat];
          } else {
            const safeLon = edge.midpoint[0] * 0.85 + (lon + nLon) * 0.5 * 0.15;
            const safeLat = edge.midpoint[1] * 0.85 + (lat + nLat) * 0.5 * 0.15;
            if (isDryLandAtFloat32(state, safeLon, safeLat, cid)) {
              midPt = [safeLon, safeLat];
            }
          }
        } else {
          const candLon = (lon + nLon) * 0.5;
          const candLat = (lat + nLat) * 0.5;
          if (isDryLandAtFloat32(state, candLon, candLat, cid)) {
            midPt = [candLon, candLat];
          }
        }

        if (midPt !== null) {
          runningDischarge = Math.max(
            runningDischarge,
            (runningDischarge + cells.runoffFlux[nid]!) * 0.5,
          );
          controlPts.push(midPt);
          controlHints.push(cid);
          controlFlux.push(runningDischarge);
        }
      }
    }

    if (terminalPt !== null) {
      // Prevent backward hook at shoreline if terminalPt is behind the last cell center
      if (controlPts.length >= 2) {
        const pPrev = controlPts[controlPts.length - 2]!;
        const pLast = controlPts[controlPts.length - 1]!;
        const ux = pLast[0] - pPrev[0];
        const uy = pLast[1] - pPrev[1];
        const vx = terminalPt[0] - pLast[0];
        const vy = terminalPt[1] - pLast[1];
        const lu = Math.hypot(ux, uy);
        const lv = Math.hypot(vx, vy);
        if (lu > 1e-7 && lv > 1e-7 && (ux * vx + uy * vy) / (lu * lv) < -0.35) {
          controlPts.pop();
          controlHints.pop();
          controlFlux.pop();
        }
      }
      runningDischarge = Math.max(runningDischarge, terminalFlux);
      controlPts.push([terminalPt[0], terminalPt[1]]);
      controlHints.push(chain[chain.length - 1]!);
      controlFlux.push(runningDischarge);
    }

    if (controlPts.length < 2) continue;

    // Sample centripetal Catmull-Rom (4 subdivisions per control span) with strict per-span dry-land guard
    const spans = sampleCentripetalCatmullRomSpans(controlPts, 4);
    const rawCoords: number[] = [Math.fround(controlPts[0]![0]), Math.fround(controlPts[0]![1])];
    const rawDischarges: number[] = [controlFlux[0]!];
    let curMaxDis = controlFlux[0]!;

    for (let k = 0; k < spans.length; k++) {
      const span = spans[k]!;
      const hint = controlHints[k]!;
      const f0 = controlFlux[k]!;
      const f1 = Math.max(f0, controlFlux[k + 1]!);
      const isMouthSpan = terminalPt !== null && k === spans.length - 1;

      let spanDry = true;
      const checkEnd = isMouthSpan ? span.length - 2 : span.length - 1;
      for (let s = 1; s <= checkEnd; s++) {
        if (!isDryLandAtFloat32(state, span[s]![0], span[s]![1], hint)) {
          spanDry = false;
          break;
        }
      }

      if (spanDry) {
        for (let s = 1; s < span.length; s++) {
          const u = s / (span.length - 1);
          curMaxDis = Math.max(curMaxDis, f0 + (f1 - f0) * u);
          rawCoords.push(Math.fround(span[s]![0]), Math.fround(span[s]![1]));
          rawDischarges.push(curMaxDis);
        }
      } else if (!isMouthSpan) {
        // Fallback to verified dry-land control knot
        curMaxDis = Math.max(curMaxDis, f1);
        rawCoords.push(Math.fround(controlPts[k + 1]![0]), Math.fround(controlPts[k + 1]![1]));
        rawDischarges.push(curMaxDis);
      } else {
        // Safe linear subdivision inside last dry-land Voronoi cell up to shoreline `terminalPt`
        const pA = controlPts[k]!;
        const pB = controlPts[k + 1]!;
        for (let s = 1; s <= 3; s++) {
          const u = (s / 4) * 0.9; // strictly inside dry-land Voronoi cell `hint`
          const lx = pA[0] + (pB[0] - pA[0]) * u;
          const ly = pA[1] + (pB[1] - pA[1]) * u;
          if (isDryLandAtFloat32(state, lx, ly, hint)) {
            curMaxDis = Math.max(curMaxDis, f0 + (f1 - f0) * u);
            rawCoords.push(Math.fround(lx), Math.fround(ly));
            rawDischarges.push(curMaxDis);
          }
        }
        curMaxDis = Math.max(curMaxDis, f1);
        rawCoords.push(Math.fround(pB[0]), Math.fround(pB[1]));
        rawDischarges.push(curMaxDis);
      }
    }

    const sanitized = sanitizeRiverPolyline(state, rawCoords, rawDischarges, chain[0]!);
    const coords = sanitized.coords;
    const discharges = sanitized.discharges;

    if (discharges.length < 5) continue;

    let pathLenMeters = 0;
    for (let i = 0; i < coords.length - 2; i += 2) {
      pathLenMeters += haversineMeters(
        coords[i]!,
        coords[i + 1]!,
        coords[i + 2]!,
        coords[i + 3]!,
        meta.planetRadiusMeters,
      );
    }
    if (pathLenMeters < 5000) continue;

    rivers.push({
      id: nextRiverId.now++,
      name: `${rng.pick(SYLLABLES_A)}${rng.pick(SYLLABLES_B)} River`,
      coordinates: Float32Array.from(coords),
      dischargeAtVertex: Float32Array.from(discharges),
      mouthWaterbodyId: mouthWid,
      pinned: false,
    });
  }
}

export type HydrologyStep3 = ReturnType<typeof hydrologyStep3>;
