import type { Pt } from '../geom-helpers.js';
import type { StreetNetworkAddLine } from './add-line.js';
import type { StreetNetworkAddSpoke } from './add-spoke.js';
import type { StreetNetworkEnsureMainRoadConnectivity } from './ensure-main-road-connectivity.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import type { StreetNetworkSampleAdaptiveCurve } from './sample-adaptive-curve.js';
import type { CityStreetTier } from '@fantasy-maps/core';

/** Part of `generateStreetNetwork`: the block at `step`, `innerSq`. */
export function streetNetworkStep(
  args: GenerateStreetNetworkArgs, isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, addLinePart: StreetNetworkAddLine,
  addSpokePart: StreetNetworkAddSpoke, ensureMainRoadConnectivityPart: StreetNetworkEnsureMainRoadConnectivity,
  sampleAdaptiveCurvePart: StreetNetworkSampleAdaptiveCurve,
): void {
  const { profile } = args;
  const { allowAlley, cx, cy, gatePoints, innerRingR, isVillage, outerRingR, primaryAxisRad } = isInRailEminentDomainPart;
  const { addLine } = addLinePart;
  const { addArcRing, coreOuterRingR, isRectGrid, rectHalfH, rectHalfW, rotPt } = addSpokePart;
  const { matchExternalApproachesToAxes } = ensureMainRoadConnectivityPart;
  const { rayToRectPerim, sampleAdaptiveCurve } = sampleAdaptiveCurvePart;
  const step = profile.blockSizeM;
  const innerSq = Math.min(innerRingR, isRectGrid ? Math.min(rectHalfW, rectHalfH) * 0.45 : outerRingR * 0.45);
  if (isRectGrid) {
    // Rectangular Perimeter Boulevard hugging cleanly inside rectangular city walls
    // (clipToCity=false so dry-land corners are never chopped into disconnected fragments!)
    addLine(
      'arterial',
      [
        rotPt(-rectHalfW, -rectHalfH),
        rotPt(rectHalfW, -rectHalfH),
        rotPt(rectHalfW, rectHalfH),
        rotPt(-rectHalfW, rectHalfH),
        rotPt(-rectHalfW, -rectHalfH),
      ],
      profile.arterialWidthM,
      true,
      false,
    );
    // Inner Civic Square Boulevard around dry central plaza
    addLine(
      'arterial',
      [
        rotPt(-innerSq, -innerSq),
        rotPt(innerSq, -innerSq),
        rotPt(innerSq, innerSq),
        rotPt(-innerSq, innerSq),
        rotPt(-innerSq, -innerSq),
      ],
      profile.arterialWidthM * 0.9,
      true,
      false,
    );
    // Inner orthogonal cross inside civic square + adaptive outer cardinal avenues aligning to real gates/harbor
    addLine('arterial', [rotPt(-innerSq, 0), rotPt(innerSq, 0)], profile.arterialWidthM, true, false);
    addLine('arterial', [rotPt(0, -innerSq), rotPt(0, innerSq)], profile.arterialWidthM, true, false);
    const { nomAngles, armTargets, extraGateAngles } = matchExternalApproachesToAxes(
      0.78,
      Math.min(rectHalfW, rectHalfH) * 0.72,
    );
    const innerStarts: [Pt, Pt, Pt, Pt] = [
      rotPt(innerSq, 0),
      rotPt(0, innerSq),
      rotPt(-innerSq, 0),
      rotPt(0, -innerSq),
    ];
    for (let k = 0; k < 4; k++) {
      const nomA = nomAngles[k]!;
      const targetA = armTargets[k] ?? nomA;
      const p3 = rayToRectPerim(targetA);
      const pts = sampleAdaptiveCurve(innerStarts[k]!, nomA, p3, targetA, 12);
      addLine('arterial', pts, profile.arterialWidthM, true, false);
      gatePoints.push({ pos: p3, angleRad: targetA });
    }
    for (const extraA of extraGateAngles) {
      const p3 = rayToRectPerim(extraA);
      const lx = Math.cos(extraA - primaryAxisRad);
      const ly = Math.sin(extraA - primaryAxisRad);
      const tIn = Math.min(
        Math.abs(lx) > 1e-6 ? innerSq / Math.abs(lx) : Infinity,
        Math.abs(ly) > 1e-6 ? innerSq / Math.abs(ly) : Infinity,
      );
      const pIn = rotPt(lx * tIn, ly * tIn);
      addLine('arterial', [pIn, p3], profile.arterialWidthM * 0.94, true, false);
      gatePoints.push({ pos: p3, angleRad: extraA });
    }

    const nX = Math.max(1, Math.min(9, Math.floor((rectHalfW * 0.94) / step)));
    const nY = Math.max(1, Math.min(9, Math.floor((rectHalfH * 0.94) / step)));
    for (let k = -nX; k <= nX; k++) {
      if (k === 0) continue;
      const off = k * step;
      const isMajor = Math.abs(k) % 2 === 0;
      const tier: CityStreetTier = isMajor ? 'secondary' : allowAlley ? 'alley' : 'secondary';
      const w = isMajor ? profile.secondaryWidthM : profile.alleyWidthM;
      addLine(tier, [rotPt(off, -rectHalfH), rotPt(off, rectHalfH)], w, true, false);
    }
    for (let k = -nY; k <= nY; k++) {
      if (k === 0) continue;
      const off = k * step;
      const isMajor = Math.abs(k) % 2 === 0;
      const tier: CityStreetTier = isMajor ? 'secondary' : allowAlley ? 'alley' : 'secondary';
      const w = isMajor ? profile.secondaryWidthM : profile.alleyWidthM;
      addLine(tier, [rotPt(-rectHalfW, off), rotPt(rectHalfW, off)], w, true, false);
    }
  } else {
    const halfSpan = coreOuterRingR;
    // Smooth circular Perimeter Boulevard sized to the unstretched town core
    // (never squeezed inward like a belt, never faceted at z16+, and never shredded on dry land!)
    addArcRing(outerRingR, isVillage ? 32 : 56, 'arterial', profile.arterialWidthM, 0);

    // Adaptive Cardo & Decumanus: keep the orthogonal Roman cross through the central Forum while
    // curving each arm seamlessly to meet real incoming external roads & harbor approaches on the
    // ring road (with 0m offset and exact collinear tangent handoff!).
    const { nomAngles, armTargets, extraGateAngles } = matchExternalApproachesToAxes(
      0.84,
      halfSpan * 0.72,
    );
    const buildArmPts = (k: number): { pts: Pt[]; endPt: Pt; targetA: number } => {
      const nomA = nomAngles[k]!;
      const targetA = armTargets[k] ?? nomA;
      const endPt: Pt = [cx + Math.cos(targetA) * halfSpan, cy + Math.sin(targetA) * halfSpan];
      return { pts: sampleAdaptiveCurve([cx, cy], nomA, endPt, targetA, 14), endPt, targetA };
    };
    // Pair opposite arms (0↔2 primary axis, 1↔3 cross axis) into C1-continuous through-boulevards
    // across the central Forum so there is never a cap seam at (cx, cy).
    for (const [kA, kB] of [
      [0, 2],
      [1, 3],
    ] as const) {
      const a = buildArmPts(kA);
      const b = buildArmPts(kB);
      const isBothStraight = a.pts.length === 2 && b.pts.length === 2;
      const combined: Pt[] = isBothStraight
        ? [a.endPt, b.endPt]
        : [...a.pts.slice().reverse(), ...b.pts.slice(1)];
      addLine('arterial', combined, profile.arterialWidthM, true, false);
      gatePoints.push({ pos: a.endPt, angleRad: a.targetA }, { pos: b.endPt, angleRad: b.targetA });
    }
    // Extra external highway gates not claimed by the 4 main arms converge cleanly into the central Forum
    for (const extraA of extraGateAngles) {
      const endPt: Pt = [cx + Math.cos(extraA) * halfSpan, cy + Math.sin(extraA) * halfSpan];
      addLine('arterial', [[cx, cy], endPt], profile.arterialWidthM * 0.94, true, false);
      gatePoints.push({ pos: endPt, angleRad: extraA });
    }

    const nLines = Math.max(1, Math.min(9, Math.floor((halfSpan * 0.94) / step)));
    for (let k = -nLines; k <= nLines; k++) {
      if (k === 0) continue;
      const off = k * step;
      const chord = Math.sqrt(Math.max(0, halfSpan * halfSpan - off * off));
      if (chord < step * 0.65) continue;
      const isMajor = Math.abs(k) % 2 === 0;
      const tier: CityStreetTier = isMajor ? 'secondary' : allowAlley ? 'alley' : 'secondary';
      const w = isMajor ? profile.secondaryWidthM : profile.alleyWidthM;
      addLine(tier, [rotPt(off, -chord), rotPt(off, chord)], w, true, false);
      addLine(tier, [rotPt(-chord, off), rotPt(chord, off)], w, true, false);
    }
  }
}
