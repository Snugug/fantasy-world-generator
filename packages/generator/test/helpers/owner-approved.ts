import { OWNER_WORLD } from './rail-worlds.js';

/**
 * Shapes of the owner's world the owner has looked at and approved (owner, 2026-11-23, after
 * Kremenezhere, Yanovgorskol, Wutuo and the Tirilmar services: "This works exactly how I think it
 * should"). `continents-2026` is the same world (seed 2026, continents). Each entry is the start of
 * the line a test reports, up to the figures. A listed shape that a test no longer reports comes off
 * the list.
 */
const APPROVED: Readonly<Record<string, ReadonlyArray<string>>> = {
  /** Pairs under 150 km apart a train links without reversing, more than twice that apart along the run. */
  neighbourDetour: [
    // A U at Towasi and three sides of a square: network shapes, not drawing faults (RAIL-TODO).
    'Derdahlingk ~ Yara',
    'Kasi ~ Toqua',
  ],
  /** Lines ending pointed at a station far round by rail. */
  stopsShort: [
    'Mart ends heading at Augsburg',
    // The owner's drawing (kpg-line.png): Grov joins Ugano, Kremenezhere is a line of its own to Ugano.
    'Grov ends heading at Kremenezhere',
  ],
  /** Stretches bowed off an open straight line. */
  bowed: [
    'Monks – Wintella',
    'Nerelagia – Kashaalassha',
    'Dahutwaret – Buhebennefer',
    'Nymphazelpi – Dahlia',
    'Sukhangai – Taiken',
    'Ederva – Yanovgorskol',
    'Yingzixiangz – Tianming',
    'Yunhanlun – Peng',
  ],
};

const OWNER_WORLDS = new Set([OWNER_WORLD, 'continents-2026']);

/** What `found` (a test's report lines) leaves once the owner's approved shapes of `kind` are taken out, and the listed shapes no longer found. */
export function ownerApproved(world: string, kind: keyof typeof APPROVED, found: ReadonlyArray<string>): { left: string[]; stale: string[] } {
  if (!OWNER_WORLDS.has(world)) return { left: [...found], stale: [] };
  const list = APPROVED[kind]!;
  const left = found.filter((line) => !list.some((p) => line.startsWith(p)));
  const stale = list.filter((p) => !found.some((line) => line.startsWith(p)));
  return { left, stale };
}
