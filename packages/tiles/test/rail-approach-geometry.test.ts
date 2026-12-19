import {
  lonLatToTileLocal,
  lonLatToTileXY,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import { RAIL_WORLDS, railWorld } from '../../worldgen/test/helpers/rail-worlds.js';
import {
  classifyPointInOceanOrLake,
  classifyPointInPoly,
  classifyPointInPolyList,
} from '../src/city-tile/city-local-water-index.js';
import {
  classifyPointInRiver,
  getCityLocalRiverGuard,
} from '../src/city-tile/rail-river-guard.js';
import { STATION_THROUGH_SCALAR_B } from '../src/index.js';
import {
  geometryResolver,
  macroLineCompiler,
  railStations,
  stationInTile,
  type TilePt,
} from './helpers/rail-tiles.js';

function resampleMeters(pts: ReadonlyArray<[number, number]>, stepM: number): Array<[number, number]> {
  if (pts.length < 2) return pts.slice();
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    cum.push(cum[i - 1]! + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = cum[cum.length - 1]!;
  if (total < stepM) return [pts[0]!, pts[pts.length - 1]!];
  const n = Math.max(2, Math.round(total / stepM));
  const out: Array<[number, number]> = [];
  let seg = 0;
  for (let i = 0; i <= n; i++) {
    const target = (total * i) / n;
    while (seg + 1 < cum.length - 1 && cum[seg + 1]! < target) seg++;
    const s0 = cum[seg]!;
    const s1 = cum[seg + 1]!;
    const t = s1 > s0 + 1e-9 ? Math.max(0, Math.min(1, (target - s0) / (s1 - s0))) : 0;
    const a = pts[seg]!;
    const b = pts[seg + 1]!;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

function signedTurnRad(a: [number, number], b: [number, number], c: [number, number]): number {
  const v1x = b[0] - a[0];
  const v1y = b[1] - a[1];
  const v2x = c[0] - b[0];
  const v2y = c[1] - b[1];
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 < 1e-6 || l2 < 1e-6) return 0;
  const cross = (v1x * v2y - v1y * v2x) / (l1 * l2);
  const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  return Math.atan2(cross, dot);
}

interface CurvatureMetrics {
  maxVertexTurnDeg: number;
  max30mTurnDeg: number;
  minRadiusM: number;
  maxWindowCumTurnDeg: number;
  zigzagCount: number;
}

function measureCurvature(pts: ReadonlyArray<[number, number]>): CurvatureMetrics {
  let maxVertexTurnDeg = 0;
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const c = pts[i + 1]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= 4 && Math.hypot(c[0] - b[0], c[1] - b[1]) >= 4) {
      maxVertexTurnDeg = Math.max(maxVertexTurnDeg, (Math.abs(signedTurnRad(a, b, c)) * 180) / Math.PI);
    }
  }
  const resampled = resampleMeters(pts, 30);
  const turnsDeg: number[] = [];
  let max30mTurnDeg = 0;
  let minRadiusM = Infinity;
  for (let i = 1; i + 1 < resampled.length; i++) {
    const a = resampled[i - 1]!;
    const b = resampled[i]!;
    const c = resampled[i + 1]!;
    const tRad = signedTurnRad(a, b, c);
    const absRad = Math.abs(tRad);
    const deg = (tRad * 180) / Math.PI;
    turnsDeg.push(deg);
    max30mTurnDeg = Math.max(max30mTurnDeg, Math.abs(deg));
    if (absRad > 1e-4) {
      const chord = 0.5 * (Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - b[0], c[1] - b[1]));
      const r = chord / (2 * Math.max(1e-6, Math.sin(absRad * 0.5)));
      if (r < minRadiusM) minRadiusM = r;
    }
  }
  let maxWindowCumTurnDeg = 0;
  for (let i = 0; i < turnsDeg.length; i++) {
    let sum = 0;
    for (let j = i; j < Math.min(turnsDeg.length, i + 10); j++) sum += Math.abs(turnsDeg[j]!);
    if (sum > maxWindowCumTurnDeg) maxWindowCumTurnDeg = sum;
  }
  let zigzagCount = 0;
  for (let i = 0; i < turnsDeg.length; i++) {
    const ti = turnsDeg[i]!;
    if (Math.abs(ti) < 20) continue;
    for (let j = i + 1; j < Math.min(turnsDeg.length, i + 4); j++) {
      const tj = turnsDeg[j]!;
      if (Math.abs(tj) >= 20 && ti * tj < 0) {
        zigzagCount++;
        break;
      }
    }
  }
  return { maxVertexTurnDeg, max30mTurnDeg, minRadiusM, maxWindowCumTurnDeg, zigzagCount };
}

function collectCityRailRunsMeters(
  w: WorldState,
  town: Settlement,
  z: number,
  resolve: ReturnType<typeof geometryResolver>,
  compiler: ReturnType<typeof macroLineCompiler>,
): Array<{ routeId: number; pts: Array<[number, number]> }> {
  const centre = lonLatToTileXY(town.lon, town.lat, z);
  const st0 = stationInTile(w, town, centre, resolve);
  const baseX = centre.x;
  const baseY = centre.y;
  const [originX, originY] = lonLatToTileLocal(town.lon, town.lat, centre, 4096);
  const perMetre = st0.perMetre;
  const out: Array<{ routeId: number; pts: Array<[number, number]> }> = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const coord = { z, x: baseX + dx, y: baseY + dy };
      const feats = compiler.compile('rails', coord);
      for (const f of feats) {
        if (Number(f.tags?.scalarB ?? 0) === STATION_THROUGH_SCALAR_B) continue;
        for (const run of f.geometry as TilePt[][]) {
          if (run.length < 3) continue;
          const pts: Array<[number, number]> = run.map(([tx, ty]) => {
            const wx = tx + dx * 4096;
            const wy = ty + dy * 4096;
            return [(wx - originX) / perMetre, (originY - wy) / perMetre];
          });
          out.push({ routeId: Number(f.id ?? 0), pts });
        }
      }
    }
  }
  return out;
}

function pointToPolylineDist(p: [number, number], poly: ReadonlyArray<readonly [number, number]>): number {
  let best = Infinity;
  for (let i = 0; i + 1 < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
    const d = Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
    if (d < best) best = d;
  }
  return best;
}

function auditRustApproachAlignment(
  townName: string,
  routeId: number,
  local: ReadonlyArray<[number, number]>,
  hx: number,
  hy: number,
  thDist: number,
  rustApp: { spliceMeters: readonly [number, number]; pts: ReadonlyArray<readonly [number, number]> } | undefined,
  problems: string[],
): void {
  if (!rustApp || rustApp.pts.length < 2) return;
  const spDist = Math.hypot(rustApp.spliceMeters[0] - hx, rustApp.spliceMeters[1] - hy);
  const endPt = rustApp.pts[rustApp.pts.length - 1]!;
  const touchesThroat = local.some(([x, y]) => Math.hypot(x - endPt[0], y - endPt[1]) < 35);
  if (!touchesThroat) return;
  for (const pt of local) {
    const dh = Math.hypot(pt[0] - hx, pt[1] - hy);
    if (dh > thDist + 10 && dh < spDist - 40) {
      const err = pointToPolylineDist(pt, rustApp.pts);
      if (err > 3.0) {
        problems.push(
          `${townName} r#${routeId}: TS rail diverges ${err.toFixed(1)}m from Rust railApproaches at (${pt[0].toFixed(0)},${pt[1].toFixed(0)})`,
        );
        return;
      }
    }
  }
}

function auditRunCurvatureAndSiting(
  townName: string,
  routeId: number,
  local: ReadonlyArray<[number, number]>,
  hx: number,
  hy: number,
  thDist: number,
  guard: ReturnType<typeof getCityLocalRiverGuard>,
  problems: string[],
): boolean {
  let tightUnder110m = false;
  const m = measureCurvature(local);
  if (m.maxVertexTurnDeg > 42) {
    problems.push(`${townName} r#${routeId}: vertex kink ${m.maxVertexTurnDeg.toFixed(1)}° (> 42°)`);
  }
  if (m.max30mTurnDeg > 28) {
    problems.push(`${townName} r#${routeId}: tight 30m turn ${m.max30mTurnDeg.toFixed(1)}° (minR=${m.minRadiusM.toFixed(0)}m)`);
  }
  if (m.minRadiusM < 60) {
    problems.push(`${townName} r#${routeId}: curve radius ${m.minRadiusM.toFixed(0)}m (< 60m hard floor)`);
  } else if (m.minRadiusM < 110) {
    tightUnder110m = true;
  }
  if (m.zigzagCount > 0) {
    problems.push(`${townName} r#${routeId}: ${m.zigzagCount} sharp zigzag reversals`);
  }
  if (m.maxWindowCumTurnDeg > 110) {
    problems.push(`${townName} r#${routeId}: cumulative turn ${m.maxWindowCumTurnDeg.toFixed(1)}° in 300m`);
  }
  // Zero ocean/lake, quay, or non-hub plaza intrusions on approach runs
  for (const [xm, ym] of local) {
    if (Math.hypot(xm - hx, ym - hy) <= thDist + 2) continue;
    // Ignore sub-pixel z13 MVT quantization (~1.2 m/unit): flag only genuine > 1.5 m water intrusions.
    const deepInWater =
      classifyPointInOceanOrLake(guard.water, xm, ym, 0) &&
      [[1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5]].every(([ox, oy]) =>
        classifyPointInOceanOrLake(guard.water, xm + ox!, ym + oy!, 0),
      );
    if (deepInWater) {
      problems.push(`${townName} r#${routeId}: ocean/lake intrusion at (${xm.toFixed(0)},${ym.toFixed(0)})`);
      break;
    }
    if (classifyPointInPolyList(guard.water.quayPolys, xm, ym, 0)) {
      problems.push(`${townName} r#${routeId}: harbor quay intrusion at (${xm.toFixed(0)},${ym.toFixed(0)})`);
      break;
    }
    const inPlaza = guard.water.plazaPolys.some(
      (p) => !classifyPointInPoly(p, hx, hy, 12) && classifyPointInPoly(p, xm, ym, 0),
    );
    if (inPlaza) {
      problems.push(`${townName} r#${routeId}: civic plaza intrusion at (${xm.toFixed(0)},${ym.toFixed(0)})`);
      break;
    }
  }
  return tightUnder110m;
}

function auditThroatEndsDry(
  townName: string,
  hx: number,
  hy: number,
  railAxisRad: number,
  throatEnds: { a: number; b: number },
  guard: ReturnType<typeof getCityLocalRiverGuard>,
  problems: string[],
): void {
  const ux = Math.cos(railAxisRad);
  const uy = Math.sin(railAxisRad);
  for (const [lbl, sgn, len] of [
    ['a', 1, throatEnds.a],
    ['b', -1, throatEnds.b],
  ] as const) {
    if (len <= 0) continue;
    for (const extra of [0, 25, 50]) {
      const px = hx + ux * sgn * (len + extra);
      const py = hy + uy * sgn * (len + extra);
      const wet =
        classifyPointInOceanOrLake(guard.water, px, py, 0) ||
        (guard.hasRivers && classifyPointInRiver(guard, px, py, 0).inWater);
      if (wet) {
        problems.push(`${townName}: throat ${lbl}+${extra}m at (${px.toFixed(0)},${py.toFixed(0)}) is in water`);
        break;
      }
    }
  }
}

describe.each(Object.keys(RAIL_WORLDS))('%s: urban rail approach curvature & geometry realism', (name) => {
  it('obeys minimum curve radius, bounded turning angles, zero hairpins/zigzags, and dry-land siting across the full city approach zone', () => {
    const w = railWorld(name);
    const resolve = geometryResolver();
    const compiler = macroLineCompiler(w, resolve);
    const problems: string[] = [];

    let totalAuditedRuns = 0;
    let tightUnder110mRuns = 0;

    for (const town of railStations(w)) {
      const geom = resolve(w, town);
      const hubs = geom.transitHubs;
      if (!hubs?.railHubMeters) continue;
      const [hx, hy] = hubs.railHubMeters;
      const zoneR = Math.max(hubs.railDeflectRadiusM, 1400) + 400;
      const guard = getCityLocalRiverGuard(w, town.id, town.lon, town.lat, zoneR + 400, geom);
      const thDist = Math.max(hubs.railThroatEndsM.a, hubs.railThroatEndsM.b);

      const approaches = hubs.railApproaches?.approaches ?? [];
      if (approaches.length === 0) {
        problems.push(`${town.name}: missing authoritative Rust transitHubs.railApproaches`);
      }
      const appByRoute = new Map(approaches.map((a) => [a.routeId, a]));

      const runs = collectCityRailRunsMeters(w, town, 13, resolve, compiler);
      for (const { routeId, pts } of runs) {
        const local = pts.filter(([x, y]) => Math.hypot(x - hx, y - hy) <= zoneR);
        if (local.length < 3) continue;
        // Single-source-of-truth check: every TS rail vertex inside the Rust approach corridor
        // (between splice and throat) must lie on Rust's authoritative `railApproaches` curve.
        auditRustApproachAlignment(town.name, routeId, local, hx, hy, thDist, appByRoute.get(routeId), problems);
        totalAuditedRuns++;
        if (auditRunCurvatureAndSiting(town.name, routeId, local, hx, hy, thDist, guard, problems)) {
          tightUnder110mRuns++;
        }
      }

      auditThroatEndsDry(town.name, hx, hy, hubs.railAxisRad, hubs.railThroatEndsM, guard, problems);
    }

    expect(totalAuditedRuns).toBeGreaterThan(0);
    expect(tightUnder110mRuns / totalAuditedRuns).toBeLessThanOrEqual(0.02);
    expect(problems.slice(0, 40)).toEqual([]);
  }, 300_000);
});
