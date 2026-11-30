import {
  buildOrganicVoronoiCells,
  clipPolygonHalfPlane,
  insetConvexPoly,
  polygonStats,
  resolveParcelProduce,
  splitPolyAgainstCorridorSegment,
  type VoronoiParcelSeed,
} from '../city/cadastral-fields.js';
import {
  ensureClosedUniqueRing,
  ensureWinding,
  insetPoly,
  lShapePoly,
  type Pt,
  rectPoly,
  regularPoly,
  uShapePoly,
} from '../city/geom-helpers.js';
import { toWorld } from './fence-material-for-style.js';
import type { RuralSiteGeometryPushGround } from './push-ground.js';
import type { SynthesizeRuralSiteGeometryArgs } from './synthesize-rural-site-geometry-args.js';
import { type CityBuildingKind, type CityGroundKind, encodeMeterRing, ruralSiteTypeLabel, type TradeGood } from '@fantasy-maps/core';

/**
 * Part of `synthesizeRuralSiteGeometry`: `pushBuilding`, `siteTypeLabel`, `primaryGood`, `polyPerimeterLocal`, `pushParcel`, `buildEstateVoronoi`.
 */
export function ruralSiteGeometryBuildEstateVoronoi(args: SynthesizeRuralSiteGeometryArgs, pushGroundPart: RuralSiteGeometryPushGround) {
  const { site } = args;
  const {
    ang, bId, biome, buildings, cosA, isOnLandmass, isPolyDry, precip, pushEnclosure, pushGround, rng, sinA, siteCorridors, styleIdx,
    tempC, wardId,
  } = pushGroundPart;
  const pushBuilding = (
    lx: number,
    ly: number,
    w: number,
    d: number,
    kind: CityBuildingKind,
    shape: 'rect' | 'l' | 'u' | 'round' | 'oct' | 'courtyard' = 'rect',
    heightClass: 1 | 2 | 3 = 2,
    roofTone = 0,
    rotOffset = 0,
  ): void => {
    const [cx, cy] = toWorld(lx, ly, cosA, sinA);
    if (Math.hypot(cx, cy) > 55 && !isOnLandmass(cx, cy)) return;
    const bAng = ang + rotOffset;
    let outer: Pt[];
    let hole: Pt[] | undefined;
    if (shape === 'round') {
      outer = regularPoly(12, Math.max(w, d) * 0.5, bAng, cx, cy);
    } else if (shape === 'oct') {
      outer = regularPoly(8, Math.max(w, d) * 0.5, bAng, cx, cy);
    } else if (shape === 'l') {
      outer = lShapePoly(w, d, 0.5, 0.5, bAng, cx, cy);
    } else if (shape === 'u') {
      outer = uShapePoly(w, d, 0.3, 0.34, bAng, cx, cy);
    } else if (shape === 'courtyard') {
      outer = rectPoly(w, d, bAng, cx, cy);
      hole = insetPoly(outer, 0.45, [cx, cy]);
    } else {
      outer = rectPoly(w, d, bAng, cx, cy);
    }
    const clean = ensureClosedUniqueRing(outer, 4);
    if (!clean) return;
    const cleanHole = hole ? ensureClosedUniqueRing(hole, 2) : null;
    buildings.push({
      id: bId.now++,
      wardId,
      kind,
      ring: encodeMeterRing(clean),
      holes: cleanHole ? [encodeMeterRing(ensureWinding(cleanHole, false))] : undefined,
      roofTone: roofTone & 3,
      heightClass,
      minZoom: 10,
      styleIndex: styleIdx,
    });
  };
  const siteTypeLabel = ruralSiteTypeLabel(site);
  const primaryGood: TradeGood | undefined = site.goods[0];
  const polyPerimeterLocal = (poly: ReadonlyArray<Pt>): number => {
    let p = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      p += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return p;
  };
  const pushParcel = (
    lx: number,
    ly: number,
    w: number,
    d: number,
    kind: CityGroundKind,
    tone: number,
    enclosed = false,
    rotOffset = 0,
    detailLabel?: string,
    produceGood?: TradeGood,
    parcelForm?: string,
  ): void => {
    const [cx, cy] = toWorld(lx, ly, cosA, sinA);
    const poly = rectPoly(w, d, ang + rotOffset, cx, cy);
    const distFromCenter = Math.hypot(cx, cy);
    if (distFromCenter > 75 ? !isPolyDry(poly, true) : distFromCenter > 25 && !isPolyDry(poly, false)) return;
    const resolved =
      detailLabel !== undefined
        ? { label: detailLabel, good: produceGood ?? primaryGood, form: parcelForm ?? siteTypeLabel }
        : kind === 'field' || kind === 'orchard' || kind === 'pasture' || kind === 'paddy' || kind === 'terrace' || kind === 'garden'
          ? resolveParcelProduce(kind, site.regime, site.style, biome, tempC, precip, rng.next())
          : { label: `${site.specialty} ${siteTypeLabel}`, good: primaryGood, form: siteTypeLabel };
    pushGround(poly, kind, tone, 9, resolved.label, resolved.good, resolved.form);
    if (enclosed) pushEnclosure(poly, 1.3, 12);
  };
  /** Builds a contiguous organic Voronoi patchwork of fields/orchards/pastures around the central yard. */
  const buildEstateVoronoi = (
    yardHalfR: number,
    outerR: number,
    laneStart: Pt,
    laneEnd: Pt,
    insetM = 2.5,
  ): Pt[][] => {
    const seeds: VoronoiParcelSeed[] = [];
    const ph1 = rng.range(0, Math.PI * 2);
    const ph2 = rng.range(0, Math.PI * 2);
    const outerAt = (a: number) => outerR * (1 + 0.18 * Math.sin(2 * a + ph1) + 0.12 * Math.cos(3 * a + ph2));
    // Inner guard around central compound
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      seeds.push({ x: Math.cos(a) * (yardHalfR * 0.6), y: Math.sin(a) * (yardHalfR * 0.6), ringFrac: -0.2, isGuard: true });
    }
    // Two organic rings of contiguous estate parcels
    const ringCounts = [7, 11];
    for (let rIdx = 0; rIdx < ringCounts.length; rIdx++) {
      const cnt = ringCounts[rIdx]!;
      const frac = rIdx === 0 ? 0.34 : 0.78;
      for (let i = 0; i < cnt; i++) {
        const a = ang + (i / cnt) * Math.PI * 2 + rng.range(-0.22 / cnt, 0.22 / cnt) * Math.PI * 2;
        const rad = yardHalfR + (outerAt(a) - yardHalfR) * (frac + rng.range(-0.08, 0.08));
        seeds.push({ x: Math.cos(a) * rad, y: Math.sin(a) * rad, ringFrac: frac, isGuard: false });
      }
    }
    // Outer guard ring for organic estate perimeter
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const rad = outerAt(a) + 55;
      seeds.push({ x: Math.cos(a) * rad, y: Math.sin(a) * rad, ringFrac: 1.2, isGuard: true });
    }
    const ext = outerR * 1.6;
    const cells = buildOrganicVoronoiCells(seeds, [-ext, -ext, ext, ext]);
    const allSegs: Array<[number, number, number, number, number]> = [
      [laneStart[0], laneStart[1], laneEnd[0], laneEnd[1], 6.5],
      ...siteCorridors,
    ];
    const out: Pt[][] = [];
    for (const { seed, poly: raw } of cells) {
      const a = Math.atan2(seed.y, seed.x);
      const base = clipPolygonHalfPlane(raw, Math.cos(a) * yardHalfR, Math.sin(a) * yardHalfR, Math.cos(a), Math.sin(a));
      if (base.length < 3) continue;
      let pieces: Pt[][] = [base];
      for (let si = 0; si < allSegs.length && pieces.length > 0; si++) {
        const seg = allSegs[si]!;
        const next: Pt[][] = [];
        for (let pi = 0; pi < pieces.length; pi++) {
          const parts = splitPolyAgainstCorridorSegment(pieces[pi]!, seg[0], seg[1], seg[2], seg[3], seg[4], 850);
          for (let k = 0; k < parts.length; k++) next.push(parts[k]!);
        }
        pieces = next;
      }
      for (let pi = 0; pi < pieces.length; pi++) {
        const poly = insetConvexPoly(pieces[pi]!, insetM);
        if (poly.length < 3) continue;
        const st = polygonStats(poly);
        if (st.area >= 1650 && st.area / Math.max(1, polyPerimeterLocal(poly)) >= 7.5 && isPolyDry(poly)) {
          out.push(poly);
        }
      }
    }
    return out;
  };
  return { buildEstateVoronoi, primaryGood, pushBuilding, pushParcel, siteTypeLabel };
}

export type RuralSiteGeometryBuildEstateVoronoi = ReturnType<typeof ruralSiteGeometryBuildEstateVoronoi>;
