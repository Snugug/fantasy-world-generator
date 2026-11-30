// `normalizeSettlementShares`.
import { detPow } from '../det-math.js';
import { EXCLUSIVITY_EXPONENT } from './ecological-compatibility.js';
import type { Religion, WorldState } from '@fantasy-maps/core';

export function normalizeSettlementShares(
  state: WorldState,
  religions: readonly Religion[],
  raw: readonly Float64Array[],
  writeToSettlements: boolean,
): Array<Record<number, number>> {
  const { settlements, polities } = state;
  const polityById = new Map(polities.map((p) => [p.id, p]));
  const result: Array<Record<number, number>> = new Array(settlements.length);
  const rCount = religions.length;

  for (let i = 0; i < settlements.length; i++) {
    const s = settlements[i]!;
    if (writeToSettlements && s.pinned && Object.keys(s.religionShares).length > 0) {
      result[i] = { ...s.religionShares };
      continue;
    }

    const pol = polityById.get(s.polityId);
    const weights = new Float64Array(rCount);
    let total = 0;
    let maxRaw = 0;
    for (let ri = 0; ri < rCount; ri++) {
      if (raw[i]![ri]! > maxRaw) maxRaw = raw[i]![ri]!;
    }
    const minRawThreshold = Math.min(0.04, maxRaw * 0.15);
    for (let ri = 0; ri < rCount; ri++) {
      const v = raw[i]![ri]!;
      if (v <= 0 || v < minRawThreshold) continue;
      const exp = EXCLUSIVITY_EXPONENT[religions[ri]!.exclusivity];
      const w = detPow(v, exp);
      weights[ri] = w;
      total += w;
    }

    // Fallback: if all scores underflowed to 0, assign 100% to polity state religion or first non-mystery
    if (total <= 1e-12) {
      const fallbackId =
        pol?.stateReligionId ?? religions.find((r) => r.form !== 'mystery')?.id ?? religions[0]?.id ?? 1;
      const shares = { [fallbackId]: 1 };
      result[i] = shares;
      if (writeToSettlements) s.religionShares = shares;
      continue;
    }

    // Initial normalized shares + mystery cap (5..25% unless state-adopted)
    const shares = new Float64Array(rCount);
    let cappedTotal = 0;
    let uncappedTotal = 0;
    for (let ri = 0; ri < rCount; ri++) {
      const sh = weights[ri]! / total;
      const r = religions[ri]!;
      if (r.form === 'mystery' && pol?.stateReligionId !== r.id) {
        const cap = Math.min(0.25, Math.max(0.05, 0.08 + s.economy.inequality * 0.22));
        if (sh > cap) {
          shares[ri] = cap;
          cappedTotal += cap;
          continue;
        }
      }
      shares[ri] = sh;
      uncappedTotal += sh;
    }
    if (cappedTotal > 0 && uncappedTotal > 1e-9) {
      const scale = (1 - cappedTotal) / uncappedTotal;
      for (let ri = 0; ri < rCount; ri++) {
        const r = religions[ri]!;
        if (r.form === 'mystery' && pol?.stateReligionId !== r.id && shares[ri]! >= 0.05) {
          const cap = Math.min(0.25, Math.max(0.05, 0.08 + s.economy.inequality * 0.22));
          if (Math.abs(shares[ri]! - cap) < 1e-9) continue;
        }
        shares[ri] = shares[ri]! * scale;
      }
    }

    // Drop dust (< 0.03), always keeping at least the single strongest faith
    let bestIdx = 0;
    for (let ri = 1; ri < rCount; ri++) {
      if (shares[ri]! > shares[bestIdx]!) bestIdx = ri;
    }
    let keptSum = 0;
    for (let ri = 0; ri < rCount; ri++) {
      if (ri !== bestIdx && shares[ri]! < 0.03) {
        shares[ri] = 0;
      } else {
        keptSum += shares[ri]!;
      }
    }

    // Re-enforce mystery cap so mystery orders stay true minorities (never #1 plurality unless state-adopted)
    const out: Record<number, number> = {};
    let roundedSum = 0;
    let topRid = religions[bestIdx]!.id;
    let topVal = -1;
    const entries: Array<{ rid: number; val: number; isCappedMystery: boolean }> = [];

    for (let ri = 0; ri < rCount; ri++) {
      if (shares[ri]! <= 0) continue;
      const r = religions[ri]!;
      let val = shares[ri]! / keptSum;
      const isCappedMystery = r.form === 'mystery' && pol?.stateReligionId !== r.id;
      if (isCappedMystery && val > 0.25) val = 0.25;
      entries.push({ rid: r.id, val, isCappedMystery });
    }

    // Ensure non-state mystery orders stay true minorities (never #1 plurality, and combined <= 25%)
    const maxNonMyst = entries
      .filter((e) => !e.isCappedMystery)
      .reduce((m, e) => (e.val > m ? e.val : m), 0);
    if (maxNonMyst > 0) {
      let totalMyst = 0;
      for (const e of entries) {
        if (e.isCappedMystery) {
          if (e.val > maxNonMyst * 0.8) {
            e.val = Math.min(0.25, maxNonMyst * 0.8);
          }
          totalMyst += e.val;
        }
      }
      if (totalMyst > 0.25) {
        const mScale = 0.25 / totalMyst;
        for (const e of entries) {
          if (e.isCappedMystery) e.val *= mScale;
        }
      }
    }

    // Re-normalize non-mystery entries if any mystery was clamped to 0.25
    const entrySum = entries.reduce((acc, e) => acc + e.val, 0);
    if (Math.abs(entrySum - 1) > 1e-9) {
      const nonMystSum = entries.filter((e) => !e.isCappedMystery).reduce((acc, e) => acc + e.val, 0);
      const mystSum = entrySum - nonMystSum;
      if (nonMystSum > 1e-9) {
        const scale = (1 - mystSum) / nonMystSum;
        for (const e of entries) {
          if (!e.isCappedMystery) e.val *= scale;
        }
      } else {
        for (const e of entries) e.val /= entrySum;
      }
    }

    for (const e of entries) {
      const rounded = Math.round(e.val * 10_000) / 10_000;
      out[e.rid] = rounded;
      roundedSum += rounded;
      if (!e.isCappedMystery && rounded > topVal) {
        topVal = rounded;
        topRid = e.rid;
      }
    }
    if (topVal < 0) topRid = entries[0]!.rid;
    const residual = Math.round((1 - roundedSum) * 10_000) / 10_000;
    if (residual !== 0) {
      out[topRid] = Math.round((out[topRid]! + residual) * 10_000) / 10_000;
    }

    result[i] = out;
    if (writeToSettlements) s.religionShares = out;
  }

  return result;
}
