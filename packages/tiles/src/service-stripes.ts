/**
 * Train services drawn on the track they run on at street zoom (owner 2026-11-26: "I can't actually
 * see what lines go to which platforms", then: lines must match up with the rail and go into the
 * platforms). The renderer (default-shaders.ts, route mode 5) draws each service piece from a code in
 * its vertices' scalarB, made here by the line buffer; the geometry below mirrors the shader so tests
 * can measure where a service is drawn.
 *
 * From the zoom a station's own tracks are shown (renderer `stationTracksShown`, tiles
 * `stationTracksApartZoom`) the open line is drawn as its two running tracks (`OPEN_TRACK_CENTRE_M`
 * either side of its centre line, each a station track's width), and every service is drawn ON the
 * track its trains run on, as one of the bands the services using that track share across it,
 * side by side from the left of travel by service id:
 * - On the open line every service runs both ways, so it is drawn twice: copy 1 for the trains
 *   running the way a piece is drawn, on the track to its left (left-hand running), copy 2 for the
 *   others, on the track to its right. Its band is `band` of the `lanes` services of the stretch.
 * - Between a station's throat ends the open line's copies give way (fade out as the station's
 *   tracks fade in) to pieces along the station's own tracks (generator station-layout.ts
 *   `assignStationServices`), each with its band [k, n] per point: its place on its own track,
 *   blended at the throat ends into its place on the running line there, which is the open line's.
 * A band is `SERVICE_BAND_M` ÷ n wide on the ground, never under `SERVICE_BAND_MIN_PX`; below the
 * switch zoom a service is the lane over the track it always was (its `slot`).
 *
 * Every position comes from the piece itself (its tags and points), never from other pieces in the
 * tile, so a service is drawn the same in every tile it crosses.
 */

/** scalarB of an open-line piece: through × 4e6 + copy × 1e6 + band × 1e4 + lanes × 100 + (2 × slot + 50). */
export const SERVICE_COPY_CODE = 1_000_000;
/** Added to an open-line piece's code between a station's throat ends (faded out as the station's tracks fade in). */
export const SERVICE_THROUGH_CODE = 4_000_000;
/** scalarB of a point along a station track: −(this + round(10 n) × 1000 + round(10 k)). */
export const SERVICE_STATION_CODE = 10_000;
/** Added (to the magnitude) for a point on a goods branch or depot, drawn at every city zoom (not faded in with the station's tracks). Mirrored in renderer default-shaders.ts. */
export const SERVICE_STATION_SHOWN_CODE = 2_000_000;

/** Width the bands on one track share, metres: the track's whole width (its 2.7 m of sleepers), so a track a service uses is its colour and one none uses shows its sleepers. Mirrored in renderer default-shaders.ts. */
export const SERVICE_BAND_M = 2.7;
/** The narrowest a single-service band is drawn, px (multi-service bands compact down to 2.2 px so busy corridors stay vivid yet trim inside bridges below z16). */
export const SERVICE_BAND_MIN_PX = 3.0;
/** Half the open line's track spacing, metres: its two running tracks' centres either side of its centre line (tiles STATION_TRACK_SPACING_M ÷ 2). */
export const OPEN_TRACK_CENTRE_M = 1.7;

/** The open-line code of a service piece (line-buffer.ts). */
export function serviceLaneCode(copy: 1 | 2, slot: number, lanes: number, band: number, through: boolean): number {
  const n = Math.max(1, Math.min(99, Math.round(lanes)));
  const k = Math.max(0, Math.min(n - 1, Math.round(band)));
  const s = Math.max(-24.5, Math.min(24.5, slot));
  return (through ? SERVICE_THROUGH_CODE : 0) + copy * SERVICE_COPY_CODE + k * 10_000 + 100 * n + Math.round(2 * s + 50);
}

/** The code of a point along a station track, from its band k of n (line-buffer.ts, per point). */
export function serviceStationCode(k: number, n: number, shown = false): number {
  const nq = Math.max(10, Math.min(999, Math.round(10 * n)));
  const kq = Math.max(0, Math.min(999, Math.round(10 * k)));
  return -(SERVICE_STATION_CODE + (shown ? SERVICE_STATION_SHOWN_CODE : 0) + nq * 1000 + kq);
}

/** Decoded stripe code. */
export type StripeCode =
  | { kind: 'open'; copy: 1 | 2; lanes: number; band: number; slot: number; through: boolean }
  | { kind: 'station'; k: number; n: number; shown: boolean }
  | { kind: 'slot'; slot: number };

export function decodeStripeCode(code: number): StripeCode {
  if (code < -(SERVICE_STATION_CODE - 0.5)) {
    const c0 = -code - SERVICE_STATION_CODE;
    const shown = c0 > SERVICE_STATION_SHOWN_CODE - 0.5;
    const c = shown ? c0 - SERVICE_STATION_SHOWN_CODE : c0;
    const nq = Math.floor((c + 0.5) / 1000);
    return { kind: 'station', n: nq / 10, k: (c - nq * 1000) / 10, shown };
  }
  if (code > SERVICE_COPY_CODE - 0.5) {
    const through = code > SERVICE_THROUGH_CODE - 0.5;
    const c = through ? code - SERVICE_THROUGH_CODE : code;
    const copy: 1 | 2 = c > 2 * SERVICE_COPY_CODE - 0.5 ? 2 : 1;
    const r1 = c - copy * SERVICE_COPY_CODE;
    const band = Math.floor((r1 + 0.5) / 10_000);
    const r2 = r1 - band * 10_000;
    const lanes = Math.floor((r2 + 0.5) / 100);
    return { kind: 'open', copy, lanes, band, slot: (r2 - 100 * lanes - 50) / 2, through };
  }
  return { kind: 'slot', slot: code };
}

/** A band's width, px: an n-th of the track's band width on the ground, never under the compact floor. Mirrored in renderer default-shaders.ts. */
export function bandWidthPx(pxPerMeter: number, n: number): number {
  const count = Math.max(n, 1);
  const floorPx = Math.min(SERVICE_BAND_MIN_PX, Math.max(2.2, 6.6 / count));
  return Math.max((SERVICE_BAND_M / count) * pxPerMeter, floorPx);
}

/**
 * Where a service's band centre is drawn at street zoom (stations' tracks fully shown), px to the
 * left of the drawn line's direction (negative: to its right). Mirrors renderer default-shaders.ts.
 */
export function stripeLeftOffsetPx(code: number, pxPerMeter: number): number {
  const c = decodeStripeCode(code);
  if (c.kind === 'station') {
    // On the track the path runs along, band k from the left of travel (the path is drawn in travel order).
    return ((c.n - 1) / 2 - c.k) * bandWidthPx(pxPerMeter, c.n);
  }
  if (c.kind === 'open') {
    // Copy 1 on the track to the piece's left, travelling its way; copy 2 on the one to its right,
    // travelling the other way (its left is the piece's right).
    const side = c.copy === 1 ? 1 : -1;
    return side * (OPEN_TRACK_CENTRE_M * pxPerMeter + ((c.lanes - 1) / 2 - c.band) * bandWidthPx(pxPerMeter, c.lanes));
  }
  return 0;
}

/** A service's band width at street zoom, px, from its code. */
export function stripeWidthPx(code: number, pxPerMeter: number): number {
  const c = decodeStripeCode(code);
  if (c.kind === 'station') return bandWidthPx(pxPerMeter, c.n);
  if (c.kind === 'open') return bandWidthPx(pxPerMeter, c.lanes);
  return bandWidthPx(pxPerMeter, 1);
}
