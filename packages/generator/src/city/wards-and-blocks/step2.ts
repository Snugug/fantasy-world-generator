import { ensureClosedUniqueRing, pointInPoly, type Pt, regularPoly } from '../geom-helpers.js';
import { onStationFootprint } from '../station-layout.js';
import type { PartitionCityWardsArgs } from './partition-city-wards-args.js';
import type { PartitionCityWardsSeeds } from './seeds.js';
import { encodeMeterRing } from '@fantasy-maps/core';

/** Part of `partitionCityWards`: Set-up. */
export function partitionCityWardsStep2(args: PartitionCityWardsArgs, seedsPart: PartitionCityWardsSeeds) {
  const { ctx, rng } = args;
  const { basePoly, groundAreas, groundId, sourceWards } = seedsPart;
  // Eminent-domain railway right-of-way greenway & trackside vegetation along deflected rail corridors
  if (ctx.deflectedRailCorridors.length > 0 && ctx.style !== 'subterranean-hold') {
    const primaryWardId = sourceWards[0]?.id ?? 'ward-0';
    const halfW = 21;
    const biomeStr = String(ctx.biome);
    const lushVegetation =
      !biomeStr.includes('desert') &&
      !biomeStr.includes('tundra') &&
      !biomeStr.includes('ice') &&
      !biomeStr.includes('glacier') &&
      !biomeStr.includes('barren') &&
      !biomeStr.includes('snow');
    let railTreeCount = 0;
    const maxRailTrees = 40;

    const pushRibbon = (run: Pt[]): void => {
      if (run.length < 2) return;
      const leftPts: Pt[] = [];
      const rightPts: Pt[] = [];
      for (let i = 0; i < run.length; i++) {
        const prev = run[Math.max(0, i - 1)]!;
        const curr = run[i]!;
        const next = run[Math.min(run.length - 1, i + 1)]!;
        let tx = next[0] - prev[0];
        let ty = next[1] - prev[1];
        const tLen = Math.hypot(tx, ty);
        if (tLen < 1e-4) continue;
        tx /= tLen;
        ty /= tLen;
        const nx = -ty;
        const ny = tx;

        // Pull embankment edge back slightly if it would touch water
        let lW = halfW;
        let rW = halfW;
        if (ctx.isInWater(curr[0] + nx * lW, curr[1] + ny * lW, 2)) {
          lW = ctx.isInWater(curr[0] + nx * (halfW * 0.5), curr[1] + ny * (halfW * 0.5), 2)
            ? 4
            : halfW * 0.5;
        }
        if (ctx.isInWater(curr[0] - nx * rW, curr[1] - ny * rW, 2)) {
          rW = ctx.isInWater(curr[0] - nx * (halfW * 0.5), curr[1] - ny * (halfW * 0.5), 2)
            ? 4
            : halfW * 0.5;
        }
        leftPts.push([curr[0] + nx * lW, curr[1] + ny * lW]);
        rightPts.push([curr[0] - nx * rW, curr[1] - ny * rW]);
      }
      if (leftPts.length < 2) return;
      const ribbon: Pt[] = [...leftPts, ...rightPts.reverse()];
      const validRibbon = ensureClosedUniqueRing(ribbon, 30);
      if (validRibbon) {
        groundAreas.push({
          id: groundId.now++,
          kind: 'park',
          wardId: primaryWardId,
          ring: encodeMeterRing(validRibbon),
          tone: 2,
          minZoom: 9,
          styleIndex: ctx.styleIndex,
        });
      }

      // Organic trackside hedgerow/tree clusters along the cleared embankment edges (capped for fast tile earcut)
      if (lushVegetation && railTreeCount < maxRailTrees) {
        let accum = 24;
        let sideStep = 0;
        for (let i = 0; i < run.length - 1 && railTreeCount < maxRailTrees; i++) {
          const a = run[i]!;
          const b = run[i + 1]!;
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const segLen = Math.hypot(dx, dy);
          if (segLen < 1e-3) continue;
          const ux = dx / segLen;
          const uy = dy / segLen;
          const nx = -uy;
          const ny = ux;
          let posAlong = accum;
          while (posAlong <= segLen && railTreeCount < maxRailTrees) {
            const mx = a[0] + ux * posAlong;
            const my = a[1] + uy * posAlong;
            const nearStation = onStationFootprint(ctx.station, mx, my, halfW + 16);
            if (!nearStation) {
              const side = sideStep++ % 2 === 0 ? 1 : -1;
              const edgeOff = halfW - 6.5 + rng.range(-2.5, 2.5);
              const tx = mx + nx * edgeOff * side;
              const ty = my + ny * edgeOff * side;
              if (pointInPoly(tx, ty, basePoly) && ctx.isDry(tx, ty, 7)) {
                const crownR = rng.range(9.5, 14.5);
                groundAreas.push({
                  id: groundId.now++,
                  kind: 'canopy-zone',
                  wardId: primaryWardId,
                  ring: encodeMeterRing(regularPoly(6, crownR, rng.range(0, 1.5), tx, ty)),
                  tone: 3,
                  minZoom: 10,
                });
                railTreeCount++;
              }
            }
            posAlong += 68;
          }
          accum = posAlong - segLen;
        }
      }
    };

    for (const corrPts of ctx.deflectedRailCorridors) {
      let currentRun: Pt[] = [];
      for (let i = 0; i < corrPts.length; i++) {
        const p = corrPts[i]!;
        // The embankment greenway stops where the station (platforms, throats, yard) begins.
        const insideDry =
          pointInPoly(p[0], p[1], basePoly) &&
          ctx.isDry(p[0], p[1], 6) &&
          !onStationFootprint(ctx.station, p[0], p[1], halfW + 6);
        if (insideDry) {
          if (currentRun.length > 0) {
            const prev = currentRun[currentRun.length - 1]!;
            const midX = (prev[0] + p[0]) * 0.5;
            const midY = (prev[1] + p[1]) * 0.5;
            if (!ctx.isDry(midX, midY, 5)) {
              pushRibbon(currentRun);
              currentRun = [];
            }
          }
          currentRun.push(p);
        } else if (currentRun.length > 0) {
          pushRibbon(currentRun);
          currentRun = [];
        }
      }
      if (currentRun.length > 0) pushRibbon(currentRun);
    }
  }
  // Station platforms, the terminus concourse, loading banks and cattle docks, and the engine
  // turntable's pit (tone 3) (station-layout.ts).
  if (ctx.station) {
    const wardId = sourceWards[0]?.id ?? 'ward-0';
    for (const p of ctx.station.platforms) {
      const ring = ensureClosedUniqueRing(p.ring, 2);
      if (!ring) continue;
      groundAreas.push({
        id: groundId.now++,
        kind: 'platform',
        wardId,
        ring: encodeMeterRing(ring),
        tone: p.kind === 'side' || p.kind === 'island' ? 0 : p.kind === 'concourse' ? 1 : p.kind === 'turntable-pit' ? 3 : 2,
        minZoom: 7,
        styleIndex: ctx.styleIndex,
      });
    }
  }
}

export type PartitionCityWardsStep2 = ReturnType<typeof partitionCityWardsStep2>;
