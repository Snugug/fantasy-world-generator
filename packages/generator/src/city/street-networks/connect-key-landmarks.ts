import { distPointToSegmentSq, pointInPoly, type Pt } from '../geom-helpers.js';
import { LANDMARK_STREET_MARGIN_M, landmarkPartRing } from '../landmarks.js';
import type { StreetNetworkAddSpoke } from './add-spoke.js';
import type { StreetNetworkConnectPointToMainRoadNetwork } from './connect-point-to-main-road-network.js';
import type { StreetNetworkEncodeNewRawLines } from './encode-new-raw-lines.js';
import type { StreetNetworkEnsureMainRoadConnectivity } from './ensure-main-road-connectivity.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import type { CityLandmarkFeature } from '@fantasy-maps/core';

/** Part of `generateStreetNetwork`: `connectKeyLandmarks`. */
export function streetNetworkConnectKeyLandmarks(
  args: GenerateStreetNetworkArgs, isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, addSpokePart: StreetNetworkAddSpoke,
  connectPointToMainRoadNetworkPart: StreetNetworkConnectPointToMainRoadNetwork,
  ensureMainRoadConnectivityPart: StreetNetworkEnsureMainRoadConnectivity, encodeNewRawLinesPart: StreetNetworkEncodeNewRawLines,
) {
  const { profile } = args;
  const { rawLines, station } = isInRailEminentDomainPart;
  const { flushNewBridges } = addSpokePart;
  const { connectPointToMainRoadNetwork, segmentHitsStation } = connectPointToMainRoadNetworkPart;
  const { ensureMainRoadConnectivity } = ensureMainRoadConnectivityPart;
  const { TRANSIT_KINDS, encodeNewRawLines } = encodeNewRawLinesPart;
  const connectKeyLandmarks = (landmarks: ReadonlyArray<CityLandmarkFeature>): void => {
    const spurWidth = Math.max(8.5, profile.arterialWidthM * 0.85);
    // Each landmark's outline (landmarks.ts parts), for keeping roads at its edge.
    const outlines = landmarks.map((lm) => lm.parts.filter((pt) => pt.role !== 'subterranean').map(landmarkPartRing));
    // Each landmark's outline box: a point farther from the box than a reach is farther from the
    // landmark too, so the exact distance is worked out only near it.
    const boxes = outlines.map((rings) => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const ring of rings) {
        for (const [x, y] of ring) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
      return [minX, minY, maxX, maxY] as const;
    });
    /** Distance from a point to a landmark's outline box (a lower bound on distToLandmark). */
    const distToBox = (li: number, p: Pt): number => {
      const [minX, minY, maxX, maxY] = boxes[li]!;
      const dx = Math.max(minX - p[0], 0, p[0] - maxX);
      const dy = Math.max(minY - p[1], 0, p[1] - maxY);
      return Math.hypot(dx, dy);
    };
    /** Whether a point lies within `reach` of a landmark's nearest part. */
    const withinOfLandmark = (li: number, p: Pt, reach: number): boolean => distToBox(li, p) < reach && distToLandmark(li, p) < reach;
    /** Distance from a point to a landmark's nearest part (0 inside one). */
    const distToLandmark = (li: number, p: Pt): number => {
      let best = Infinity;
      for (const ring of outlines[li]!) {
        if (ring.length >= 3 && pointInPoly(p[0], p[1], ring)) return 0;
        for (let k = 0; k < ring.length; k++) {
          const q = ring[k]!;
          const r = ring[(k + 1) % ring.length]!;
          best = Math.min(best, Math.sqrt(distPointToSegmentSq(p[0], p[1], q[0], q[1], r[0], r[1])));
        }
      }
      return best;
    };
    /** Points every 2 m along a polyline. */
    const samples = (pts: readonly Pt[]): Pt[] => {
      const out: Pt[] = [];
      for (let k = 0; k + 1 < pts.length; k++) {
        const q = pts[k]!;
        const r = pts[k + 1]!;
        const n = Math.max(1, Math.ceil(Math.hypot(r[0] - q[0], r[1] - q[1]) / 2));
        for (let m = 0; m < n; m++) out.push([q[0] + ((r[0] - q[0]) * m) / n, q[1] + ((r[1] - q[1]) * m) / n]);
      }
      if (pts.length) out.push(pts[pts.length - 1]!);
      return out;
    };
    const mainRoadNear = (li: number, reach: number): boolean => {
      for (const line of rawLines) {
        if (line.tier !== 'arterial' && line.tier !== 'causeway') continue;
        const r = reach + line.widthM / 2;
        const [minX, minY, maxX, maxY] = boxes[li]!;
        const pts = line.pts;
        for (let k = 0; k + 1 < pts.length; k++) {
          const q = pts[k]!;
          const w = pts[k + 1]!;
          // A segment whose box is farther than r from the landmark's box has no sample within r.
          if (Math.min(q[0], w[0]) > maxX + r || Math.max(q[0], w[0]) < minX - r || Math.min(q[1], w[1]) > maxY + r || Math.max(q[1], w[1]) < minY - r) continue;
          for (const p of samples([q, w])) if (distToBox(li, p) <= r && distToLandmark(li, p) <= r) return true;
        }
      }
      return false;
    };
    // Clear of a landmark's parts: a road's half width and its footway (landmarks.ts LANDMARK_STREET_MARGIN_M).
    const pad = spurWidth / 2 + LANDMARK_STREET_MARGIN_M + 0.5;
    flushNewBridges();
    const startLen = rawLines.length;
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i]!;
      // The station has its own approach from its forecourt (section 7).
      if (lm.kind === 'rail-station') continue;
      const isTransit = TRANSIT_KINDS.has(lm.kind);
      const isMajorCivic =
        (lm.scale === 'monumental' || lm.scale === 'major') &&
        lm.kind !== 'park' &&
        lm.kind !== 'garden';
      if (!isTransit && !isMajorCivic) continue;
      // Already on a main road: its edge within 20 m of one (owner 2026-11-26: roads end at a
      // landmark's edge, never run into it).
      if (mainRoadNear(i, 20)) continue;
      const [minX, minY, maxX, maxY] = lm.boundsMeters;
      const rimR = Math.max(12, Math.min(32, ((maxX - minX) + (maxY - minY)) * 0.22));
      const before = rawLines.length;
      connectPointToMainRoadNetwork(lm.centroid, 'arterial', spurWidth, {
        allowStation: true,
        edgeOffsetM: 0,
        skipDistM: Math.max(12, rimR * 0.85),
      });
      for (let k = before; k < rawLines.length; k++) {
        const pts = rawLines[k]!.pts;
        // Cut the road where it leaves its landmark's padded outline: it runs up to the edge.
        const inside = (p: Pt): boolean => distToLandmark(i, p) < pad;
        let j = 0;
        while (j < pts.length && inside(pts[j]!)) j++;
        if (j >= pts.length) {
          pts.length = 0;
          continue;
        }
        if (j > 0) {
          const a = pts[j - 1]!;
          const b = pts[j]!;
          let lo = 0;
          let hi = 1;
          for (let it = 0; it < 24; it++) {
            const mid = (lo + hi) / 2;
            if (inside([a[0] + (b[0] - a[0]) * mid, a[1] + (b[1] - a[1]) * mid])) lo = mid;
            else hi = mid;
          }
          pts.splice(0, j, [a[0] + (b[0] - a[0]) * hi, a[1] + (b[1] - a[1]) * hi]);
        }
      }
    }
    ensureMainRoadConnectivity();
    flushNewBridges();
    // No road laid here runs through a landmark or within its footway (landmarks.ts
    // LANDMARK_STREET_MARGIN_M): one that would is not built. A spur already ends at its own
    // landmark's edge.
    const crossesLandmark = (line: { pts: Pt[]; widthM: number }): boolean => {
      const reach = line.widthM / 2 + LANDMARK_STREET_MARGIN_M + 0.25;
      return samples(line.pts).some((p) => landmarks.some((lm, o) => lm.kind !== 'plaza' && withinOfLandmark(o, p, reach)));
    };
    // Nor over the railway: streets cross it only where the crossing pass above draws a bridge or
    // level crossing, and that pass has run.
    const crossesStation = (line: { pts: Pt[]; widthM: number }): boolean => {
      if (!station) return false;
      for (let m = 0; m + 1 < line.pts.length; m++) {
        const a = line.pts[m]!;
        const b = line.pts[m + 1]!;
        if (segmentHitsStation(a, b, line.widthM / 2)) return true;
      }
      return false;
    };
    for (let k = startLen; k < rawLines.length; k++) {
      const line = rawLines[k]!;
      if (line.tier !== 'bridge' && line.pts.length >= 2 && (crossesLandmark(line) || crossesStation(line))) line.pts.length = 0;
    }
    // A bridge laid for a road that is not built goes with it.
    const touchesRoad = (p: Pt, self: number): boolean =>
      rawLines.some((other, o) => {
        if (o === self || other.pts.length < 2 || other.tier === 'bridge') return false;
        for (let m = 0; m + 1 < other.pts.length; m++) {
          const q = other.pts[m]!;
          const r = other.pts[m + 1]!;
          if (distPointToSegmentSq(p[0], p[1], q[0], q[1], r[0], r[1]) < 9) return true;
        }
        return false;
      });
    for (let k = startLen; k < rawLines.length; k++) {
      const line = rawLines[k]!;
      if (line.tier !== 'bridge' || line.pts.length < 2) continue;
      if (crossesLandmark(line) || crossesStation(line) || !touchesRoad(line.pts[0]!, k) || !touchesRoad(line.pts[line.pts.length - 1]!, k)) line.pts.length = 0;
    }
    encodeNewRawLines();
  };
  return { connectKeyLandmarks };
}

export type StreetNetworkConnectKeyLandmarks = ReturnType<typeof streetNetworkConnectKeyLandmarks>;
