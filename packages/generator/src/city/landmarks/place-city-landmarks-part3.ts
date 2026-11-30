import { ensureClosedUniqueRing, ensureWinding, type Pt, rectPoly, regularPoly, rotateTranslate } from '../geom-helpers.js';
import type { PlaceCityLandmarksIsBlockedSpot } from './is-blocked-spot.js';
import type { PlaceCityLandmarksArgs } from './place-city-landmarks-args.js';
import { LANDMARK_STREET_MARGIN_M } from './street-segment-index.js';
import { type CityLandmarkPart, computeQuantizedBoundsMeters, encodeMeterRing } from '@fantasy-maps/core';

/** Part of `placeCityLandmarks`: Set-up. */
export function placeCityLandmarksPlaceCityLandmarksPart3(args: PlaceCityLandmarksArgs, isBlockedSpotPart: PlaceCityLandmarksIsBlockedSpot) {
  const { ctx, occupancy, wardPart } = args;
  const { baseRadiusM, center, isBlockedSpot, landmarks, lmSeq, primaryAxisRad, scaleBand, settlement, streetIndex } = isBlockedSpotPart;
  // Reoccupied ruins: place 2-3 inspectable ancient precursor ruin monuments (broken sanctum /
  // ruined watchtower / crumbling colonnade) right in the inner-to-mid town with breached silhouettes
  // and z15 micro-labels so the ruin heritage is unmistakable on the map.
  if (
    ctx.palimpsest.layeringMode === 'reoccupied-ruin' &&
    ctx.palimpsest.substrateStyle !== undefined &&
    ctx.palimpsest.substrateStyleIndex !== undefined
  ) {
    const ruinStyleIndex = ctx.palimpsest.substrateStyleIndex;
    const ruinCount = scaleBand === 'village' ? 2 : 3;
    const ruinLabels = ['Ruined Sanctuary', 'Ancient Watchtower', 'Crumbling Colonnade'] as const;
    const primaryWardId = settlement.wards[0]?.id ?? 'ward-0';

    for (let ri = 0; ri < ruinCount; ri++) {
      const s = ri === 0 ? (scaleBand === 'village' ? 24 : 34) : scaleBand === 'village' ? 20 : 26;
      const rad = s * 0.76;
      let pos: Pt | null = null;
      const ang = primaryAxisRad + ri * 0.95;

      // Place primary ruins prominently inside the inner-to-mid urban core (visible immediately at z15)
      const minR = Math.max(wardPart.plazaRadiusM + rad + 10, baseRadiusM * (ri === 0 ? 0.16 : 0.24));
      const maxR = Math.max(minR + 55, baseRadiusM * (ri === 0 ? 0.42 : 0.56));
      for (let attempt = 0; attempt < 42; attempt++) {
        const a = primaryAxisRad + ri * 2.1 + (attempt / 42) * Math.PI * 2;
        const r = minR + ((attempt % 7) / 7) * (maxR - minR);
        const rx = center[0] + Math.cos(a) * r;
        const ry = center[1] + Math.sin(a) * r;
        if (!ctx.isInsideEnvelope(rx, ry)) continue;
        if (ctx.isInWater(rx, ry, rad * 0.5)) continue;
        if (occupancy.overlaps(rx, ry, rad, 5)) continue;
        if (isBlockedSpot(rx, ry, rad)) continue;
        const testOuter =
          ri === 0
            ? rectPoly(s * 1.32, s * 1.04, ang, rx, ry)
            : ri === 1
              ? regularPoly(10, s * 0.78, ang, rx, ry)
              : rectPoly(s * 1.28, s * 0.66, ang, rx, ry);
        if (!streetIndex.clear([testOuter], LANDMARK_STREET_MARGIN_M)) continue;
        pos = [rx, ry];
        break;
      }
      if (!pos) continue;

      occupancy.insert(pos[0], pos[1], rad);
      const parts: CityLandmarkPart[] = [];
      const pushRuinPart = (
        rawPts: Pt[],
        role: CityLandmarkPart['role'],
        heightClass: 1 | 2 | 3 | 4,
        roofTone: number,
        holePts?: Pt[],
      ): void => {
        const clean = ensureClosedUniqueRing(rawPts, 2);
        if (!clean) return;
        const cleanHole = holePts ? ensureClosedUniqueRing(holePts, 1) : null;
        parts.push({
          ring: encodeMeterRing(clean),
          holes: cleanHole ? [encodeMeterRing(ensureWinding(cleanHole, false))] : undefined,
          role,
          roofTone,
          heightClass,
        });
      };

      const atLocal = (lx: number, ly: number): Pt =>
        rotateTranslate([[lx, ly]], ang, pos![0], pos![1])[0]!;

      if (ri === 0) {
        // Breached ancient sanctuary: pale stone rubble plinth + two opposing broken wall-wings with a wide breach + corner tower + fallen pillars
        pushRuinPart(rectPoly(s * 1.30, s * 1.02, ang, pos[0], pos[1]), 'precinct', 1, 0);
        const westWing = atLocal(-s * 0.36, 0);
        pushRuinPart(rectPoly(s * 0.24, s * 0.78, ang, westWing[0], westWing[1]), 'main', 2, 2);
        const northWing = atLocal(s * 0.08, s * 0.30);
        pushRuinPart(rectPoly(s * 0.72, s * 0.22, ang, northWing[0], northWing[1]), 'main', 2, 2);
        const stub = atLocal(s * 0.36, -s * 0.24);
        pushRuinPart(regularPoly(8, s * 0.22, ang, stub[0], stub[1]), 'tower', 3, 3);
        const pillar = atLocal(-s * 0.02, -s * 0.24);
        pushRuinPart(rectPoly(s * 0.16, s * 0.16, ang + 0.3, pillar[0], pillar[1]), 'main', 2, 2);
      } else if (ri === 1) {
        // Shattered watchtower: weathered circular plinth + breached outer bastion arc + remnant keep core
        pushRuinPart(regularPoly(10, s * 0.74, ang, pos[0], pos[1]), 'precinct', 1, 0);
        const keep = atLocal(-s * 0.16, s * 0.10);
        pushRuinPart(regularPoly(8, s * 0.34, ang, keep[0], keep[1]), 'tower', 3, 3);
        const wallStub = atLocal(s * 0.30, -s * 0.18);
        pushRuinPart(rectPoly(s * 0.42, s * 0.18, ang + 0.65, wallStub[0], wallStub[1]), 'main', 2, 2);
      } else {
        // Crumbling colonnade: plinth + row of 3 surviving stone pillar blocks
        pushRuinPart(rectPoly(s * 1.24, s * 0.62, ang, pos[0], pos[1]), 'precinct', 1, 0);
        for (const ox of [-s * 0.38, 0, s * 0.38]) {
          const p = atLocal(ox, s * 0.04);
          pushRuinPart(rectPoly(s * 0.18, s * 0.24, ang, p[0], p[1]), 'tower', 3, 3);
        }
      }

      if (parts.length === 0) continue;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const part of parts) {
        const b = computeQuantizedBoundsMeters(part.ring);
        if (b[0] < minX) minX = b[0];
        if (b[1] < minY) minY = b[1];
        if (b[2] > maxX) maxX = b[2];
        if (b[3] > maxY) maxY = b[3];
      }

      landmarks.push({
        id: lmSeq.now++,
        institutionId: `ruin-${ri + 1}`,
        wardId: primaryWardId,
        kind: ri === 0 ? 'temple' : 'citadel',
        localizedLabel: ruinLabels[ri % ruinLabels.length]!,
        scale: ri < 2 ? 'major' : 'standard',
        parts,
        centroid: pos,
        boundsMeters: [minX, minY, maxX, maxY],
        minZoom: 10,
        styleIndex: ruinStyleIndex,
        ruined: true,
      });
    }
  }
}

export type PlaceCityLandmarksPlaceCityLandmarksPart3 = ReturnType<typeof placeCityLandmarksPlaceCityLandmarksPart3>;
