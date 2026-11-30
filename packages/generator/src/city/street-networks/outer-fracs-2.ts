import type { StreetNetworkAddSpoke } from './add-spoke.js';
import type { StreetNetworkEnsureMainRoadConnectivity } from './ensure-main-road-connectivity.js';
import type { GenerateStreetNetworkArgs } from './generate-street-network-args.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import { angularDist } from './raw-street-line.js';

/** Part of `generateStreetNetwork`: the block at `outerFracs`, `ringRadii`, `spokeAngles`, `targetSpokes`. */
export function streetNetworkOuterFracs2(
  args: GenerateStreetNetworkArgs, isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, addSpokePart: StreetNetworkAddSpoke,
  ensureMainRoadConnectivityPart: StreetNetworkEnsureMainRoadConnectivity,
): void {
  const { profile } = args;
  const { allowAlley, baseRadiusM, innerRingR, isVillage, outerRingR, primaryAxisRad } = isInRailEminentDomainPart;
  const { addArcRing, addSpoke } = addSpokePart;
  const { realGateAngles, transitHubAngles } = ensureMainRoadConnectivityPart;
  // Dry coastal / riverine lotus rings strictly clipped to dry land (ZERO lines in ocean or river!)
  addArcRing(innerRingR, 28, 'causeway', profile.arterialWidthM, 0.02);
  const outerFracs = isVillage ? [0.56] : [0.42, 0.58, 0.74];
  const ringRadii = [innerRingR, ...outerFracs.map((f) => baseRadiusM * f)];
  for (let r = 1; r < ringRadii.length; r++) {
    addArcRing(ringRadii[r]!, 30, 'secondary', profile.secondaryWidthM, 0.025);
  }
  const spokeAngles: number[] = [...realGateAngles];
  const targetSpokes = isVillage ? 6 : 8;
  for (let i = 0; spokeAngles.length < targetSpokes && i < targetSpokes * 3; i++) {
    const cand = primaryAxisRad + (i / targetSpokes) * Math.PI * 2;
    if (
      !spokeAngles.some((a) => angularDist(a, cand) < 0.45) &&
      !transitHubAngles.some((a) => angularDist(a, cand) < 0.28)
    ) {
      spokeAngles.push(cand);
      addSpoke(
        cand,
        innerRingR,
        outerRingR,
        i % 2 === 0 ? 'causeway' : 'secondary',
        i % 2 === 0 ? profile.arterialWidthM : profile.secondaryWidthM,
        0,
        true,
      );
    }
  }
  for (const ha of transitHubAngles) {
    if (!spokeAngles.some((a) => angularDist(a, ha) < 0.25)) spokeAngles.push(ha);
  }
  spokeAngles.sort((a, b) => a - b);
  if (allowAlley && spokeAngles.length >= 3) {
    const alleyStartR = ringRadii.length >= 2 ? ringRadii[1]! : ringRadii[0]!;
    const alleyEndR = ringRadii[ringRadii.length - 1]!;
    for (let i = 0; i < spokeAngles.length; i++) {
      const a0 = spokeAngles[i]!;
      const a1 = spokeAngles[(i + 1) % spokeAngles.length]!;
      let gap = a1 - a0;
      if (gap <= 0) gap += Math.PI * 2;
      if (gap > 0.42) {
        addSpoke(a0 + gap * 0.5, alleyStartR, alleyEndR, 'alley', profile.alleyWidthM);
      }
    }
  }
}
