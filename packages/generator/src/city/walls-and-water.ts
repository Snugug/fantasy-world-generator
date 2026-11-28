import {
  encodeMeterPolyline,
  encodeMeterRing,
  type ArchitecturalStyle,
  type CityFortNode,
  type CityWallSegment,
  type CityWaterArea,
  type CityWaterLine,
  type Prng,
  type WallMaterial,
} from '@fantasy-maps/core';
import {
  distPointToSegmentSq,
  ensureClosedUniqueRing,
  ensureWinding,
  insetPoly,
  rectPoly,
  regularPoly,
  rotateTranslate,
  segmentIntersection,
  type Pt,
} from './geom-helpers.js';
import type { CitySiteContext } from './site-context.js';
import { onStationFootprint } from './station-layout.js';
import type { CityStyleProfile } from './style-profiles.js';
import type { StreetNetworkResult } from './street-networks.js';

export interface WaterAreaMask {
  ring: Pt[];
  hole?: Pt[];
}

export interface WallsAndWaterResult {
  walls: CityWallSegment[];
  fortNodes: CityFortNode[];
  waterAreas: CityWaterArea[];
  waterLines: CityWaterLine[];
  wallRadii: number[];
  waterAreaRings: WaterAreaMask[];
}

const ALWAYS_UNWALLED_STYLES: ReadonlySet<ArchitecturalStyle> = new Set<ArchitecturalStyle>([
  'maya',
  'polynesian',
  'hillside-burrow',
  'sylvan-canopy',
  'naga-amphibious',
]);

function buildWallCircuitRing(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  radiusScale: number,
  rng: Prng,
): Pt[] {
  const { center, baseRadiusM, primaryAxisRad, dryEnvelope } = ctx;
  const [cx, cy] = center;
  const r = baseRadiusM * radiusScale;

  if (profile.wallShape === 'rect') {
    return rectPoly(r * 1.82, r * 1.62, primaryAxisRad, cx, cy);
  }
  if (profile.wallShape === 'octagon') {
    return regularPoly(8, r * 0.96, primaryAxisRad + Math.PI / 8, cx, cy);
  }
  if (profile.wallShape === 'concentric-circle') {
    return regularPoly(20, r * 0.94, primaryAxisRad, cx, cy);
  }
  if (profile.wallShape === 'semicircle') {
    // Trelleborg semicircular earthwork facing landward from the waterfront
    const shoreAng = ctx.waterBearingRad ?? primaryAxisRad - Math.PI * 0.5;
    const pts: Pt[] = [];
    const steps = 14;
    for (let i = 0; i <= steps; i++) {
      const a = shoreAng + Math.PI * 0.45 + (i / steps) * Math.PI * 1.1;
      pts.push([cx + Math.cos(a) * r * 0.92, cy + Math.sin(a) * r * 0.92]);
    }
    return pts;
  }

  // Organic / polygon circuit hugging dryEnvelope scaled inward cleanly
  if (dryEnvelope.length >= 6) {
    const scaled = insetPoly(dryEnvelope, radiusScale, center);
    const sampled: Pt[] = [];
    const stride = Math.max(1, Math.floor(scaled.length / 16));
    for (let i = 0; i < scaled.length; i += stride) {
      const p = scaled[i]!;
      const dx = p[0] - cx;
      const dy = p[1] - cy;
      const jit = 1 + rng.range(-0.04, 0.04);
      sampled.push([cx + dx * jit, cy + dy * jit]);
    }
    if (sampled.length >= 6) return sampled;
  }
  return regularPoly(12, r * 0.92, primaryAxisRad, cx, cy);
}

export function generateWallsAndWater(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  streets: StreetNetworkResult,
  rng: Prng,
): WallsAndWaterResult {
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
  let outerWallScale = 0.78;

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
    outerWallScale = circuitScales[circuitScales.length - 1]!.scale;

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
  let waterAreaId = 1;
  let waterLineId = 1;
  const pushWaterArea = (kind: CityWaterArea['kind'], ringPts: Pt[], minZoom: number, holePts?: Pt[]): void => {
    const clean = ensureClosedUniqueRing(ringPts, 10);
    if (!clean) return;
    const cleanHole = holePts ? ensureClosedUniqueRing(holePts, 10) : null;
    waterAreaRings.push(cleanHole ? { ring: clean, hole: cleanHole } : { ring: clean });
    const holes = cleanHole ? [encodeMeterRing(ensureWinding(cleanHole, false))] : undefined;
    waterAreas.push({
      id: waterAreaId++,
      kind,
      ring: encodeMeterRing(ensureWinding(clean, true)),
      holes,
      minZoom,
    });
  };

  // Moat strictly outside outer wall & avoiding existing rivers/ocean
  if (
    allowWalls &&
    (waterFeatures.includes('moat') || (style === 'southeast-asian' && ctx.localRiverRuns.length === 0)) &&
    ctx.allDry
  ) {
    const outerPts = ensureWinding(buildWallCircuitRing(ctx, profile, outerWallScale + 0.055, rng), true);
    const innerPts = ensureWinding(buildWallCircuitRing(ctx, profile, outerWallScale + 0.02, rng), false);
    const outerClean = ensureClosedUniqueRing(outerPts, 20);
    const innerClean = ensureClosedUniqueRing(innerPts, 10);
    if (outerClean && innerClean) {
      pushWaterArea('moat', outerClean, 10, innerClean);
    }
  }

  // Harbor waterfront quay, ocean breakwaters, and water-facing piers/river jetties
  const hasPortFeature =
    terrainFeatures.includes('harbor') ||
    settlement.institutions.some((inst) => inst.kind === 'harbor' || inst.kind === 'naval-yard');
  if (ctx.harborWaterfront && hasPortFeature) {
    const { shoreArc, anchorPoint, waterNormal, tangentAngleRad, isOcean } = ctx.harborWaterfront;
    const [nx, ny] = waterNormal;
    if (shoreArc.length >= 2) {
      waterLines.push({
        id: waterLineId++,
        kind: 'quay',
        coords: encodeMeterPolyline(shoreArc),
        widthMeters: isOcean ? 12 : 8.5,
        minZoom: 8,
      });
    }
    const tx = -ny;
    const ty = nx;
    const quayLen = isOcean
      ? Math.min(440, Math.max(150, baseRadiusM * 0.36))
      : Math.min(160, Math.max(65, baseRadiusM * 0.18));
    const quayW = isOcean ? 22 : 11;
    const blocksRiverMouth = (x: number, y: number, marginM: number): boolean =>
      isOcean && ctx.localRiverRuns.length > 0 && ctx.isInRiver(x, y, marginM);

    // Emit stone quay apron strictly on dry coast clear of any river mouth
    if (
      !blocksRiverMouth(anchorPoint[0], anchorPoint[1], 16) &&
      !blocksRiverMouth(anchorPoint[0] + tx * (quayLen * 0.25), anchorPoint[1] + ty * (quayLen * 0.25), 12) &&
      !blocksRiverMouth(anchorPoint[0] - tx * (quayLen * 0.25), anchorPoint[1] - ty * (quayLen * 0.25), 12) &&
      !blocksRiverMouth(anchorPoint[0] + tx * (quayLen * 0.48), anchorPoint[1] + ty * (quayLen * 0.48), 10) &&
      !blocksRiverMouth(anchorPoint[0] - tx * (quayLen * 0.48), anchorPoint[1] - ty * (quayLen * 0.48), 10)
    ) {
      pushWaterArea('quay', rectPoly(quayLen, quayW, tangentAngleRad, anchorPoint[0] - nx * 4, anchorPoint[1] - ny * 4), 8);
    } else if (!blocksRiverMouth(anchorPoint[0], anchorPoint[1], 16)) {
      pushWaterArea('quay', rectPoly(quayLen * 0.45, quayW, tangentAngleRad, anchorPoint[0] - nx * 4, anchorPoint[1] - ny * 4), 8);
    }

    const riverHalfW = ctx.localRiverRuns[0]?.halfWidthM ?? 24;
    const pierCount = isOcean
      ? scaleBand === 'village'
        ? 3
        : scaleBand === 'town'
          ? 4
          : scaleBand === 'city'
            ? 6
            : 8
      : 2;
    const pierLen = isOcean
      ? scaleBand === 'village'
        ? 42
        : scaleBand === 'town'
          ? 60
          : scaleBand === 'city'
            ? 88
            : 105
      : Math.min(26, Math.max(12, riverHalfW * 0.55));
    const pierW = isOcean ? 11 : 7;
    for (let i = 0; i < pierCount; i++) {
      const frac = (i / (pierCount - 1) - 0.5) * (isOcean ? 0.86 : 0.65);
      const rootX = anchorPoint[0] + tx * (frac * quayLen);
      const rootY = anchorPoint[1] + ty * (frac * quayLen);
      const px = rootX + nx * (pierLen * 0.45);
      const py = rootY + ny * (pierLen * 0.45);
      const tipX = rootX + nx * (pierLen * 0.85);
      const tipY = rootY + ny * (pierLen * 0.85);
      if (
        blocksRiverMouth(rootX, rootY, 16) ||
        blocksRiverMouth(px, py, 16) ||
        blocksRiverMouth(tipX, tipY, 16)
      ) {
        continue;
      }
      if (isOcean || ctx.isInWater(tipX, tipY)) {
        pushWaterArea('quay', rectPoly(pierW, pierLen, tangentAngleRad, px, py), 10);
      }
    }
    if (isOcean && scaleBand !== 'village') {
      const bwLen = Math.max(90, pierLen * 1.45);
      for (const side of [-0.52, 0.52]) {
        const bwRootX = anchorPoint[0] + tx * (side * quayLen * 1.12);
        const bwRootY = anchorPoint[1] + ty * (side * quayLen * 1.12);
        const bx = bwRootX + nx * (bwLen * 0.48);
        const by = bwRootY + ny * (bwLen * 0.48);
        const bwTipX = bwRootX + nx * (bwLen * 0.92);
        const bwTipY = bwRootY + ny * (bwLen * 0.92);
        if (
          blocksRiverMouth(bwRootX, bwRootY, 18) ||
          blocksRiverMouth(bx, by, 18) ||
          blocksRiverMouth(bwTipX, bwTipY, 18)
        ) {
          continue;
        }
        pushWaterArea('quay', rectPoly(15, bwLen, tangentAngleRad + (side > 0 ? -0.35 : 0.35), bx, by), 10);
      }
    }
  } else if (
    settlement.physicalForm.terrainFeatures.includes('river-crossing') &&
    ctx.harborWaterfront
  ) {
    waterLines.push({
      id: waterLineId++,
      kind: 'quay',
      coords: encodeMeterPolyline(ctx.harborWaterfront.shoreArc),
      widthMeters: 8,
      minZoom: 11,
    });
  }

  // Central Mexican chinampa canals strictly gated on wetland / canal site
  const isWetlandOrCanalSite =
    biome === 'wetland' ||
    terrainFeatures.includes('canals') ||
    waterFeatures.includes('canal');
  if (style === 'central-mexican' && isWetlandOrCanalSite) {
    const count = scaleBand === 'village' ? 3 : scaleBand === 'town' ? 5 : 7;
    const chinampaAngle = primaryAxisRad;
    for (let i = 0; i < count; i++) {
      const off = (i - (count - 1) * 0.5) * 32;
      const dist = baseRadiusM * 0.58;
      const [px, py] = rotateTranslate([[dist, off]], chinampaAngle, cx, cy)[0]!;
      const strip = ensureClosedUniqueRing(rectPoly(85, 10, chinampaAngle, px, py), 10);
      if (strip && ctx.isDry(px, py, 6)) {
        pushWaterArea('canal', strip, 11);
      }
    }
  } else if (waterFeatures.includes('canal') && style !== 'central-mexican' && style !== 'naga-amphibious') {
    // Only emit feeder canals anchored to a real river or waterfront
    const anchor = ctx.harborWaterfront?.anchorPoint ?? ctx.localRiverRuns[0]?.pts[0];
    if (anchor) {
      const toCenterAng = Math.atan2(cy - anchor[1], cx - anchor[0]);
      const p0: Pt = anchor;
      const p1: Pt = [anchor[0] + Math.cos(toCenterAng) * Math.min(240, baseRadiusM * 0.38), anchor[1] + Math.sin(toCenterAng) * Math.min(240, baseRadiusM * 0.38)];
      if (Math.hypot(p1[0] - cx, p1[1] - cy) > 85) {
        waterLines.push({
          id: waterLineId++,
          kind: 'canal',
          coords: encodeMeterPolyline([p0, p1]),
          widthMeters: 10,
          minZoom: 11,
        });
      }
    }
  }

  // Southeast Asian rectilinear hydraulic Baray reservoir
  if (style === 'southeast-asian' && scaleBand !== 'village') {
    const barayDist = baseRadiusM * 0.58;
    const bx = cx + Math.cos(primaryAxisRad) * barayDist;
    const by = cy + Math.sin(primaryAxisRad) * barayDist;
    if (ctx.isDry(bx, by, 40)) {
      const barayPoly = ensureClosedUniqueRing(
        rectPoly(Math.min(240, baseRadiusM * 0.42), Math.min(120, baseRadiusM * 0.22), primaryAxisRad, bx, by),
        40,
      );
      if (barayPoly) pushWaterArea('baray', barayPoly, 10);
    }
  }

  // South Asian stepwell
  if (style === 'south-asian' && (scaleBand !== 'village' || waterFeatures.includes('reservoir'))) {
    const sx = cx + Math.cos(primaryAxisRad + 0.9) * baseRadiusM * 0.34;
    const sy = cy + Math.sin(primaryAxisRad + 0.9) * baseRadiusM * 0.34;
    if (ctx.isDry(sx, sy, 20)) {
      const sw = ensureClosedUniqueRing(rectPoly(38, 28, primaryAxisRad, sx, sy), 15);
      if (sw) pushWaterArea('stepwell', sw, 11);
    }
  }

  // Maya karst aguada reservoir or Hillside Burrow millpond or Living Flora sap basin
  if (
    style === 'maya' ||
    style === 'living-flora' ||
    (style === 'hillside-burrow' && profile.waterworksFlavor === 'millpond')
  ) {
    const ax = cx + Math.cos(primaryAxisRad + 1.4) * baseRadiusM * 0.38;
    const ay = cy + Math.sin(primaryAxisRad + 1.4) * baseRadiusM * 0.38;
    if (ctx.isDry(ax, ay, 24)) {
      pushWaterArea('pond', regularPoly(14, Math.max(18, baseRadiusM * 0.06), 0, ax, ay), 11);
    }
  }

  // Naga Amphibious: integrated stepped lotus water-gardens strictly on dry riverbanks inside the city core
  if (style === 'naga-amphibious') {
    const riv = ctx.localRiverRuns[0];
    if (riv && riv.pts.length >= 2) {
      // Find the point on the real river run closest to city center
      let bestPt: Pt = riv.pts[0]!;
      let bestUx = 1;
      let bestUy = 0;
      let bestDistSq = Infinity;
      for (let i = 0; i < riv.pts.length - 1; i++) {
        const a = riv.pts[i]!;
        const b = riv.pts[i + 1]!;
        const rdx = b[0] - a[0];
        const rdy = b[1] - a[1];
        const l2 = rdx * rdx + rdy * rdy;
        if (l2 < 1e-4) continue;
        const u = Math.max(0, Math.min(1, ((cx - a[0]) * rdx + (cy - a[1]) * rdy) / l2));
        const px = a[0] + u * rdx;
        const py = a[1] + u * rdy;
        const dSq = (px - cx) * (px - cx) + (py - cy) * (py - cy);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestPt = [px, py];
          const rl = Math.sqrt(l2);
          bestUx = rdx / rl;
          bestUy = rdy / rl;
        }
      }
      const nx = -bestUy;
      const ny = bestUx;
      const bankOff = riv.halfWidthM + 48;
      const basinR = Math.max(24, Math.min(48, baseRadiusM * 0.048));
      for (const side of [-1, 1]) {
        for (const extraAlong of [75, 145, -135]) {
          const bx = bestPt[0] + nx * (bankOff + 14) * side + bestUx * (side * extraAlong);
          const by = bestPt[1] + ny * (bankOff + 14) * side + bestUy * (side * extraAlong);
          const dCenter = Math.hypot(bx - cx, by - cy);
          if (
            dCenter > 105 &&
            dCenter < baseRadiusM * 0.62 &&
            ctx.isDry(bx, by, basinR + 6) &&
            !isNearRoadOrRailCorridor(bx, by, basinR + 14) &&
            ctx.isInsideEnvelope(bx, by)
          ) {
            pushWaterArea('tidal-pool', regularPoly(8, basinR, Math.atan2(bestUy, bestUx), bx, by), 10);
            const cStart: Pt = [bx - nx * (bankOff * 0.85) * side, by - ny * (bankOff * 0.85) * side];
            if (!ctx.isInOceanOrLake(cStart[0], cStart[1]) && !ctx.isInOceanOrLake(bx, by)) {
              waterLines.push({
                id: waterLineId++,
                kind: 'canal',
                coords: encodeMeterPolyline([cStart, [bx, by]]),
                widthMeters: 8,
                minZoom: 11,
              });
            }
            break;
          }
        }
      }
    }
    if (waterAreas.length === 0) {
      const poolAng = ctx.waterBearingRad ?? primaryAxisRad + 0.6;
      const px = cx + Math.cos(poolAng) * Math.min(200, baseRadiusM * 0.30);
      const py = cy + Math.sin(poolAng) * Math.min(200, baseRadiusM * 0.30);
      if (ctx.isDry(px, py, 24)) {
        pushWaterArea('tidal-pool', regularPoly(8, Math.max(26, Math.min(52, baseRadiusM * 0.06)), poolAng, px, py), 10);
      }
    }
  }

  // Aqueduct line when site has aqueduct water feature (approaches uphill cleanly inside the built city)
  if (waterFeatures.includes('aqueduct')) {
    const aqAng = ctx.uphillAngleRad;
    waterLines.push({
      id: waterLineId++,
      kind: 'aqueduct',
      coords: encodeMeterPolyline([
        [cx + Math.cos(aqAng) * Math.max(95, baseRadiusM * 0.22), cy + Math.sin(aqAng) * Math.max(95, baseRadiusM * 0.22)],
        [cx + Math.cos(aqAng) * baseRadiusM * 0.70, cy + Math.sin(aqAng) * baseRadiusM * 0.70],
      ]),
      widthMeters: 4.5,
      minZoom: 12,
    });
  }

  return { walls, fortNodes, waterAreas, waterLines, wallRadii, waterAreaRings };
}
