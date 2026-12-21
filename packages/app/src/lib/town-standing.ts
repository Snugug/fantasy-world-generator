import { TRADE_GOOD_SPECS, type SettlementScaleBand, type TradeGood } from '@fantasy-maps/core';

/**
 * How to say how rich a town is (owner, 2026-11-25). The generator's `prosperity` (income per
 * person on a fixed curve, road-economy.ts) means nothing to a reader as a number, so the inspector
 * gives a verdict against the other towns of the same world, and the reason: what the town sells
 * and what it has to buy.
 */

/** Five wealth buckets, poorest first: the fifths of this world's towns by income per person. */
export const WEALTH_BUCKETS = ['Poor', 'Modest', 'Comfortable', 'Prosperous', 'Rich'] as const;
export type WealthBucket = (typeof WEALTH_BUCKETS)[number];

/**
 * The bucket of a town whose income per person is `value`, among the world's towns (`all`, the town
 * included): the poorest fifth of towns are Poor, the richest fifth Rich. Towns with the same
 * income share a bucket.
 */
export function wealthBucket(value: number, all: readonly number[]): WealthBucket {
  const poorer = all.filter((v) => v < value).length;
  const fifth = all.length > 0 ? Math.floor((poorer / all.length) * WEALTH_BUCKETS.length) : 2;
  return WEALTH_BUCKETS[Math.min(WEALTH_BUCKETS.length - 1, fifth)]!;
}

const VALUE_WEIGHT: Readonly<Record<'bulk' | 'medium' | 'high', number>> = {
  bulk: 1,
  medium: 3,
  high: 10,
};

function tradeGoodWeightAndFloor(good: string): { weight: number; minTonnes: number } {
  const spec = TRADE_GOOD_SPECS[good as TradeGood];
  if (!spec) return { weight: 1, minTonnes: 1 };
  const weight = VALUE_WEIGHT[spec.valueToWeight];
  // High-value goods (gems, spices, silk, wine, olive oil, textiles, metalware) trade meaningfully
  // in much smaller tonnages than bulk grain, timber, or stone.
  const minTonnes = spec.valueToWeight === 'high' ? 0.08 : 1;
  return { weight, minTonnes };
}

/**
 * The goods a town sells (it makes more than it uses) and buys (it uses more than it makes), each
 * list led by the largest trade value (tonnes × value class) and cut to `most`. Trivial amounts
 * count as neither.
 */
export function townTrade<G extends string>(
  surplusDeficit: Partial<Record<G, number>>,
  most = 3,
): { sells: G[]; buys: G[] } {
  const goods = (Object.entries(surplusDeficit) as Array<[G, number | undefined]>).map(([g, t]) => {
    const tonnes = t ?? 0;
    const { weight, minTonnes } = tradeGoodWeightAndFloor(g);
    return [g, tonnes, tonnes * weight, minTonnes] as const;
  });
  const top = (sign: 1 | -1): G[] =>
    goods
      .filter(([, t, , minT]) => t * sign >= minT)
      .sort((a, b) => b[2] * sign - a[2] * sign || a[0].localeCompare(b[0]))
      .slice(0, most)
      .map(([g]) => g);
  return { sells: top(1), buys: top(-1) };
}


/**
 * How each line of work is named: on its own where it clearly leads a town's economy (`alone`, with
 * the place's noun where `{place}` stands), and beside another where two lead together (`joint`).
 */
const SECTOR_NAMES: Record<string, { alone: string; joint: string }> = {
  'crop-farming': { alone: 'Farming {place}', joint: 'farming' },
  livestock: { alone: 'Herding {place}', joint: 'herding' },
  fishing: { alone: 'Fishing {place}', joint: 'fishing' },
  forestry: { alone: 'Logging {place}', joint: 'logging' },
  mining: { alone: 'Mining {place}', joint: 'mining' },
  quarrying: { alone: 'Quarry {place}', joint: 'quarrying' },
  craftwork: { alone: 'Craft {place}', joint: 'craft' },
  metallurgy: { alone: 'Smelting {place}', joint: 'smelting' },
  textiles: { alone: 'Weaving {place}', joint: 'weaving' },
  shipbuilding: { alone: 'Shipyard {place}', joint: 'shipbuilding' },
  masonry: { alone: "Masons' {place}", joint: 'masonry' },
  'overland-trade': { alone: 'Crossroads {place}', joint: 'road trade' },
  'maritime-trade': { alone: 'Port {place}', joint: 'sea trade' },
  administration: { alone: 'Administrative {place}', joint: 'government' },
  finance: { alone: 'Banking {place}', joint: 'banking' },
  pilgrimage: { alone: 'Pilgrim {place}', joint: 'pilgrimage' },
  scholarship: { alone: 'University {place}', joint: 'scholarship' },
  garrison: { alone: 'Garrison {place}', joint: 'garrison' },
};

/** A line of work leads a town alone when its share of the economy is at least this many times the next one's. */
const CLEAR_LEAD = 1.25;

/**
 * What kind of place a town is by how it earns its living (owner, 2026-11-25: "trade crossroads",
 * "mining town"): the line of work with the largest share of its economy, or the two largest where
 * neither clearly leads, then the place's size band as the generator sets it (village, town, city,
 * metropolis: `resolveSettlementScaleBand`, which also decides its walls and street plan, so the
 * word matches what the map draws). Null where the town has no recorded economy.
 */
export function townCharacter(sectors: Partial<Record<string, number>>, place: SettlementScaleBand): string | null {
  const ranked = Object.entries(sectors)
    .filter((e): e is [string, number] => (e[1] ?? 0) > 0 && e[0] in SECTOR_NAMES)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const first = ranked[0];
  if (!first) return null;
  const second = ranked[1];
  if (!second || first[1] >= CLEAR_LEAD * second[1]) return SECTOR_NAMES[first[0]]!.alone.replace('{place}', place);
  const pair = new Set([first[0], second[0]]);
  if (pair.has('overland-trade') && pair.has('maritime-trade')) return `Trading ${place} by road and sea`;
  const a = SECTOR_NAMES[first[0]]!.joint;
  const b = SECTOR_NAMES[second[0]]!.joint;
  return `${a.charAt(0).toUpperCase()}${a.slice(1)} and ${b} ${place}`;
}

/**
 * One line for how rich a town is and how it earns its living (owner, 2026-11-25: "Comfortable
 * logging and farming town"): the wealth bucket, then the kind of place. The bucket alone where the
 * town has no recorded economy.
 */
export function townSummary(bucket: WealthBucket, character: string | null): string {
  if (!character) return bucket;
  return `${bucket} ${character.charAt(0).toLowerCase()}${character.slice(1)}`;
}
