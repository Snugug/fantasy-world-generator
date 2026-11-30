import { insetConvexPoly, pointInPoly, polygonStats } from '../city/cadastral-fields.js';
import { distPointToSegmentSq, rectPoly, regularPoly } from '../city/geom-helpers.js';
import type { RuralSiteGeometryBuildEstateVoronoi } from './build-estate-voronoi.js';
import { toWorld } from './fence-material-for-style.js';
import type { RuralSiteGeometryPushGround } from './push-ground.js';
import type { SynthesizeRuralSiteGeometryArgs } from './synthesize-rural-site-geometry-args.js';
import { encodeMeterPolyline } from '@fantasy-maps/core';

/** Part of `synthesizeRuralSiteGeometry`: the case orchard estate */
export function ruralSiteGeometryOrchardEstate(
  args: SynthesizeRuralSiteGeometryArgs, pushGroundPart: RuralSiteGeometryPushGround,
  buildEstateVoronoiPart: RuralSiteGeometryBuildEstateVoronoi,
): void {
  const { site } = args;
  const { R, ang, cosA, fenceMat, pushGround, pushLane, rng, sinA, styleIdx, wallId, walls } = pushGroundPart;
  const { buildEstateVoronoi, primaryGood, pushBuilding, pushParcel, siteTypeLabel } = buildEstateVoronoiPart;
  const laneA = toWorld(-R * 1.12, 0, cosA, sinA);
  const laneB = toWorld(R * 1.12, 0, cosA, sinA);
  pushLane([laneA, laneB], 3.2, 11);
  const cells = buildEstateVoronoi(40, R * 1.05, laneA, laneB, 0.35);
  // Estate crop & trellis style strictly match site.specialty (never mismatched!)
  const spLower = site.specialty.toLowerCase();
  const estateIsTrellis = spLower.includes('wine') || spLower.includes('grape') || spLower.includes('tea');
  const estateLabel = spLower.includes('wine') || spLower.includes('grape')
    ? 'Wine Vineyard'
    : spLower.includes('olive')
      ? 'Olive Grove'
      : spLower.includes('tea')
        ? 'Tea Plantation'
        : spLower.includes('silk') || spLower.includes('mulberry')
          ? 'Mulberry Grove'
          : spLower.includes('apple') || spLower.includes('cider')
            ? 'Apple Orchard'
            : spLower.includes('date')
              ? 'Date Palm Grove'
              : spLower.includes('pomegranate')
                ? 'Pomegranate Grove'
                : spLower.includes('pepper')
                  ? 'Pepper Grove'
                  : spLower.includes('cacao')
                    ? 'Cacao Grove'
                    : spLower.includes('citrus')
                      ? 'Citrus Orchard'
                      : `${site.specialty} Orchard`;
  const estateProd = {
    label: estateLabel,
    form: siteTypeLabel,
    good: primaryGood ?? 'fruit',
    isTrellis: estateIsTrellis,
  };
  const solarAxis =
    site.regime === 'hillside-terrace' ? ang : Math.PI * 0.5 + rng.range(-0.12, 0.12);
  const cosS = Math.cos(solarAxis);
  const sinS = Math.sin(solarAxis);
  cells.forEach((poly) => {
    pushGround(poly, 'orchard', 0, 9, estateProd.label, estateProd.good, estateProd.form);
    // Only draw perimeter fence along exterior edges (never windbreaks cutting through the contiguous grove!)
    for (let ei = 0; ei < poly.length; ei++) {
      const ea = poly[ei]!;
      const eb = poly[(ei + 1) % poly.length]!;
      const mx = (ea[0] + eb[0]) * 0.5;
      const my = (ea[1] + eb[1]) * 0.5;
      let shared = false;
      for (const other of cells) {
        if (other === poly) continue;
        for (let k = 0; k < other.length; k++) {
          const oc = other[k]!;
          const od = other[(k + 1) % other.length]!;
          if (distPointToSegmentSq(mx, my, oc[0], oc[1], od[0], od[1]) < 49) {
            shared = true;
            break;
          }
        }
        if (shared) break;
      }
      if (!shared) {
        walls.push({
          id: wallId.now++,
          coords: encodeMeterPolyline([ea, eb]),
          material: fenceMat,
          thicknessMeters: 1.05,
          enclosureRank: 0,
          minZoom: 7,
          styleIndex: styleIdx,
        });
      }
    }

    const canopyInset = insetConvexPoly(poly, estateProd.isTrellis ? 2.8 : 3.2);
    if (canopyInset.length < 3) return;
    const cStats = polygonStats(canopyInset);
    if (estateProd.isTrellis) {
      const localPts: Array<[number, number]> = canopyInset.map((p) => {
        const dx = p[0] - cStats.cx;
        const dy = p[1] - cStats.cy;
        return [dx * cosS + dy * sinS, -dx * sinS + dy * cosS];
      });
      let minV = Infinity;
      let maxV = -Infinity;
      for (const lp of localPts) {
        if (lp[1] < minV) minV = lp[1];
        if (lp[1] > maxV) maxV = lp[1];
      }
      const spanV = maxV - minV;
      if (spanV < 5) return;
      const rowStep = Math.max(6.8, Math.min(9.2, spanV / 14));
      for (let v = minV + rowStep * 0.5; v <= maxV - rowStep * 0.35; v += rowStep) {
        let uMin = Infinity;
        let uMax = -Infinity;
        for (let i = 0; i < localPts.length; i++) {
          const p0 = localPts[i]!;
          const p1 = localPts[(i + 1) % localPts.length]!;
          if ((p0[1] <= v && p1[1] >= v) || (p1[1] <= v && p0[1] >= v)) {
            const dy = p1[1] - p0[1];
            if (Math.abs(dy) < 1e-6) {
              uMin = Math.min(uMin, p0[0], p1[0]);
              uMax = Math.max(uMax, p0[0], p1[0]);
            } else {
              const u = p0[0] + ((v - p0[1]) / dy) * (p1[0] - p0[0]);
              if (u < uMin) uMin = u;
              if (u > uMax) uMax = u;
            }
          }
        }
        const rowLen = uMax - uMin - 1.6;
        if (rowLen >= 5.5) {
          const uMid = (uMin + uMax) * 0.5;
          const wx = cStats.cx + uMid * cosS - v * sinS;
          const wy = cStats.cy + uMid * sinS + v * cosS;
          pushGround(rectPoly(rowLen, 3.1, solarAxis, wx, wy), 'canopy-zone', 3, 11);
        }
      }
    } else {
      const step = Math.max(9.0, Math.min(13.5, Math.sqrt(cStats.area / 145)));
      const treeR = Math.max(3.6, Math.min(5.0, step * 0.42));
      let minU = Infinity;
      let maxU = -Infinity;
      let minV = Infinity;
      let maxV = -Infinity;
      for (const p of canopyInset) {
        const dx = p[0] - cStats.cx;
        const dy = p[1] - cStats.cy;
        const u = dx * cosS + dy * sinS;
        const v = -dx * sinS + dy * cosS;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      for (let ly = minV + step * 0.45; ly <= maxV - step * 0.3; ly += step) {
        for (let lx = minU + step * 0.45; lx <= maxU - step * 0.3; lx += step) {
          const tx = cStats.cx + lx * cosS - ly * sinS;
          const ty = cStats.cy + lx * sinS + ly * cosS;
          if (pointInPoly(tx, ty, canopyInset)) {
            pushGround(regularPoly(6, treeR, solarAxis, tx, ty), 'canopy-zone', 3, 11);
          }
        }
      }
    }
  });
  // Estate house, fruit/wine/oil press-house, drying barn
  pushParcel(0, 0, 56, 38, 'plaza', 0, true, 0, 'Press Court', primaryGood, 'Press court');
  pushBuilding(-14, 2, 20, 14, 'residential', 'courtyard', 2, 0);
  pushBuilding(14, 4, 22, 13, 'brewery', 'rect', 2, 1);
  pushBuilding(12, -11, 16, 10, 'barn', 'rect', 1, 2);
}
