import type { StreetNetworkAddSpoke } from './add-spoke.js';
import type { StreetNetworkEnsureMainRoadConnectivity } from './ensure-main-road-connectivity.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import { angularDist } from './raw-street-line.js';

/** Part of `generateStreetNetwork`: the block at `outerFracs`, `ringRadii`, `spokeAngles`, `targetSpokes`. */
export function streetNetworkOuterFracs(
  args: GenerateStreetNetworkArgs, isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, addSpokePart: StreetNetworkAddSpoke,
  ensureMainRoadConnectivityPart: StreetNetworkEnsureMainRoadConnectivity,
): void {
  const { profile, rng } = args;
  const { allowAlley, baseRadiusM, innerRingR, isVillage, outerRingR, primaryAxisRad, scaleBand } = isInRailEminentDomainPart;
  const { addArcRing, addArcSegment, addSpoke, pattern } = addSpokePart;
  const { realGateAngles, transitHubAngles } = ensureMainRoadConnectivityPart;
  // 1. Inner Ring Boulevard encircling the civic core — all gate avenues & radial streets feed here!
  addArcRing(innerRingR, isVillage ? 18 : 28, 'arterial', profile.arterialWidthM, 0.02);
  // 2. Concentric neighborhood ring boulevards strictly inside outer wall
  const outerFracs = isVillage ? [0.58] : scaleBand === 'town' ? [0.46, 0.72] : [0.42, 0.60, 0.76];
  const ringRadii = [innerRingR, ...outerFracs.map((f) => baseRadiusM * f)];
  for (let r = 1; r < ringRadii.length; r++) {
    addArcRing(ringRadii[r]!, isVillage ? 20 : 32, 'secondary', profile.secondaryWidthM, 0.025);
  }
  // 3. Connected radial neighborhood streets filling gaps between real Gate Avenues (innerRing -> outerRing)
  const spokeAngles: number[] = [...realGateAngles];
  const targetSpokes = isVillage ? 5 : scaleBand === 'town' ? 8 : scaleBand === 'city' ? 10 : 12;
  for (let i = 0; spokeAngles.length < targetSpokes && i < targetSpokes * 3; i++) {
    const cand = primaryAxisRad + (i / targetSpokes) * Math.PI * 2;
    if (
      !spokeAngles.some((a) => angularDist(a, cand) < 0.42) &&
      !transitHubAngles.some((a) => angularDist(a, cand) < 0.28)
    ) {
      spokeAngles.push(cand);
      const curve = pattern === 'cul-de-sac-tree' ? rng.range(-0.06, 0.06) : rng.range(-0.04, 0.04);
      addSpoke(cand, innerRingR, outerRingR, 'secondary', profile.secondaryWidthM, curve, true);
    }
  }
  spokeAngles.sort((a, b) => a - b);
  // 4. Connected sub-block lanes spanning strictly from ring to ring or spoke to spoke (ZERO floating sticks!)
  if (allowAlley && spokeAngles.length >= 3) {
    for (let i = 0; i < spokeAngles.length; i++) {
      const a0 = spokeAngles[i]!;
      const a1 = spokeAngles[(i + 1) % spokeAngles.length]!;
      let gap = a1 - a0;
      if (gap <= 0) gap += Math.PI * 2;
      if (gap > 0.36) {
        const midA = a0 + gap * 0.5;
        const rStart = ringRadii[0]!;
        const rEnd = ringRadii[ringRadii.length - 1]!;
        addSpoke(midA, rStart, rEnd, 'alley', profile.alleyWidthM * 1.1, 0, true);
      }
      // Mid-ring cross-block arc connectors cleanly terminating at spoke a0 and spoke a1
      for (let r = 0; r < ringRadii.length - 1; r++) {
        const midR = (ringRadii[r]! + ringRadii[r + 1]!) * 0.5;
        if (gap * midR > profile.blockSizeM * 0.75) {
          addArcSegment(midR, a0, a1, 'alley', profile.alleyWidthM);
        }
      }
    }
  }
}
