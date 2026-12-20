import {
  clampLat,
  computeWorldBounds,
  getDefaultMapWidthKmForTemplate,
  lonLatToMercatorNormalized,
  mercatorNormalizedToLonLat,
  type GeoBounds,
} from '@fantasy-maps/core';
import type {
  BakeoffCamera,
  BakeoffStyleId,
  BakeoffTrajectory,
  BakeoffWorldConfig,
} from './types.js';

export const OVERVIEW_ZOOM = 5.0;
export const CITY_ZOOM = 14.5;
export const FRAMES_PER_PHASE = 60;
const TILE_PX = 512;

export const BAKEOFF_WORLDS: readonly BakeoffWorldConfig[] = [
  {
    id: 'continents-2026',
    seed: 2026,
    templateId: 'continents',
    targetCellCount: 32_000,
  },
  {
    id: 'mediterranean-424242',
    seed: 424242,
    templateId: 'mediterranean',
    targetCellCount: 32_000,
  },
] as const;

export const BAKEOFF_THEMES: readonly BakeoffStyleId[] = [
  'clean-atlas',
  'fantasy-parchment',
] as const;

export interface RailCapitalCandidate {
  id: number;
  lon: number;
  lat: number;
  population: number;
  administrativeTier: string;
  institutions: ReadonlyArray<{ kind: string }>;
}

function clampNorm(v: number): number {
  return Math.min(1 - 1e-6, Math.max(1e-6, v));
}

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function pickLargest(candidates: ReadonlyArray<RailCapitalCandidate>): RailCapitalCandidate | null {
  let best: RailCapitalCandidate | null = null;
  for (const s of candidates) {
    if (
      !best ||
      s.population > best.population ||
      (s.population === best.population && s.id < best.id)
    ) {
      best = s;
    }
  }
  return best;
}

/** Returns `{ lon, lat }` of the largest rail-connected capital (with capital/settlement fallbacks). */
export function findLargestRailCapital(
  settlements: ReadonlyArray<RailCapitalCandidate>,
): { lon: number; lat: number } {
  const hasRail = (s: RailCapitalCandidate): boolean =>
    s.institutions.some((inst) => inst.kind === 'rail-station');
  const isCapital = (s: RailCapitalCandidate): boolean => s.administrativeTier === 'capital';

  const picked =
    pickLargest(settlements.filter((s) => isCapital(s) && hasRail(s))) ??
    pickLargest(settlements.filter(isCapital)) ??
    pickLargest(settlements.filter(hasRail)) ??
    pickLargest(settlements);

  return picked ? { lon: picked.lon, lat: clampLat(picked.lat) } : { lon: 0, lat: 0 };
}

/** Computes the centered `z = 5.0` overview camera for `bounds`. */
export function buildOverviewCamera(bounds: GeoBounds): BakeoffCamera {
  return {
    centerLon: (bounds.minLon + bounds.maxLon) * 0.5,
    centerLat: clampLat((bounds.minLat + bounds.maxLat) * 0.5),
    zoom: OVERVIEW_ZOOM,
  };
}

/** Computes the deterministic `z = 5.0` overview camera for a canonical bake-off world config. */
export function buildOverviewCameraForWorld(world: BakeoffWorldConfig): BakeoffCamera {
  const bounds = computeWorldBounds({
    mapWidthKm: getDefaultMapWidthKmForTemplate(world.templateId),
  });
  return buildOverviewCamera(bounds);
}

function buildOverviewPanPhase(
  overview: BakeoffCamera,
  viewportWidthCss: number,
): BakeoffCamera[] {
  const [cx, cy] = lonLatToMercatorNormalized(overview.centerLon, clampLat(overview.centerLat));
  const worldPx = TILE_PX * 2 ** overview.zoom;
  const twoViewportSpanNx = (viewportWidthCss * 2) / worldPx;
  const verticalAmpNy = (viewportWidthCss * 0.2) / worldPx;

  const frames: BakeoffCamera[] = [];
  for (let i = 0; i < FRAMES_PER_PHASE; i++) {
    const t = i / (FRAMES_PER_PHASE - 1);
    const eased = smoothstep01(t);
    const nx = clampNorm(cx + (eased - 0.5) * twoViewportSpanNx);
    const ny = clampNorm(cy + Math.sin(t * Math.PI * 2) * verticalAmpNy);
    const [lon, lat] = mercatorNormalizedToLonLat(nx, ny);
    frames.push({ centerLon: lon, centerLat: clampLat(lat), zoom: overview.zoom });
  }
  return frames;
}

function buildZoomInPhase(
  overview: BakeoffCamera,
  capital: { lon: number; lat: number },
): BakeoffCamera[] {
  const [ox, oy] = lonLatToMercatorNormalized(overview.centerLon, clampLat(overview.centerLat));
  const [tx, ty] = lonLatToMercatorNormalized(capital.lon, clampLat(capital.lat));
  const z0 = overview.zoom;
  const z1 = CITY_ZOOM;

  const frames: BakeoffCamera[] = [];
  for (let i = 0; i < FRAMES_PER_PHASE; i++) {
    const t = i / (FRAMES_PER_PHASE - 1);
    const zEased = smoothstep01(t);
    const zoom = z0 + (z1 - z0) * zEased;
    // Converge center faster as zoom rises so the capital stays centered through street-level entry.
    const posT = Math.min(1, 1 - (1 - zEased) ** 2);
    const nx = clampNorm(ox + (tx - ox) * posT);
    const ny = clampNorm(oy + (ty - oy) * posT);
    const [lon, lat] = mercatorNormalizedToLonLat(nx, ny);
    frames.push({
      centerLon: i === FRAMES_PER_PHASE - 1 ? capital.lon : lon,
      centerLat: clampLat(i === FRAMES_PER_PHASE - 1 ? capital.lat : lat),
      zoom,
    });
  }
  return frames;
}

function buildCityPanPhase(
  capital: { lon: number; lat: number },
  viewportWidthCss: number,
): BakeoffCamera[] {
  const [tx, ty] = lonLatToMercatorNormalized(capital.lon, clampLat(capital.lat));
  const worldPx = TILE_PX * 2 ** CITY_ZOOM;
  const radiusNx = (viewportWidthCss * 0.75) / worldPx;
  const radiusNy = (viewportWidthCss * 0.42) / worldPx;

  const frames: BakeoffCamera[] = [];
  for (let i = 0; i < FRAMES_PER_PHASE; i++) {
    const t = i / (FRAMES_PER_PHASE - 1);
    const angle = t * Math.PI * 2;
    const nx = clampNorm(tx + Math.sin(angle) * radiusNx);
    const ny = clampNorm(ty + Math.sin(angle * 2) * 0.5 * radiusNy);
    const [lon, lat] = mercatorNormalizedToLonLat(nx, ny);
    frames.push({
      centerLon: i === 0 ? capital.lon : lon,
      centerLat: clampLat(i === 0 ? capital.lat : lat),
      zoom: CITY_ZOOM,
    });
  }
  return frames;
}

/**
 * Builds the deterministic 180-frame 3-phase pan/zoom trajectory (Spec §6.2):
 * 60 overview-pan frames (`z = 5.0`), 60 zoom-in frames (`5.0 -> 14.5`), 60 city-pan frames (`z = 14.5`).
 */
export function buildPanZoomTrajectory(
  overview: BakeoffCamera,
  capital: { lon: number; lat: number },
  viewportWidthCss: number = 1280,
): BakeoffTrajectory {
  return {
    overviewPan: buildOverviewPanPhase(overview, viewportWidthCss),
    zoomIn: buildZoomInPhase(overview, capital),
    cityPan: buildCityPanPhase(capital, viewportWidthCss),
  };
}
