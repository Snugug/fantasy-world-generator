import type { AdministrativeTier } from '@fantasy-maps/core';

/**
 * Which town a click on the map means (owner, 2026-11-25: a click had to land on the marker itself,
 * a few pixels wide on a zoomed-out map, "instead of letting me click on the name").
 *
 * A town is drawn as a marker with its name centred above it (tiles/src/symbol-buffer.ts: marker
 * 6.8 to 13 px across by tier, the name 11.4 to 15.5 px tall starting 3.5 px above the marker).
 * A click anywhere on the name, on the marker, or within a finger's margin of either is a click on
 * the town.
 */

export interface TownOnScreen {
  id: number;
  name: string;
  tier: AdministrativeTier;
  /** Where its marker is drawn, CSS px. */
  x: number;
  y: number;
}

/** Marker width and name height in px, by tier, as the map draws them. */
const DRAWN: Record<AdministrativeTier, { marker: number; font: number }> = {
  capital: { marker: 13, font: 15.5 },
  provincial: { marker: 10, font: 13.5 },
  municipal: { marker: 8, font: 12.2 },
  none: { marker: 6.8, font: 11.4 },
};
/** Room round the marker and the name that still counts as a click on them, px. */
const MARGIN_PX = 6;
/** A letter is about this share of the font size wide. */
const LETTER_WIDTH_SHARE = 0.55;
/** Non-capital towns are drawn from this zoom (tiles/src/world-geojson.ts). */
const TOWN_MIN_ZOOM = 4;

/** The box, relative to a town's marker, in which a click is a click on the town. */
export function townClickBox(name: string, tier: AdministrativeTier): { left: number; right: number; top: number; bottom: number } {
  const { marker, font } = DRAWN[tier];
  const halfName = (name.length * font * LETTER_WIDTH_SHARE) / 2;
  const halfWidth = Math.max(halfName, marker / 2) + MARGIN_PX;
  return {
    left: -halfWidth,
    right: halfWidth,
    top: -(marker / 2 + 3.5 + font + MARGIN_PX),
    bottom: marker / 2 + MARGIN_PX,
  };
}

/**
 * The town a click at `x`, `y` is on, or null. Where the boxes of several towns hold the click, the
 * one whose marker is nearest wins. Towns the map does not draw at `zoom` cannot be clicked.
 */
export function townAtClick(x: number, y: number, zoom: number, towns: Iterable<TownOnScreen>): TownOnScreen | null {
  let best: TownOnScreen | null = null;
  let bestDist = Infinity;
  for (const t of towns) {
    if (t.tier !== 'capital' && zoom < TOWN_MIN_ZOOM) continue;
    const box = townClickBox(t.name, t.tier);
    const dx = x - t.x;
    const dy = y - t.y;
    if (dx < box.left || dx > box.right || dy < box.top || dy > box.bottom) continue;
    const d = Math.hypot(dx, dy);
    if (d < bestDist) {
      bestDist = d;
      best = t;
    }
  }
  return best;
}
