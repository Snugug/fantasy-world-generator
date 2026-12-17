// Settlement rules from the design spec
// (docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md, section 4):
// every generated settlement has people, a closed boundary, shares that add up to 1, a trade
// balance equal to production minus demand, and institutions and wards that point at each other.
// If one fails, fix the generator or change the spec first. Do not edit a value to match the output.
import { describe, expect, it } from 'vitest';
import type { Settlement } from '@fantasy-maps/core';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';

const WORLDS = ['continents-2026', 'archipelago-7'] as const;

/** Problems with one share table: a negative or non-finite share, or a total other than 1. */
function shareProblems(label: string, shares: Record<string, number> | undefined, tolerance: number): string[] {
  const entries = Object.entries(shares ?? {});
  if (entries.length === 0) return [`no ${label}`];
  const bad = entries.filter(([, v]) => !(Number.isFinite(v) && v >= 0)).map(([id, v]) => `${label} ${id} is ${v}`);
  const sum = entries.reduce((acc, [, v]) => acc + v, 0);
  return Math.abs(sum - 1) <= tolerance ? bad : [...bad, `${label} add up to ${sum}`];
}

function economyProblems({ economy }: Settlement): string[] {
  const out: string[] = [];
  if (!(Number.isFinite(economy.tradeThroughput) && economy.tradeThroughput >= 0)) out.push(`trade throughput ${economy.tradeThroughput}`);
  const production = economy.production as Record<string, number | undefined>;
  const demand = economy.demand as Record<string, number | undefined>;
  for (const [good, v] of Object.entries(production)) if (v !== undefined && !(v >= 0)) out.push(`makes ${v} ${good}`);
  for (const [good, v] of Object.entries(demand)) if (v !== undefined && !(v >= 0)) out.push(`uses ${v} ${good}`);
  for (const [good, balance] of Object.entries(economy.surplusDeficit as Record<string, number | undefined>)) {
    const made = production[good];
    const used = demand[good];
    if (balance === undefined || made === undefined || used === undefined) continue;
    if (!(Math.abs(balance - (made - used)) <= 1e-3)) out.push(`${good} balance ${balance}, made ${made} used ${used}`);
  }
  return out;
}

function settlementProblems(s: Settlement): string[] {
  const out: string[] = [];
  if (!(s.population > 0)) out.push(`population ${s.population}`);
  if (s.boundaryPolygon.length < 4) out.push(`boundary of ${s.boundaryPolygon.length} points`);
  out.push(...shareProblems('wealth shares', s.economy.wealthShares, 1e-3));
  out.push(...shareProblems('religion shares', s.religionShares, 1e-3));
  out.push(...shareProblems('language shares', s.languageShares, 1e-3));
  out.push(...shareProblems('culture shares', s.cultureShares, 2e-3));
  out.push(...economyProblems(s));
  const wardIds = new Set(s.wards.map((w) => w.id));
  const institutionIds = new Set(s.institutions.map((i) => i.id));
  for (const i of s.institutions) if (i.anchoredWardId && !wardIds.has(i.anchoredWardId)) out.push(`${i.id} in missing ward ${i.anchoredWardId}`);
  for (const w of s.wards) for (const id of w.institutionIds) if (!institutionIds.has(id)) out.push(`ward ${w.id} lists missing ${id}`);
  const arch = s.architecture;
  if (arch && (arch.layeringMode === 'native') !== (arch.substrateStyle === undefined)) out.push(`${arch.layeringMode} architecture, substrate ${arch.substrateStyle}`);
  if (arch && arch.substrateStyle !== undefined && arch.substrateStyle === arch.primaryStyle) out.push(`substrate style equals primary ${arch.primaryStyle}`);
  return out;
}

describe('generated settlements follow the settlement rules', () => {
  it.each(WORLDS)('every settlement of %s', (name) => {
    const world = CALIBRATION_WORLDS[name]!();
    expect(world.settlements.length).toBeGreaterThan(0);
    const problems = world.settlements.flatMap((s) => settlementProblems(s).map((p) => `settlement ${s.id}: ${p}`));
    expect(problems).toEqual([]);
  });
});
