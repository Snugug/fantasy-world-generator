import type { WorldMeta } from '@fantasy-maps/core';
import type { ViewCamera } from './slices/view-camera';
import { worldFingerprint, type WorldSettings } from './slices/world-settings';

/** The saved camera if it was saved for this world, else null (fit to world bounds). */
export function resolveInitialCamera(
  saved: ViewCamera,
  settings: WorldSettings,
): { lon: number; lat: number; zoom: number } | null {
  if (saved.worldFingerprint === '' || saved.worldFingerprint !== worldFingerprint(settings)) {
    return null;
  }
  return { lon: saved.lon, lat: saved.lat, zoom: saved.zoom };
}

/**
 * Fingerprint of the world described by `meta` (the world on screen). Store
 * settings may already describe a newer request, so they are only a fallback
 * for params the generator left unset.
 */
export function renderedWorldFingerprint(meta: WorldMeta, store: WorldSettings): string {
  const p = meta.params;
  return worldFingerprint({
    ...store,
    seed: meta.worldSeed,
    template: p.template,
    formatId: p.formatId ?? store.formatId,
    rotationQuarterTurns: p.rotationQuarterTurns ?? store.rotationQuarterTurns,
    landmassOrientation: p.landmassOrientation ?? store.landmassOrientation,
    flipHorizontal: p.flipHorizontal ?? false,
    flipVertical: p.flipVertical ?? false,
    mapWidthKm: p.mapWidthKm ?? store.mapWidthKm,
    climateBand: p.climateBand ?? store.climateBand,
    temperatureOffsetC: p.temperatureOffsetC ?? store.temperatureOffsetC,
    targetCellCount: p.targetCellCount,
    polityCount: p.polityCount,
    settlementCount: p.settlementCount,
    transportTech: p.transportTech ?? store.transportTech,
    worldTone: p.worldTone ?? store.worldTone,
  });
}
