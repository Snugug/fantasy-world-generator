import type { River } from './ontology/river.js';

export interface RiverWidthOptions {
  /** World map width in km (default 3200 km). */
  mapWidthKm?: number;
}

export const MIN_RIVER_WIDTH_METERS = 6;
export const MAX_FLUVIAL_RIVER_WIDTH_METERS = 420;

/**
 * Calibrated Moody & Troutman (2002) hydraulic geometry (W = 7.2 * sqrt(Q_mean), Q_mean = discharge * 3.35 * areaFactor).
 * Single source of truth shared across core, tiles, renderer fallback, and Rust worldgen.
 */
export function computeRiverWidthMeters(discharge: number, options?: RiverWidthOptions): number {
  const mapWidthKm = options?.mapWidthKm ?? 3200;
  const rawArea = (mapWidthKm / 3200) ** 2;
  const areaFactor = Math.max(0.25, Math.min(2.25, Number.isFinite(rawArea) ? rawArea : 1));
  const qMeanM3s = Math.max(0.05, Number.isFinite(discharge) ? discharge : 0.05) * 3.35 * areaFactor;
  const rawWidthM = 7.2 * Math.sqrt(qMeanM3s);
  return Math.max(MIN_RIVER_WIDTH_METERS, Math.min(MAX_FLUVIAL_RIVER_WIDTH_METERS, rawWidthM));
}

/** Bankfull half-width in meters for `discharge`. */
export function computeRiverHalfWidthM(discharge: number, options?: RiverWidthOptions): number {
  return computeRiverWidthMeters(discharge, options) * 0.5;
}

/** Reads physical width at `vertexIdx`, falling back to `computeRiverWidthMeters`. */
export function getRiverVertexWidthMeters(
  river: Pick<River, 'dischargeAtVertex' | 'widthMetersAtVertex'>,
  vertexIdx: number,
  options?: RiverWidthOptions,
): number {
  const wArr = river.widthMetersAtVertex;
  if (wArr && vertexIdx >= 0 && vertexIdx < wArr.length) {
    const w = wArr[vertexIdx]!;
    if (Number.isFinite(w) && w > 0) return w;
  }
  const q = river.dischargeAtVertex[Math.max(0, Math.min(river.dischargeAtVertex.length - 1, vertexIdx))] ?? 0.6;
  return computeRiverWidthMeters(q, options);
}

/** Peak physical bankfull width along `river` (excluding estuary mouth widening if desired, or overall peak). */
export function getRiverPeakWidthMeters(
  river: Pick<River, 'dischargeAtVertex' | 'widthMetersAtVertex'>,
  options?: RiverWidthOptions,
): number {
  const wArr = river.widthMetersAtVertex;
  if (wArr && wArr.length > 0) {
    let peak = 0;
    for (let i = 0; i < wArr.length; i++) {
      const w = wArr[i]!;
      if (Number.isFinite(w) && w > peak) peak = w;
    }
    if (peak > 0) return peak;
  }
  let maxQ = 0.05;
  for (let i = 0; i < river.dischargeAtVertex.length; i++) {
    const q = river.dischargeAtVertex[i]!;
    if (Number.isFinite(q) && q > maxQ) maxQ = q;
  }
  return computeRiverWidthMeters(maxQ, options);
}
