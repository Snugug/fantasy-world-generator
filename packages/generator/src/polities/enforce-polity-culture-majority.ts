// `enforcePolityCultureMajority`.
import { BIOMES, isLivingCulture, PIN_CULTURE, type Polity, type Settlement, type WorldState } from '@fantasy-maps/core';

export function enforcePolityCultureMajority(
  state: WorldState,
  polities: readonly Polity[],
  settlements: readonly Settlement[],
  bestCost: Float64Array,
): void {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const validCultureIds = new Set<number>(
    state.cultures.filter(isLivingCulture).map((c) => c.id),
  );
  if (validCultureIds.size === 0) {
    for (const c of state.cultures) validCultureIds.add(c.id);
  }
  if (validCultureIds.size === 0) return;

  const settlementById = new Map<number, Settlement>(settlements.map((s) => [s.id, s]));
  const claimedByPolity = new Map<number, number[]>();

  for (let c = 0; c < n; c++) {
    if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
    const pid = cells.polityId[c]!;
    if (pid <= 0) continue;
    let list = claimedByPolity.get(pid);
    if (!list) {
      list = [];
      claimedByPolity.set(pid, list);
    }
    list.push(c);
  }

  for (const p of polities) {
    if (p.pinned) continue;
    const claimed = claimedByPolity.get(p.id);
    if (!claimed || claimed.length === 0) continue;

    const cultureCounts = new Map<number, number>();
    let pluralityCultureId = 0;
    let pluralityCount = 0;
    for (const c of claimed) {
      const cid = cells.cultureId[c]!;
      if (cid <= 0) continue;
      const next = (cultureCounts.get(cid) ?? 0) + 1;
      cultureCounts.set(cid, next);
      if (next > pluralityCount || (next === pluralityCount && cid < pluralityCultureId)) {
        pluralityCount = next;
        pluralityCultureId = cid;
      }
    }

    if (p.dominantCultureId <= 0 || !validCultureIds.has(p.dominantCultureId)) {
      const cap = settlementById.get(p.capitalSettlementId);
      const capCulture = cap ? cells.cultureId[cap.cellId]! : 0;
      if (capCulture > 0 && validCultureIds.has(capCulture)) {
        p.dominantCultureId = capCulture;
      } else if (pluralityCultureId > 0 && validCultureIds.has(pluralityCultureId)) {
        p.dominantCultureId = pluralityCultureId;
      }
    }

    const domId = p.dominantCultureId;
    if (domId <= 0) continue;

    const total = claimed.length;
    const domCount = cultureCounts.get(domId) ?? 0;
    if (domCount * 2 <= total) {
      const targetCount = Math.min(total, Math.floor(total * 0.54) + 1);
      const flippable = claimed.filter(
        (c) => cells.cultureId[c] !== domId && (cells.pinnedMask[c]! & PIN_CULTURE) === 0,
      );
      const isRefugium = (c: number): number => {
        const elev = cells.elevationMeters[c]!;
        const b = BIOMES[cells.biomeId[c]!]!;
        if (
          elev > 750 ||
          b === 'alpine' ||
          b === 'wetland' ||
          b === 'boreal-forest' ||
          b === 'temperate-rainforest' ||
          b === 'tropical-rainforest'
        ) {
          return 2;
        }
        if (cells.substrateStrength[c]! >= 120) return 1;
        return 0;
      };
      flippable.sort((a, b) => {
        const ra = isRefugium(a);
        const rb = isRefugium(b);
        if (ra !== rb) return ra - rb;
        return bestCost[a]! !== bestCost[b]! ? bestCost[a]! - bestCost[b]! : a - b;
      });
      const toFlip = Math.min(flippable.length, targetCount - domCount);
      for (let i = 0; i < toFlip; i++) {
        const cell = flippable[i]!;
        const prevCid = cells.cultureId[cell]!;
        if (prevCid > 0 && prevCid !== domId && 145 > cells.substrateStrength[cell]!) {
          cells.substrateCultureId[cell] = prevCid;
          cells.substrateStrength[cell] = 145;
        }
        cells.cultureId[cell] = domId;
      }
      if (
        (domCount + toFlip) * 2 <= total &&
        pluralityCultureId > 0 &&
        validCultureIds.has(pluralityCultureId) &&
        pluralityCount * 2 > total
      ) {
        p.dominantCultureId = pluralityCultureId;
      }
    }
  }
}
