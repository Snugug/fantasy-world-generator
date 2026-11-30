import { distPointToSegmentSq, ensureClosedUniqueRing, type Pt, rectPoly, regularPoly, segmentIntersection } from '../geom-helpers.js';
import { onStationFootprint } from '../station-layout.js';
import { ALWAYS_UNWALLED_STYLES, buildWallCircuitRing, type WaterAreaMask } from './build-wall-circuit-ring.js';
import type { GenerateWallsAndWaterArgs } from './generate-walls-and-water-args.js';
import {
  type CityFortNode,
  type CityWallSegment,
  type CityWaterArea,
  type CityWaterLine,
  encodeMeterPolyline,
  encodeMeterRing,
  type WallMaterial,
} from '@fantasy-maps/core';

/**
 * Part of `generateWallsAndWater`: `settlement`, `scaleBand`, `center`, `baseRadiusM`, `primaryAxisRad`, `biome` and what goes with them.
 */
export function wallsAndWaterIsNearRoadOrRailCorridor(args: GenerateWallsAndWaterArgs) {
  const { ctx, profile, rng, streets } = args;
  const { settlement, scaleBand, center, baseRadiusM, primaryAxisRad, biome } = ctx;
  const style = ctx.palimpsest.wallStyle();
  const styleSpec = ctx.palimpsest.wallStyleSpec();
  const wallStyleIndex = ctx.palimpsest.wallStyleIndex();
  const { wallTopology, terrainFeatures, waterFeatures } = settlement.physicalForm;
  const [cx, cy] = center;
  const walls: CityWallSegment[] = [];
  const fortNodes: CityFortNode[] = [];
  const waterAreas: CityWaterArea[] = [];
  const waterLines: CityWaterLine[] = [];
  const wallRadii: number[] = [];
  const waterAreaRings: WaterAreaMask[] = [];
  // 1. Fortifications obeying scale, style, river channels, and road/rail gate corridors
  const nomadicCanWall =
    style !== 'nomadic' ||
    (settlement.administrativeTier === 'capital' &&
      (scaleBand === 'city' || scaleBand === 'metropolis'));
  const isReoccupiedRuin =
    ctx.palimpsest.layeringMode === 'reoccupied-ruin' &&
    ctx.palimpsest.substrateStyle !== undefined;
  const allowWalls =
    (scaleBand !== 'village' &&
      !ALWAYS_UNWALLED_STYLES.has(style) &&
      wallTopology !== 'unwalled' &&
      nomadicCanWall) ||
    isReoccupiedRuin;
  let wallId = 1;
  let fortId = 1;
  const outerWallScale = { now: 0.78 };
  const majorStreetLines = streets.rawLines.filter(
    (l) => !l.railCrossing && (l.tier === 'arterial' || l.tier === 'causeway' || l.tier === 'rail-spur'),
  );
  // [ax, ay, bx, by, minX, minY, maxX, maxY, extraClearanceM]
  const majorSegs: Array<[number, number, number, number, number, number, number, number, number]> = [];
  for (const l of majorStreetLines) {
    const extraClear = l.tier === 'rail-spur' ? 7 : 0;
    for (let i = 0; i < l.pts.length - 1; i++) {
      const ax = l.pts[i]![0];
      const ay = l.pts[i]![1];
      const bx = l.pts[i + 1]![0];
      const by = l.pts[i + 1]![1];
      majorSegs.push([
        ax,
        ay,
        bx,
        by,
        ax < bx ? ax : bx,
        ay < by ? ay : by,
        ax > bx ? ax : bx,
        ay > by ? ay : by,
        extraClear,
      ]);
    }
  }
  for (const rPts of ctx.deflectedRailCorridors) {
    for (let i = 0; i < rPts.length - 1; i++) {
      const ax = rPts[i]![0];
      const ay = rPts[i]![1];
      const bx = rPts[i + 1]![0];
      const by = rPts[i + 1]![1];
      majorSegs.push([
        ax,
        ay,
        bx,
        by,
        ax < bx ? ax : bx,
        ay < by ? ay : by,
        ax > bx ? ax : bx,
        ay > by ? ay : by,
        9,
      ]);
    }
  }
  const isNearRoadOrRailCorridor = (x: number, y: number, clearanceM: number): boolean => {
    if (onStationFootprint(ctx.station, x, y, clearanceM)) return true;
    for (let i = 0; i < majorSegs.length; i++) {
      const s = majorSegs[i]!;
      const effClear = clearanceM + s[8];
      if (x < s[4] - effClear || x > s[6] + effClear || y < s[5] - effClear || y > s[7] + effClear) {
        continue;
      }
      if (distPointToSegmentSq(x, y, s[0], s[1], s[2], s[3]) <= effClear * effClear) return true;
    }
    return false;
  };
  if (allowWalls) {
    const material: WallMaterial =
      styleSpec.wallMaterial === 'none' ? 'ashlar-masonry' : styleSpec.wallMaterial;
    const ruinOnlyCircuit =
      isReoccupiedRuin &&
      (scaleBand === 'village' ||
        ALWAYS_UNWALLED_STYLES.has(style) ||
        wallTopology === 'unwalled' ||
        !nomadicCanWall);
    const circuitScales: Array<{ scale: number; rank: number; thickness: number }> = ruinOnlyCircuit
      ? scaleBand === 'village'
        ? [{ scale: 0.68, rank: 1, thickness: 6.2 }]
        : [
            { scale: 0.42, rank: 2, thickness: 7.5 },
            { scale: 0.76, rank: 1, thickness: 8.5 },
          ]
      : wallTopology === 'concentric-rings'
        ? [
            { scale: 0.38, rank: 3, thickness: 6.5 },
            { scale: 0.60, rank: 2, thickness: 7.5 },
            { scale: 0.80, rank: 1, thickness: 9.0 },
          ]
        : wallTopology === 'ward-walls'
          ? [
              { scale: 0.45, rank: 2, thickness: 6.5 },
              { scale: 0.78, rank: 1, thickness: 8.5 },
            ]
          : isReoccupiedRuin
            ? [
                { scale: 0.44, rank: 2, thickness: 7.2 },
                { scale: 0.78, rank: 1, thickness: 8.5 },
              ]
            : [{ scale: 0.78, rank: 1, thickness: 8.0 }];
    outerWallScale.now = circuitScales[circuitScales.length - 1]!.scale;

    const isBastionStyle =
      style === 'medieval-european' ||
      style === 'clockwork-automaton' ||
      style === 'subterranean-hold';

    for (const cSpec of circuitScales) {
      const pts = buildWallCircuitRing(ctx, profile, cSpec.scale, rng);
      if (pts.length < 3) continue;
      wallRadii.push(baseRadiusM * cSpec.scale);

      const isClosedLoop = profile.wallShape !== 'semicircle';
      const rawLoop = isClosedLoop ? [...pts, pts[0]!] : pts;

      // Trim wall runs cleanly across rivers, ocean, lakes, incoming roads, and rail corridors
      // while keeping only true polygon corners and cut endpoints (no redundant collinear vertices)
      let run: Pt[] = [];
      let wasOk = false;
      let lastX = 0;
      let lastY = 0;
      const isRuinedCircuit = isReoccupiedRuin;
      const flushWallRun = () => {
        if (wasOk && run.length > 0) {
          const tail = run[run.length - 1]!;
          if (Math.hypot(lastX - tail[0], lastY - tail[1]) >= 1) run.push([lastX, lastY]);
        }
        if (run.length >= 2) {
          walls.push({
            id: wallId++,
            coords: encodeMeterPolyline(run),
            material,
            thicknessMeters: cSpec.thickness,
            enclosureRank: cSpec.rank,
            minZoom: cSpec.rank === 1 ? 8 : 9,
            styleIndex: wallStyleIndex,
            ...(isRuinedCircuit ? { ruined: true } : {}),
          });
        }
        run = [];
        wasOk = false;
      };
      for (let seg = 0; seg < rawLoop.length - 1; seg++) {
        // Reoccupied ruins have ancient crumbled breaches along their perimeter rather than intact rings
        if (isRuinedCircuit && (seg % 3 === 1 || (ruinOnlyCircuit && seg % 5 === 3))) {
          flushWallRun();
          continue;
        }
        const a = rawLoop[seg]!;
        const b = rawLoop[seg + 1]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const segLen = Math.hypot(dx, dy);
        const steps = Math.max(1, Math.ceil(segLen / 22));
        for (let s = seg === 0 ? 0 : 1; s <= steps; s++) {
          const t = s / steps;
          const px = a[0] + dx * t;
          const py = a[1] + dy * t;
          const ok = !ctx.isInWater(px, py, 7) && !isNearRoadOrRailCorridor(px, py, 13);
          if (ok) {
            if (!wasOk || s === steps) {
              run.push([px, py]);
            }
            wasOk = true;
            lastX = px;
            lastY = py;
          } else {
            flushWallRun();
          }
        }
      }
      flushWallRun();

      // Towers / Bastions on dry vertices of outer & major circuits
      const towerRadius = cSpec.thickness * (isBastionStyle ? 1.15 : 0.9);
      const step = Math.max(1, Math.floor(pts.length / (ruinOnlyCircuit ? 4 : cSpec.rank === 1 ? 10 : 6)));
      for (let i = 0; i < pts.length; i += step) {
        if (isRuinedCircuit && i % 2 === 1) continue;
        const p = pts[i]!;
        if (ctx.isInWater(p[0], p[1], 6) || isNearRoadOrRailCorridor(p[0], p[1], 12)) continue;
        const ang = Math.atan2(p[1] - cy, p[0] - cx);
        const nodePoly = isBastionStyle
          ? regularPoly(5, towerRadius, ang, p[0], p[1])
          : regularPoly(8, towerRadius, ang, p[0], p[1]);
        const clean = ensureClosedUniqueRing(nodePoly, 1.5);
        if (clean) {
          fortNodes.push({
            id: fortId++,
            kind: isBastionStyle ? 'bastion' : 'tower',
            material,
            ring: encodeMeterRing(clean),
            minZoom: 11,
            styleIndex: wallStyleIndex,
            ...(isRuinedCircuit ? { ruined: true } : {}),
          });
        }
      }

      // Gatehouses at exact intersections of incoming highways & major axes with outer wall circuit
      if (cSpec.rank === 1 && !ruinOnlyCircuit) {
        const placedGates: Pt[] = [];
        const addGate = (gx: number, gy: number, gAng: number) => {
          if (ctx.isInWater(gx, gy, 5)) return;
          if (placedGates.some((pg) => Math.hypot(pg[0] - gx, pg[1] - gy) < 35)) return;
          placedGates.push([gx, gy]);
          const gatePoly = rectPoly(cSpec.thickness * 2.4, cSpec.thickness * 1.8, gAng, gx, gy);
          const cleanGate = ensureClosedUniqueRing(gatePoly, 2);
          if (cleanGate) {
            fortNodes.push({
              id: fortId++,
              kind: 'gatehouse',
              material,
              ring: encodeMeterRing(cleanGate),
              minZoom: 11,
              styleIndex: wallStyleIndex,
            });
          }
        };

        for (const l of majorStreetLines) {
          if (l.tier !== 'arterial' && l.tier !== 'causeway') continue;
          for (let wi = 0; wi < rawLoop.length - 1; wi++) {
            const wa = rawLoop[wi]!;
            const wb = rawLoop[wi + 1]!;
            for (let ri = 0; ri < l.pts.length - 1; ri++) {
              const hit = segmentIntersection(wa[0], wa[1], wb[0], wb[1], l.pts[ri]![0], l.pts[ri]![1], l.pts[ri + 1]![0], l.pts[ri + 1]![1]);
              if (hit) {
                const segAng = Math.atan2(l.pts[ri + 1]![1] - l.pts[ri]![1], l.pts[ri + 1]![0] - l.pts[ri]![0]);
                addGate(hit.x, hit.y, segAng);
              }
            }
          }
        }
        if (placedGates.length === 0) {
          for (const g of streets.gatePoints.slice(0, 4)) {
            addGate(
              cx + Math.cos(g.angleRad) * baseRadiusM * cSpec.scale * 0.94,
              cy + Math.sin(g.angleRad) * baseRadiusM * cSpec.scale * 0.94,
              g.angleRad,
            );
          }
        }
      }
    }
  }
  // 2. City Waterworks (harbors, quays, moats, baray, stepwell, chinampa, aguada, tidal, aqueduct)
  const waterAreaId = { now: 1 };
  const waterLineId = { now: 1 };
  return {
    allowWalls, baseRadiusM, biome, cx, cy, fortNodes, isNearRoadOrRailCorridor, outerWallScale, primaryAxisRad, scaleBand, settlement,
    style, terrainFeatures, wallRadii, walls, waterAreaId, waterAreaRings, waterAreas, waterFeatures, waterLineId, waterLines,
  };
}

export type WallsAndWaterIsNearRoadOrRailCorridor = ReturnType<typeof wallsAndWaterIsNearRoadOrRailCorridor>;
