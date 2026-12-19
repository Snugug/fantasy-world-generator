import type { VtLikeFeature } from '../polygon-buffer.js';
import {
  BUFFER_STOP_LINE_KIND,
  CHECK_RAIL_LINE_KIND,
  RAIL_BRIDGE_DECK_LINE_KIND,
  SWITCH_TIMBER_LINE_KIND,
} from './split-at-throat.js';
import { CITY_LINE_KIND } from '@fantasy-maps/core';

/** Where a street of line kind `kind` is drawn among the streets: water first, bridges and rail spurs last. */
function streetDrawOrder(kind: number): number {
  switch (kind) {
    case CITY_LINE_KIND['water-line']:
      return 0;
    case CITY_LINE_KIND.subterranean:
      return 1;
    case CITY_LINE_KIND.alley:
      return 2;
    case CITY_LINE_KIND.secondary:
      return 3;
    case CITY_LINE_KIND['canopy-walk']:
      return 4;
    case CITY_LINE_KIND.causeway:
      return 5;
    case CITY_LINE_KIND.arterial:
      return 6;
    case CITY_LINE_KIND.bridge:
      return 7;
    case CITY_LINE_KIND['rail-spur']:
      return 8;
    default:
      return 3;
  }
}

/**
 * Sorts city streets by visual hierarchy so multi-pass casing/deck rendering fuses arterials
 * cleanly over secondary streets and alleys, with bridges and rail spurs on top.
 */
export function sortStreetsByDrawOrder(streetFeats: VtLikeFeature[]): void {
  if (streetFeats.length <= 1) return;
  streetFeats.sort(
    (a, b) =>
      streetDrawOrder(Number(a.tags?.scalarB ?? 0)) -
      streetDrawOrder(Number(b.tags?.scalarB ?? 0)),
  );
}

/** Where a piece of rail trackwork of line kind `k` is drawn among the rail tracks. */
function railTrackDrawOrder(k: number): number {
  return k === RAIL_BRIDGE_DECK_LINE_KIND
    ? 0
    : k === SWITCH_TIMBER_LINE_KIND
      ? 2
      : k === CHECK_RAIL_LINE_KIND || k === BUFFER_STOP_LINE_KIND
        ? 3
        : 1;
}

/** Sorts rail trackwork so railway bridge stone decks render beneath tracks, switch timbers cleanly with tracks, and check rails/buffer stops last. */
export function sortRailTracksByDrawOrder(railTrackFeats: VtLikeFeature[]): void {
  if (railTrackFeats.length <= 1) return;
  railTrackFeats.sort((a, b) => railTrackDrawOrder(Number(a.tags?.scalarB ?? 0)) - railTrackDrawOrder(Number(b.tags?.scalarB ?? 0)));
}
