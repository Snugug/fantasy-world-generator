import { type Pt, segmentIntersection } from '../geom-helpers.js';
import { onStationFootprint } from '../station-layout.js';
import type { StreetNetworkAddLine } from './add-line.js';
import type { StreetNetworkAddSpoke } from './add-spoke.js';
import type { StreetNetworkComputeMainRoadComponents } from './compute-main-road-components.js';
import type { StreetNetworkConnectPointToMainRoadNetwork } from './connect-point-to-main-road-network.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import { angularDist } from './raw-street-line.js';

/**
 * Part of `generateStreetNetwork`: `ensureMainRoadConnectivity`, `realGateAngles`, `transitHubAngles`, `matchExternalApproachesToAxes`.
 */
export function streetNetworkEnsureMainRoadConnectivity(
  args: GenerateStreetNetworkArgs, isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, addLinePart: StreetNetworkAddLine,
  addSpokePart: StreetNetworkAddSpoke, computeMainRoadComponentsPart: StreetNetworkComputeMainRoadComponents,
  connectPointToMainRoadNetworkPart: StreetNetworkConnectPointToMainRoadNetwork,
) {
  const { ctx, profile } = args;
  const { baseRadiusM, cx, cy, emittedBridges, innerRingR, primaryAxisRad, rawLines, station } = isInRailEminentDomainPart;
  const { addLine } = addLinePart;
  const { segmentCrossesOceanOrLake, segmentCrossesRiver } = addSpokePart;
  const { computeMainRoadComponents } = computeMainRoadComponentsPart;
  const { segmentHitsStation } = connectPointToMainRoadNetworkPart;
  /**
   * Ensures all emitted arterial/causeway/bridge pieces form a single connected main road network
   * whenever a dry or river-bridgeable link exists between disconnected components.
   */
  const ensureMainRoadConnectivity = (): void => {
    for (let iter = 0; iter < 6; iter++) {
      const { components } = computeMainRoadComponents();
      if (components.length <= 1) break;
      const primary = components[0]!;
      let linkedAny = false;

      for (let ci = 1; ci < components.length; ci++) {
        const comp = components[ci]!;
        let bestPair: { a: Pt; b: Pt; dist: number; crossesRiv: boolean } | null = null;
        for (const smallIdx of comp) {
          const ptsS = rawLines[smallIdx]!.pts;
          // Sample endpoints and midpoint of each piece in the isolated component
          const sampleS: Pt[] =
            ptsS.length >= 3
              ? [ptsS[0]!, ptsS[ptsS.length >> 1]!, ptsS[ptsS.length - 1]!]
              : [ptsS[0]!, ptsS[ptsS.length - 1]!];
          for (const ps of sampleS) {
            for (const mainIdx of primary) {
              const ptsM = rawLines[mainIdx]!.pts;
              for (let j = 0; j < ptsM.length - 1; j++) {
                const m0 = ptsM[j]!;
                const m1 = ptsM[j + 1]!;
                const sdx = m1[0] - m0[0];
                const sdy = m1[1] - m0[1];
                const l2 = sdx * sdx + sdy * sdy;
                if (l2 < 1e-4) continue;
                const u = Math.max(0, Math.min(1, ((ps[0] - m0[0]) * sdx + (ps[1] - m0[1]) * sdy) / l2));
                const jx = m0[0] + u * sdx;
                const jy = m0[1] + u * sdy;
                const d = Math.hypot(jx - ps[0], jy - ps[1]);
                if (d > baseRadiusM * 0.95) continue;
                const prevScore = bestPair ? bestPair.dist + (bestPair.crossesRiv ? 160 : 0) : Infinity;
                if (d >= prevScore) continue;
                if (segmentCrossesOceanOrLake(ps, [jx, jy])) continue;
                // Not over the station: its approach is laid from the forecourt (section 7), and
                // streets meet the railway only where the crossing pass draws a bridge or level
                // crossing over a street it finds there, never one laid along the tracks.
                if (segmentHitsStation(ps, [jx, jy], profile.arterialWidthM * 0.46 + 2)) continue;
                const crossesRiv = segmentCrossesRiver(ps, [jx, jy]);
                const effScore = d + (crossesRiv ? 160 : 0);
                if (effScore < prevScore) {
                  bestPair = { a: ps, b: [jx, jy], dist: d, crossesRiv };
                }
              }
            }
          }
        }
        if (bestPair && bestPair.dist > 4) {
          const before = rawLines.length;
          const beforeBr = emittedBridges.length;
          // End cleanly at both receiving road centerlines (0m overshoot -> zero stub poking through)
          addLine('arterial', [bestPair.a, bestPair.b], profile.arterialWidthM * 0.92, true, false, true);
          if (rawLines.length > before || emittedBridges.length > beforeBr) {
            linkedAny = true;
          } else if (bestPair.crossesRiv && bestPair.dist >= 8 && bestPair.dist <= 420) {
            // Endpoints sit directly on opposite river banks (leaving < 6 m dry bank on one side for
            // addLine's bank-length threshold): emit a bank-to-bank bridge directly.
            const bdx = bestPair.b[0] - bestPair.a[0];
            const bdy = bestPair.b[1] - bestPair.a[1];
            const span = Math.hypot(bdx, bdy);
            const ux = bdx / span;
            const uy = bdy / span;
            const abut = 4.5;
            const b0: Pt = [bestPair.a[0] - ux * abut, bestPair.a[1] - uy * abut];
            const b1: Pt = [bestPair.b[0] + ux * abut, bestPair.b[1] + uy * abut];
            const mid: Pt = [(bestPair.a[0] + bestPair.b[0]) * 0.5, (bestPair.a[1] + bestPair.b[1]) * 0.5];
            const conflict = emittedBridges.some((br) => {
              const e0 = br.pts[0]!;
              const e1 = br.pts[1]!;
              return Math.hypot(br.mid[0] - mid[0], br.mid[1] - mid[1]) < 18 || segmentIntersection(b0[0], b0[1], b1[0], b1[1], e0[0], e0[1], e1[0], e1[1]) !== null;
            });
            if (!conflict) {
              emittedBridges.push({ tier: 'bridge', pts: [b0, b1], widthM: profile.arterialWidthM * 0.92, mid });
              linkedAny = true;
            }
          }
        } else if (!bestPair && station) {
          // If the rail station sits directly between an isolated external-gate component and the
          // primary road network, route a clean 2-segment bypass around the nearer clear throat end.
          const throatWaypoints: Pt[] = [];
          const halfPad = profile.arterialWidthM * 0.46 + 4;
          for (const [sign, endM] of [
            [-1, station.throatEndsM.a],
            [1, station.throatEndsM.b],
          ] as const) {
            const reach = Math.max(40, endM) + 28;
            for (const latOff of [0, 26, -26, 48, -48]) {
              const wx = station.hub[0] + station.u[0] * sign * reach + station.l[0] * latOff;
              const wy = station.hub[1] + station.u[1] * sign * reach + station.l[1] * latOff;
              if (!ctx.isDry(wx, wy, 2)) continue;
              if (onStationFootprint(station, wx, wy, halfPad)) continue;
              throatWaypoints.push([wx, wy]);
            }
          }
          let bestBypass: { a: Pt; wp: Pt; b: Pt; score: number } | null = null;
          for (const smallIdx of comp) {
            const ptsS = rawLines[smallIdx]!.pts;
            const sampleS: Pt[] = [ptsS[0]!, ptsS[ptsS.length - 1]!];
            for (const ps of sampleS) {
              for (const wp of throatWaypoints) {
                const d1 = Math.hypot(wp[0] - ps[0], wp[1] - ps[1]);
                if (d1 > baseRadiusM * 0.9 || (bestBypass && d1 >= bestBypass.score)) continue;
                if (segmentCrossesOceanOrLake(ps, wp)) continue;
                if (segmentHitsStation(ps, wp, halfPad)) continue;
                const r1 = segmentCrossesRiver(ps, wp) ? 160 : 0;
                for (const mainIdx of primary) {
                  const ptsM = rawLines[mainIdx]!.pts;
                  for (let j = 0; j < ptsM.length - 1; j++) {
                    const m0 = ptsM[j]!;
                    const m1 = ptsM[j + 1]!;
                    const sdx = m1[0] - m0[0];
                    const sdy = m1[1] - m0[1];
                    const l2 = sdx * sdx + sdy * sdy;
                    if (l2 < 1e-4) continue;
                    const u = Math.max(0, Math.min(1, ((wp[0] - m0[0]) * sdx + (wp[1] - m0[1]) * sdy) / l2));
                    const jx = m0[0] + u * sdx;
                    const jy = m0[1] + u * sdy;
                    const d2 = Math.hypot(jx - wp[0], jy - wp[1]);
                    const score = d1 + d2 + r1 + (segmentCrossesRiver(wp, [jx, jy]) ? 160 : 0);
                    if (bestBypass && score >= bestBypass.score) continue;
                    if (segmentCrossesOceanOrLake(wp, [jx, jy])) continue;
                    if (segmentHitsStation(wp, [jx, jy], halfPad)) continue;
                    bestBypass = { a: ps, wp, b: [jx, jy], score };
                  }
                }
              }
            }
          }
          if (bestBypass) {
            const before = rawLines.length;
            const beforeBr = emittedBridges.length;
            addLine('arterial', [bestBypass.a, bestBypass.wp, bestBypass.b], profile.arterialWidthM * 0.92, true, false, true);
            if (rawLines.length > before || emittedBridges.length > beforeBr) linkedAny = true;
          }
        }
      }
      if (!linkedAny) break;
    }
  };
  // Collect real gate angles & transit hub angles so radial patterns never lay duplicate spokes right beside hubs
  const realGateAngles: number[] = ctx.roadGateEntries.map((g) => g.angleRad);
  const transitHubAngles: number[] = [];
  for (const hPt of [
    ctx.transitHubs.teleportHubMeters,
    ctx.transitHubs.skyportHubMeters,
    ctx.transitHubs.railHubMeters,
    ctx.harborWaterfront?.anchorPoint ?? null,
  ]) {
    if (!hPt) continue;
    const hd = Math.hypot(hPt[0] - cx, hPt[1] - cy);
    if (hd > innerRingR + 18) transitHubAngles.push(Math.atan2(hPt[1] - cy, hPt[0] - cx));
  }
  // Assign real external highway gates & harbor approaches onto the 4 cardinal cross arms of
  // geometric grid / axial cities so internal main avenues adapt naturally to external roads
  // instead of looking stamped on at a fixed rotation with offset stubs.
  const matchExternalApproachesToAxes = (
    maxSnapRad: number,
    minHarborDistM: number,
  ): {
    nomAngles: [number, number, number, number];
    armTargets: [number | null, number | null, number | null, number | null];
    extraGateAngles: number[];
  } => {
    const nomAngles: [number, number, number, number] = [
      primaryAxisRad,
      primaryAxisRad + Math.PI * 0.5,
      primaryAxisRad + Math.PI,
      primaryAxisRad - Math.PI * 0.5,
    ];
    const armTargets: [number | null, number | null, number | null, number | null] = [
      null,
      null,
      null,
      null,
    ];

    interface ExtApproach {
      angleRad: number;
      kind: 'gate' | 'harbor';
    }
    const gates: ExtApproach[] = ctx.roadGateEntries.map((g) => ({
      angleRad: Math.atan2(g.pos[1] - cy, g.pos[0] - cx),
      kind: 'gate',
    }));
    // Sort gates by closest alignment to any nominal arm so naturally-aligned gates claim their exact arm first
    gates.sort((a, b) => {
      const da = Math.min(...nomAngles.map((na) => angularDist(a.angleRad, na)));
      const db = Math.min(...nomAngles.map((na) => angularDist(b.angleRad, na)));
      return da - db;
    });

    const extraGateAngles: number[] = [];
    const pickArm = (angleRad: number): number => {
      let bestK = -1;
      let bestScore = Infinity;
      for (let k = 0; k < 4; k++) {
        if (armTargets[k] !== null) continue;
        const d = angularDist(angleRad, nomAngles[k]!);
        if (d > maxSnapRad) continue;
        // When two arms are nearly tied (e.g., harbor at ~45 deg between SW and SE), prefer the
        // cross axis (arms 1 & 3) so the primary straight through-axis (arms 0 & 2) remains unbroken.
        const crossBonus = k === 1 || k === 3 ? -0.14 : 0;
        const score = d + crossBonus;
        if (score < bestScore) {
          bestScore = score;
          bestK = k;
        }
      }
      return bestK;
    };

    for (const g of gates) {
      const k = pickArm(g.angleRad);
      if (k >= 0) {
        armTargets[k] = g.angleRad;
      } else {
        extraGateAngles.push(g.angleRad);
      }
    }

    if (ctx.harborWaterfront) {
      const { anchorPoint, waterNormal } = ctx.harborWaterfront;
      const px = anchorPoint[0] - waterNormal[0] * 16;
      const py = anchorPoint[1] - waterNormal[1] * 16;
      if (Math.hypot(px - cx, py - cy) >= minHarborDistM) {
        const hAng = Math.atan2(py - cy, px - cx);
        const k = pickArm(hAng);
        if (k >= 0) {
          armTargets[k] = hAng;
        }
      }
    }

    return { nomAngles, armTargets, extraGateAngles };
  };
  return { ensureMainRoadConnectivity, matchExternalApproachesToAxes, realGateAngles, transitHubAngles };
}

export type StreetNetworkEnsureMainRoadConnectivity = ReturnType<typeof streetNetworkEnsureMainRoadConnectivity>;
