import type { Pt } from '../geom-helpers.js';
import type { StreetNetworkAddSpoke } from './add-spoke.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import { angularDist } from './raw-street-line.js';

/** Part of `generateStreetNetwork`: `sampleAdaptiveCurve`, `rayToRectPerim`. */
export function streetNetworkSampleAdaptiveCurve(
  isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, addSpokePart: StreetNetworkAddSpoke,
) {
  const { primaryAxisRad } = isInRailEminentDomainPart;
  const { rectHalfH, rectHalfW, rotPt } = addSpokePart;
  // Sample a smooth C1 cubic Bézier leaving `p0` along `startAng` and arriving collinearly at `p3` along `endAng`.
  const sampleAdaptiveCurve = (
    p0: Pt,
    startAng: number,
    p3: Pt,
    endAng: number,
    segs = 14,
  ): Pt[] => {
    const chordLen = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
    if (chordLen < 4 || angularDist(startAng, endAng) < 0.012) {
      return [p0, p3];
    }
    const h0 = chordLen * 0.40;
    const h3 = chordLen * 0.34;
    const p1: Pt = [p0[0] + Math.cos(startAng) * h0, p0[1] + Math.sin(startAng) * h0];
    const p2: Pt = [p3[0] - Math.cos(endAng) * h3, p3[1] - Math.sin(endAng) * h3];
    const pts: Pt[] = new Array(segs + 1);
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const u = 1 - t;
      const b0 = u * u * u;
      const b1 = 3 * u * u * t;
      const b2 = 3 * u * t * t;
      const b3 = t * t * t;
      pts[i] = [
        b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0],
        b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1],
      ];
    }
    return pts;
  };
  const rayToRectPerim = (angleRad: number): Pt => {
    const lx = Math.cos(angleRad - primaryAxisRad);
    const ly = Math.sin(angleRad - primaryAxisRad);
    const tx = Math.abs(lx) > 1e-6 ? rectHalfW / Math.abs(lx) : Infinity;
    const ty = Math.abs(ly) > 1e-6 ? rectHalfH / Math.abs(ly) : Infinity;
    const t = Math.min(tx, ty);
    return rotPt(lx * t, ly * t);
  };
  return { rayToRectPerim, sampleAdaptiveCurve };
}

export type StreetNetworkSampleAdaptiveCurve = ReturnType<typeof streetNetworkSampleAdaptiveCurve>;
