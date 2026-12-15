import { degToRad, type TileCoord, tileXYToBounds } from '@fantasy-maps/core';
import type { VtLikeFeature } from '../polygon-buffer.js';
import { lineClipMargin, type Pt2 } from './clip-polygon-to-rect.js';
import type { MacroTransitSource } from './clip-polyline-outside-convex.js';
import { clipPolylineToRectWithDistances } from './clip-polyline-to-rect.js';
import { STATION_THROUGH_SCALAR_B } from './split-at-throat.js';
import { RAIL_BRIDGE_SCALAR_B } from './tag-warped-rail-bridges.js';
import { SINGLE_TRACK_BRIDGE_SCALAR_B, SINGLE_TRACK_RAIL_SCALAR_B } from '../world-geojson/group-rings-into-polygons.js';

/**
 * Common physical phase wrap period (meters) shared by rail sleepers (1.62 m x 40) and physical
 * goods-service wagons (6.48 m x 10). Wrapping cumulative physical arc-length modulo this constant
 * at street zooms keeps float32 `a_uv.x` small (< 10k tile units, ~0.0001 px ULP) while staying
 * bit-consistent across adjacent tiles and zooms with zero latitude-pan drift.
 */
export const RAIL_PHASE_WRAP_METERS = 64.8;

/**
 * Minimum `tileUnitsPerMeter` at which rail sleepers (1.62 m) and goods wagons (6.48 m) are
 * guaranteed to sit in their physical-meter regime (`>= 4.5 px` / `>= 7.0 px` at `coord.z`).
 */
const PHYSICAL_WRAP_MIN_TU_PER_M = 22.5;

export interface MacroLineClipBounds {
  clipMin: number;
  clipMax: number;
  tileUnitsPerMeter: number;
}

export function macroLineClipMargin(
  coord: TileCoord,
  planetRadiusMeters: number,
  source: MacroTransitSource,
): MacroLineClipBounds {
  const bounds = tileXYToBounds(coord);
  const midLat = (bounds.minLat + bounds.maxLat) * 0.5;
  const cosMid = Math.max(0.05, Math.cos(degToRad(midLat)));
  const tileUnitsPerMeter = (4096 * 2 ** coord.z) / (2 * Math.PI * planetRadiusMeters * cosMid);
  const maxHalfM =
    source === 'routes' ? 9 : source === 'rails' || source === 'rail-services' ? 7 : 0;
  const pad = lineClipMargin(tileUnitsPerMeter, maxHalfM);
  return { clipMin: -pad, clipMax: 4096 + pad, tileUnitsPerMeter };
}

export interface ClippedPhaseBundle {
  geometry: Pt2[][];
  runStartDists: number[];
}

export interface PhysicalPhaseWrapOptions {
  coord: TileCoord;
  planetRadiusMeters: number;
  tileUnitsPerMeter: number;
  wrapPeriodMeters: number;
}

function groundMetersAlongToDist(
  pts: ReadonlyArray<Pt2>,
  targetTileDist: number,
  coord: TileCoord,
  planetRadiusMeters: number,
): number {
  const tileScale = 2 ** coord.z;
  const metersPerTileUnitEq = (2 * Math.PI * planetRadiusMeters) / (4096 * tileScale);
  let cumTu = 0;
  let cumMeters = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const segTu = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (segTu <= 1e-12) continue;
    const midY = 0.5 * (a[1] + b[1]);
    const ny = (coord.y + midY / 4096) / tileScale;
    const cosLat = 1 / Math.cosh(Math.PI * (1 - 2 * ny));
    const segMeters = segTu * metersPerTileUnitEq * cosLat;
    if (cumTu + segTu >= targetTileDist) {
      const frac = Math.max(0, Math.min(1, (targetTileDist - cumTu) / segTu));
      return cumMeters + frac * segMeters;
    }
    cumTu += segTu;
    cumMeters += segMeters;
  }
  return cumMeters;
}

/**
 * Clips polylines to `[clipMin, clipMax]` while preserving continuous arc-length offsets
 * (`runStartDists`) across tile boundaries. When `wrapOpts` is provided and the tile is in the
 * physical-meter regime, wraps `startDist` in float64 ground meters so long routes keep sub-pixel
 * float32 precision at z18..z20.
 */
export function clipRunsToTileWithPhase(
  runs: ReadonlyArray<ReadonlyArray<Pt2>>,
  clipMin: number,
  clipMax: number,
  wrapOpts?: PhysicalPhaseWrapOptions,
): ClippedPhaseBundle {
  const geometry: Pt2[][] = [];
  const runStartDists: number[] = [];
  const useWrap =
    wrapOpts !== undefined &&
    wrapOpts.wrapPeriodMeters > 0 &&
    wrapOpts.tileUnitsPerMeter >= PHYSICAL_WRAP_MIN_TU_PER_M;

  for (let ri = 0; ri < runs.length; ri++) {
    const run = runs[ri]!;
    const clipped = clipPolylineToRectWithDistances(run, clipMin, clipMin, clipMax, clipMax);
    for (let ci = 0; ci < clipped.length; ci++) {
      const piece = clipped[ci]!;
      geometry.push(piece.pts);
      if (useWrap && piece.startDist > 0) {
        const startM = groundMetersAlongToDist(
          run,
          piece.startDist,
          wrapOpts.coord,
          wrapOpts.planetRadiusMeters,
        );
        const wrappedM = startM % wrapOpts.wrapPeriodMeters;
        runStartDists.push(wrappedM * wrapOpts.tileUnitsPerMeter);
      } else {
        runStartDists.push(piece.startDist);
      }
    }
  }
  return { geometry, runStartDists };
}

/** Clips plain, bridge, and station-through macro runs with continuous phase and pushes them onto `out`. */
export function emitClippedMacroRuns(
  out: VtLikeFeature[],
  featureId: number,
  tags: Record<string, unknown>,
  source: MacroTransitSource,
  plainRuns: ReadonlyArray<ReadonlyArray<Pt2>>,
  bridgeRuns: ReadonlyArray<ReadonlyArray<Pt2>>,
  throughRuns: ReadonlyArray<ReadonlyArray<Pt2>>,
  clipMin: number,
  clipMax: number,
  phaseWrap?: PhysicalPhaseWrapOptions,
): void {
  const clippedPlain = clipRunsToTileWithPhase(plainRuns, clipMin, clipMax, phaseWrap);
  if (clippedPlain.geometry.length > 0) {
    out.push({
      id: featureId,
      type: 2,
      tags: { ...tags, runStartDists: clippedPlain.runStartDists },
      geometry: clippedPlain.geometry,
    });
  }
  if (bridgeRuns.length > 0) {
    const clippedBridges = clipRunsToTileWithPhase(bridgeRuns, clipMin, clipMax, phaseWrap);
    if (clippedBridges.geometry.length > 0) {
      const isSingleTrack =
        Number(tags.scalarB ?? 0) === SINGLE_TRACK_RAIL_SCALAR_B || Number(tags.singleTrack ?? 0) === 1;
      out.push({
        id: featureId,
        type: 2,
        tags: {
          ...tags,
          scalarB: isSingleTrack ? SINGLE_TRACK_BRIDGE_SCALAR_B : RAIL_BRIDGE_SCALAR_B,
          bridge: 1,
          runStartDists: clippedBridges.runStartDists,
        },
        geometry: clippedBridges.geometry,
      });
    }
  }
  if (throughRuns.length > 0) {
    const clippedThrough = clipRunsToTileWithPhase(throughRuns, clipMin, clipMax, phaseWrap);
    if (clippedThrough.geometry.length > 0) {
      out.push({
        id: featureId,
        type: 2,
        // A service keeps its slot (line-buffer.ts codes it with the fade); bare track is marked by scalarB.
        tags:
          source === 'rail-services'
            ? { ...tags, stationThrough: 1, runStartDists: clippedThrough.runStartDists }
            : { ...tags, scalarB: STATION_THROUGH_SCALAR_B, stationThrough: 1, runStartDists: clippedThrough.runStartDists },
        geometry: clippedThrough.geometry,
      });
    }
  }
}
