import {
  distSqPointToInteriorEdges,
  distSqPointToSegment,
  type LocalWaterPoly,
  pointInFlatPoly,
  segSegDistSq,
  segmentNearRingEdges,
} from './local-poly-geom.js';


export type { LocalWaterPoly };

export interface CityLocalWaterIndex {
  readonly isEmpty: boolean;
  readonly hasLocalOcean: boolean;
  readonly clipR: number;
  readonly landPolys: readonly LocalWaterPoly[];
  readonly lakePolys: readonly LocalWaterPoly[];
  /** Flat `[ax, ay, bx, by, ...]` array of all non-clip shoreline edges (ocean + lakes) for fast chord rejection. */
  readonly shoreEdges: Float64Array;
  readonly shoreMinX: number;
  readonly shoreMinY: number;
  readonly shoreMaxX: number;
  readonly shoreMaxY: number;
  readonly quayPolys: readonly LocalWaterPoly[];
  readonly plazaPolys: readonly LocalWaterPoly[];
  readonly stationOutline: LocalWaterPoly | null;
}

export function classifyPointInPoly(poly: LocalWaterPoly, xM: number, yM: number, padM: number, clipR: number = 0): boolean {
  if (xM < poly.minX - padM || xM > poly.maxX + padM || yM < poly.minY - padM || yM > poly.maxY + padM) return false;
  if (pointInFlatPoly(xM, yM, poly.outer)) {
    for (let hi = 0; hi < poly.holes.length; hi++) {
      const h = poly.holes[hi]!;
      if (pointInFlatPoly(xM, yM, h)) {
        return padM > 0 && distSqPointToInteriorEdges(xM, yM, h, clipR) < padM * padM;
      }
    }
    return true;
  }
  return padM > 0 && distSqPointToInteriorEdges(xM, yM, poly.outer, clipR) < padM * padM;
}

export function classifyPointInOceanOrLake(water: CityLocalWaterIndex, xM: number, yM: number, padM: number): boolean {
  if (water.hasLocalOcean) {
    let onLand = false;
    for (let i = 0; i < water.landPolys.length; i++) {
      const lp = water.landPolys[i]!;
      if (xM < lp.minX || xM > lp.maxX || yM < lp.minY || yM > lp.maxY) continue;
      if (!pointInFlatPoly(xM, yM, lp.outer)) continue;
      let inHole = false;
      for (let hi = 0; hi < lp.holes.length; hi++) {
        if (pointInFlatPoly(xM, yM, lp.holes[hi]!)) {
          inHole = true;
          break;
        }
      }
      if (!inHole) {
        onLand = true;
        break;
      }
    }
    if (!onLand) return true;
  }
  for (let i = 0; i < water.lakePolys.length; i++) {
    if (classifyPointInPoly(water.lakePolys[i]!, xM, yM, 0, water.clipR)) return true;
  }
  if (padM > 0 && water.shoreEdges.length > 0) {
    if (
      xM >= water.shoreMinX - padM &&
      xM <= water.shoreMaxX + padM &&
      yM >= water.shoreMinY - padM &&
      yM <= water.shoreMaxY + padM
    ) {
      const pad2 = padM * padM;
      const e = water.shoreEdges;
      for (let i = 0; i < e.length; i += 4) {
        if (distSqPointToSegment(xM, yM, e[i]!, e[i + 1]!, e[i + 2]!, e[i + 3]!) < pad2) return true;
      }
    }
  }
  return false;
}

export function segmentHitsOceanOrLake(
  water: CityLocalWaterIndex,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  padM: number,
): boolean {
  const sMinX = (ax < bx ? ax : bx) - padM;
  const sMaxX = (ax > bx ? ax : bx) + padM;
  const sMinY = (ay < by ? ay : by) - padM;
  const sMaxY = (ay > by ? ay : by) + padM;
  const e = water.shoreEdges;
  if (e.length > 0 && water.shoreMaxX >= sMinX && water.shoreMinX <= sMaxX && water.shoreMaxY >= sMinY && water.shoreMinY <= sMaxY) {
    const pad2 = padM * padM;
    for (let i = 0; i < e.length; i += 4) {
      const ex0 = e[i]!;
      const ey0 = e[i + 1]!;
      const ex1 = e[i + 2]!;
      const ey1 = e[i + 3]!;
      if ((ex0 > ex1 ? ex0 : ex1) < sMinX || (ex0 < ex1 ? ex0 : ex1) > sMaxX) continue;
      if ((ey0 > ey1 ? ey0 : ey1) < sMinY || (ey0 < ey1 ? ey0 : ey1) > sMaxY) continue;
      const d2 = segSegDistSq(ax, ay, bx, by, ex0, ey0, ex1, ey1);
      if (padM > 0 ? d2 < pad2 : d2 <= 1e-12) return true;
    }
  }
  return classifyPointInOceanOrLake(water, bx, by, padM);
}

export function classifyPointInPolyList(polys: readonly LocalWaterPoly[], xM: number, yM: number, padM: number): boolean {
  for (let i = 0; i < polys.length; i++) {
    if (classifyPointInPoly(polys[i]!, xM, yM, padM)) return true;
  }
  return false;
}

export function segmentHitsPolyList(
  polys: readonly LocalWaterPoly[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
  padM: number,
): boolean {
  for (let i = 0; i < polys.length; i++) {
    const p = polys[i]!;
    if (classifyPointInPoly(p, bx, by, padM)) return true;
    if (segmentNearRingEdges(ax, ay, bx, by, p.outer, padM, 0)) return true;
  }
  return false;
}
