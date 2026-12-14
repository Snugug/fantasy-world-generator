import { type GeoBounds, lonLatToMercatorNormalized } from '../geo.js';
import type { Volcano } from '../tectonics.js';
import { getFormatLandscapeRatio, type LandmassTemplate, type MapFormatId } from '../world-state/compute-world-bounds.js';
import type { WorldState } from '../world-state/create-default-generation-params.js';
import { getDefaultMapWidthKmForTemplate } from '../world-state/template-map-width.js';
import { sampleVolcanoSpecCanonical, type VolcanoReliefSpec } from './volcanic-relief-profiles.js';
import { buildVolcanoReliefSpec, unrotateVolcanoUvCw } from './volcanic-relief-spec.js';

export type { VolcanoReliefSpec } from './volcanic-relief-profiles.js';
export { sampleVolcanoSpecCanonical } from './volcanic-relief-profiles.js';

/** Precomputed per-world volcanic relief field (canonical sheet projection + culled volcano specs). */
export interface VolcanoReliefField {
  readonly aspectRatio: number;
  readonly rot: 0 | 1 | 2 | 3;
  readonly nxMin: number;
  readonly nySouth: number;
  readonly invSpanNx: number;
  readonly invSpanNy: number;
  readonly specs: readonly VolcanoReliefSpec[];
  readonly unionMinX: number;
  readonly unionMaxX: number;
  readonly unionMinY: number;
  readonly unionMaxY: number;
}

/** Builds a precomputed volcanic relief field from a world's metadata, mesh, and volcano list. */
export function buildVolcanoReliefFieldFromParts(
  volcanoes: readonly Volcano[],
  worldSeed: number,
  template: LandmassTemplate,
  formatId: MapFormatId,
  rot: 0 | 1 | 2 | 3,
  bounds: GeoBounds,
  canonicalCellU?: ArrayLike<number>,
  canonicalCellV?: ArrayLike<number>,
): VolcanoReliefField {
  const aspectRatio = getFormatLandscapeRatio(formatId);
  const templateHeightKm = getDefaultMapWidthKmForTemplate(template) / aspectRatio;
  const [nxMin, nySouth] = lonLatToMercatorNormalized(bounds.minLon, bounds.minLat);
  const [nxMax, nyNorth] = lonLatToMercatorNormalized(bounds.maxLon, bounds.maxLat);
  const spanNx = nxMax - nxMin;
  const spanNy = nyNorth - nySouth;
  const invSpanNx = Math.abs(spanNx) > 1e-12 ? 1 / spanNx : 0;
  const invSpanNy = Math.abs(spanNy) > 1e-12 ? 1 / spanNy : 0;

  const specs: VolcanoReliefSpec[] = [];
  let unionMinX = Infinity;
  let unionMaxX = -Infinity;
  let unionMinY = Infinity;
  let unionMaxY = -Infinity;

  for (let i = 0; i < volcanoes.length; i++) {
    const v = volcanoes[i]!;
    let cu: number;
    let cv: number;
    if (canonicalCellU && canonicalCellV && v.cellId >= 0 && v.cellId < canonicalCellU.length) {
      cu = canonicalCellU[v.cellId]!;
      cv = canonicalCellV[v.cellId]!;
    } else {
      const [nx, ny] = lonLatToMercatorNormalized(v.lon, v.lat);
      const su = (nx - nxMin) * invSpanNx;
      const sv = (ny - nySouth) * invSpanNy;
      [cu, cv] = unrotateVolcanoUvCw(su, sv, rot);
    }
    const cx = cu * aspectRatio;
    const cy = cv;
    const spec = buildVolcanoReliefSpec(
      v,
      cx,
      cy,
      worldSeed,
      aspectRatio,
      templateHeightKm,
      rot,
      nxMin,
      nySouth,
      spanNx,
      spanNy,
    );
    specs.push(spec);
    if (cx - spec.outerRadius < unionMinX) unionMinX = cx - spec.outerRadius;
    if (cx + spec.outerRadius > unionMaxX) unionMaxX = cx + spec.outerRadius;
    if (cy - spec.outerRadius < unionMinY) unionMinY = cy - spec.outerRadius;
    if (cy + spec.outerRadius > unionMaxY) unionMaxY = cy + spec.outerRadius;
  }

  return {
    aspectRatio,
    rot,
    nxMin,
    nySouth,
    invSpanNx,
    invSpanNy,
    specs,
    unionMinX,
    unionMaxX,
    unionMinY,
    unionMaxY,
  };
}

/** Builds a precomputed volcanic relief field for `state`. */
export function buildVolcanoReliefField(state: WorldState): VolcanoReliefField {
  const { meta, mesh, volcanoes } = state;
  const formatId = meta.params.formatId ?? '16:9';
  const rawRot = meta.params.rotationQuarterTurns ?? (meta.params.orientation === 'portrait' ? 1 : 0);
  const rot = (((rawRot % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  return buildVolcanoReliefFieldFromParts(
    volcanoes ?? [],
    meta.worldSeed,
    meta.params.template,
    formatId,
    rot,
    meta.bounds,
    mesh.canonicalCellU,
    mesh.canonicalCellV,
  );
}

/** Evaluates total volcanic elevation offset (meters, >= 0) at canonical isotropic coordinates (cx, cy). */
export function evaluateVolcanicReliefAtCanonical(field: VolcanoReliefField, cx: number, cy: number): number {
  const specs = field.specs;
  if (specs.length === 0) return 0;
  if (cx < field.unionMinX || cx > field.unionMaxX || cy < field.unionMinY || cy > field.unionMaxY) return 0;
  let total = 0;
  for (let i = 0; i < specs.length; i++) {
    total += sampleVolcanoSpecCanonical(specs[i]!, cx, cy);
  }
  return total;
}

/** Returns the subset of volcano specs whose lon/lat bounding boxes overlap the query box. */
export function filterVolcanoSpecsForBox(
  field: VolcanoReliefField,
  minLon: number,
  maxLon: number,
  minLat: number,
  maxLat: number,
): VolcanoReliefSpec[] {
  const specs = field.specs;
  if (specs.length === 0) return [];
  const out: VolcanoReliefSpec[] = [];
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i]!;
    if (s.maxLon >= minLon && s.minLon <= maxLon && s.maxLat >= minLat && s.minLat <= maxLat) {
      out.push(s);
    }
  }
  return out;
}

/** Evaluates volcanic elevation offset (meters, >= 0) for a pre-filtered spec list at (lon, lat). */
export function evaluateVolcanicReliefSpecsAtLonLat(
  field: VolcanoReliefField,
  specs: readonly VolcanoReliefSpec[],
  lon: number,
  lat: number,
): number {
  if (specs.length === 0) return 0;
  const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
  const su = (nx - field.nxMin) * field.invSpanNx;
  const sv = (ny - field.nySouth) * field.invSpanNy;
  const [cu, cv] = unrotateVolcanoUvCw(su, sv, field.rot);
  const cx = cu * field.aspectRatio;
  let total = 0;
  for (let i = 0; i < specs.length; i++) {
    total += sampleVolcanoSpecCanonical(specs[i]!, cx, cv);
  }
  return total;
}

/** Evaluates total volcanic elevation offset (meters, >= 0) at (lon, lat). */
export function evaluateVolcanicReliefAtLonLat(field: VolcanoReliefField, lon: number, lat: number): number {
  const specs = field.specs;
  if (specs.length === 0) return 0;
  let any = false;
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i]!;
    if (lon >= s.minLon && lon <= s.maxLon && lat >= s.minLat && lat <= s.maxLat) {
      any = true;
      break;
    }
  }
  if (!any) return 0;
  const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
  const su = (nx - field.nxMin) * field.invSpanNx;
  const sv = (ny - field.nySouth) * field.invSpanNy;
  const [cu, cv] = unrotateVolcanoUvCw(su, sv, field.rot);
  const cx = cu * field.aspectRatio;
  let total = 0;
  for (let i = 0; i < specs.length; i++) {
    total += sampleVolcanoSpecCanonical(specs[i]!, cx, cv);
  }
  return total;
}
