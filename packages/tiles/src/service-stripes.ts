/**
 * Train services drawn as stripes beside the track at street zoom (owner 2026-11-26: "When we zoom
 * in, rail lines disappear from the rail network, meaning I can't actually see what lines go to
 * which platforms"). The renderer (default-shaders.ts, route mode 5) draws each service piece from
 * a code in its vertices' scalarB, made here by the line buffer; the stripe geometry below mirrors
 * the shader so tests can measure where a stripe is drawn.
 *
 * From the zoom a station's own tracks are shown (renderer `stationTracksShown`, tiles
 * `stationTracksApartZoom`):
 * - On the open line every service is drawn twice, a stripe each way: the trains running the way a
 *   piece is drawn on its left, the others on its right (left-hand running), each just clear of the
 *   double line's ground (`SERVICE_TRACK_HALF_M`) and the services of a stretch side by side in one
 *   order from the track outwards (`stripeRank`).
 * - Between a station's throat ends the open-line stripes give way (fade out as the station's tracks
 *   fade in) to stripes along the station's own tracks: each service beside the track it is assigned
 *   (generator station-layout.ts `assignStationServices`), on the left of its travel, just clear of
 *   that track. At each throat end a station stripe starts where its line's stripe of that direction
 *   ends, at the same rank, and blends to its rank on its own track through the turnouts.
 * Below that zoom only the left copy is drawn, at its slot, as the lane over the track it was.
 *
 * Width (both kinds): `SERVICE_STRIPE_M` on the ground, never under `SERVICE_STRIPE_MIN_PX` (an
 * express `SERVICE_EXPRESS_STRIPE_M` / `SERVICE_EXPRESS_STRIPE_MIN_PX`, wide enough for its double
 * line): readable at z16, where a track is ~3 px, and the width of a narrow side platform's edge at
 * z19, so the tracks and platforms stay in view. Stripes are an express stripe and a pixel apart
 * (`stripePitchPx`), so no two overlap.
 */

/** scalarB of an open-line piece: copy (1 left, 2 right) times this, plus 100 × lanes + 2 × slot + 50. */
export const SERVICE_COPY_CODE = 10_000;
/** Added to an open-line piece's code between a station's throat ends (faded out as the station's tracks fade in). */
export const SERVICE_THROUGH_CODE = 30_000;
/** scalarB of a piece along a station track: this plus its rank (per vertex). */
export const SERVICE_STATION_CODE = 5_000;

/** Stripe width on the ground, metres, and the narrowest it is drawn, px. Mirrored in renderer default-shaders.ts. */
export const SERVICE_STRIPE_M = 0.9;
export const SERVICE_STRIPE_MIN_PX = 2.5;
export const SERVICE_EXPRESS_STRIPE_M = 1.2;
export const SERVICE_EXPRESS_STRIPE_MIN_PX = 3.2;
/**
 * Half the ground the open line's double track takes, metres: two tracks 3.4 m apart, each 2.7 m of
 * sleepers; the open line's stripes run just outside it (a pixel clear).
 */
export const SERVICE_TRACK_HALF_M = 3.05;
/** Half a station track's drawn width (2.7 m sleepers), metres, never under 1 px (renderer city-shaders.ts lineKind 7). */
export const STATION_TRACK_HALF_M = 1.35;

/** The open-line code of a service piece (line-buffer.ts). */
export function serviceLaneCode(copy: 1 | 2, slot: number, lanes: number, through: boolean): number {
  const n = Math.max(1, Math.min(99, Math.round(lanes)));
  const s = Math.max(-24.5, Math.min(24.5, slot));
  return copy * SERVICE_COPY_CODE + 100 * n + Math.round(2 * s + 50) + (through ? SERVICE_THROUGH_CODE : 0);
}

/**
 * A stripe's place from the track outwards on its side, from a piece's slot among the `lanes`
 * services of its stretch and the side it is drawn on (+1 left of the piece's direction, −1 right).
 * The same whichever way a piece is drawn: drawn the other way its slot changes sign and its sides swap.
 */
export function stripeRank(slot: number, lanes: number, side: 1 | -1): number {
  return (lanes - 1) / 2 + side * slot;
}

export function stripeWidthPx(pxPerMeter: number, express: boolean): number {
  return express
    ? Math.max(SERVICE_EXPRESS_STRIPE_M * pxPerMeter, SERVICE_EXPRESS_STRIPE_MIN_PX)
    : Math.max(SERVICE_STRIPE_M * pxPerMeter, SERVICE_STRIPE_MIN_PX);
}

export function stripePitchPx(pxPerMeter: number): number {
  return stripeWidthPx(pxPerMeter, true) + 1;
}

/** Decoded stripe code. */
export type StripeCode =
  | { kind: 'open'; copy: 1 | 2; lanes: number; slot: number; through: boolean }
  | { kind: 'station'; rank: number }
  | { kind: 'slot'; slot: number };

export function decodeStripeCode(code: number): StripeCode {
  if (code >= SERVICE_STATION_CODE - 0.5 && code < SERVICE_STATION_CODE + 1000) return { kind: 'station', rank: code - SERVICE_STATION_CODE };
  if (code > SERVICE_COPY_CODE - 0.5) {
    const through = code > SERVICE_THROUGH_CODE - 0.5;
    const c = through ? code - SERVICE_THROUGH_CODE : code;
    const copy = c > 2 * SERVICE_COPY_CODE - 0.5 ? 2 : 1;
    const rest = c - copy * SERVICE_COPY_CODE;
    const lanes = Math.floor((rest + 0.5) / 100);
    return { kind: 'open', copy, lanes, slot: (rest - 100 * lanes - 50) / 2, through };
  }
  return { kind: 'slot', slot: code };
}

/**
 * Where a stripe's centre is drawn at street zoom (stations' tracks fully shown), px to the left of
 * the drawn line's direction (negative: to its right). Mirrors renderer default-shaders.ts.
 */
export function stripeLeftOffsetPx(code: number, pxPerMeter: number, express: boolean): number {
  const w = stripeWidthPx(pxPerMeter, express);
  const pitch = stripePitchPx(pxPerMeter);
  const c = decodeStripeCode(code);
  if (c.kind === 'station') {
    const clear = Math.max(STATION_TRACK_HALF_M * pxPerMeter, 1) + 1 + 0.5 * w;
    return clear + c.rank * pitch;
  }
  if (c.kind === 'open') {
    const side: 1 | -1 = c.copy === 1 ? 1 : -1;
    const clear = SERVICE_TRACK_HALF_M * pxPerMeter + 1 + 0.5 * w;
    return side * (clear + stripeRank(c.slot, c.lanes, side) * pitch);
  }
  return 0;
}
