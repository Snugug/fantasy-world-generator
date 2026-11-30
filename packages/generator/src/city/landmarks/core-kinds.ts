import type { PlaceCityLandmarksIsBlockedSpot } from './is-blocked-spot.js';
import type { InstitutionKind } from '@fantasy-maps/core';

/** Part of `placeCityLandmarks`: `wardById`, `CORE_KINDS`, `OUTER_KINDS`. */
export function placeCityLandmarksCOREKINDS(isBlockedSpotPart: PlaceCityLandmarksIsBlockedSpot) {
  const { settlement } = isBlockedSpotPart;
  const CORE_KINDS = new Set<InstitutionKind>([
    'palace',
    'parliament',
    'town-hall',
    'temple',
    'shrine',
    'monastery',
    'market',
    'bank',
    'guildhall',
    'university',
    'bathhouse',
    'theater',
    'observatory',
    'arcane-spire',
  ]);
  const OUTER_KINDS = new Set<InstitutionKind>([
    'barracks',
    'citadel',
    'necropolis',
    'racecourse',
    'arena',
    'manufactory',
    'warehouse',
  ]);
  const wardById = new Map(settlement.wards.map((w) => [w.id, w]));
  return { CORE_KINDS, OUTER_KINDS, wardById };
}

export type PlaceCityLandmarksCOREKINDS = ReturnType<typeof placeCityLandmarksCOREKINDS>;
