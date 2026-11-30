// `dominantSettlementReligion`, `resolveStreetBuildingReligion`, `formatStyleLabel`, `formatArchitectureHeritage`, `formatWardCultureTag`, `formatSubstrateSummary` and what goes with them.
import { formatSlugLabel } from './compute-scale-bar.js';
import { matchReligionByTag, type StreetBuildingReligion } from './resolve-de-facto-polity-language.js';
import type { ArchitecturalStyle, Culture, Religion, Settlement, SettlementArchitecture, WardCultureTag } from '@fantasy-maps/core';

function dominantSettlementReligion(
  settlement: Settlement,
  religions: readonly Religion[],
): Religion | null {
  if (religions.length === 0 || !settlement.religionShares) return null;
  const byId = new Map(religions.map((r) => [r.id, r]));
  let best: Religion | null = null;
  let bestShare = -1;
  for (const [k, share] of Object.entries(settlement.religionShares)) {
    if (!(share > 0)) continue;
    const rel = byId.get(Number(k));
    if (!rel) continue;
    if (share > bestShare || (share === bestShare && best && rel.id < best.id)) {
      bestShare = share;
      best = rel;
    }
  }
  return best;
}

const RELIGIOUS_LANDMARK_KINDS = new Set(['temple', 'shrine', 'monastery', 'necropolis']);

/**
 * Resolves the dedicated religion (and matched `Religion` record) for an inspected religious
 * landmark or shrine building in a city street view. Returns `null` for non-religious structures.
 */
export function resolveStreetBuildingReligion(
  settlement: Settlement,
  religions: readonly Religion[],
  opts: {
    institutionId?: string | null;
    landmarkKind?: string | null;
    buildingKind?: string | null;
    wardId?: string | null;
  },
): StreetBuildingReligion | null {
  if (opts.institutionId) {
    const inst = settlement.institutions.find((i) => i.id === opts.institutionId);
    if (inst) {
      if (inst.domain !== 'religious') return null;
      if (inst.tag) {
        return {
          label: inst.tag,
          religion: matchReligionByTag(inst.tag, religions),
        };
      }
      const dom = dominantSettlementReligion(settlement, religions);
      return dom ? { label: dom.name, religion: dom } : null;
    }
    // Style-signature religious landmarks (`sig-*`) are synthesized without a matching settlement institution
    if (!opts.landmarkKind || !RELIGIOUS_LANDMARK_KINDS.has(opts.landmarkKind)) return null;
  } else if (opts.buildingKind !== 'shrine') {
    return null;
  }

  if (opts.wardId) {
    const wardInst = settlement.institutions.find(
      (i) => i.domain === 'religious' && i.anchoredWardId === opts.wardId && i.tag,
    );
    if (wardInst?.tag) {
      return {
        label: wardInst.tag,
        religion: matchReligionByTag(wardInst.tag, religions),
      };
    }
  }
  const dom = dominantSettlementReligion(settlement, religions);
  if (dom) return { label: dom.name, religion: dom };
  const anyRelInst = settlement.institutions.find((i) => i.domain === 'religious' && i.tag);
  if (anyRelInst?.tag) {
    return {
      label: anyRelInst.tag,
      religion: matchReligionByTag(anyRelInst.tag, religions),
    };
  }

  return null;
}

const HYPHENATED_STYLE_LABELS: Partial<Record<ArchitecturalStyle, string>> = {
  'greco-roman': 'Greco-Roman',
};

/** Formats an architectural style slug cleanly, preserving hyphenated proper compounds. */
export function formatStyleLabel(style: ArchitecturalStyle): string {
  return HYPHENATED_STYLE_LABELS[style] ?? formatSlugLabel(style);
}

/**
 * Formats a settlement's architectural heritage in plain English (never exposing raw enum jargon).
 */
export function formatArchitectureHeritage(
  arch: SettlementArchitecture,
  cultures: readonly Culture[],
): string {
  const primary = formatStyleLabel(arch.primaryStyle);
  const subStyle = arch.substrateStyle ? formatStyleLabel(arch.substrateStyle) : null;
  const subCulture =
    arch.substrateCultureId !== undefined
      ? cultures.find((c) => c.id === arch.substrateCultureId)
      : undefined;
  const subSuffix = subCulture ? ` (${subCulture.name})` : '';

  switch (arch.layeringMode) {
    case 'conquest-overlay':
      return subStyle ? `${primary} over ${subStyle}${subSuffix}` : primary;
    case 'dual-city':
      return subStyle ? `${primary} citadel over ${subStyle}${subSuffix}` : primary;
    case 'reoccupied-ruin':
      return subStyle ? `${primary} inside ${subStyle} ruins${subSuffix}` : primary;
    case 'syncretic':
      return subStyle ? `${primary} & ${subStyle} blend` : primary;
    case 'native':
    default:
      return primary;
  }
}

const WARD_TAG_LABELS: Record<WardCultureTag, string> = {
  'foreign-quarter': 'Foreign Quarter',
  'citadel-enclave': 'Citadel Enclave',
  'old-town': 'Old Town',
};

/** Formats a ward's palimpsest cultural role chip in plain English. */
export function formatWardCultureTag(
  tag: WardCultureTag,
  cultureId: number | undefined,
  cultures: readonly Culture[],
): string {
  const label = WARD_TAG_LABELS[tag];
  if (cultureId === undefined) return label;
  const culture = cultures.find((c) => c.id === cultureId);
  return culture ? `${label} · ${culture.name}` : label;
}

/** Formats an open-ground cultural substrate note in plain English. */
export function formatSubstrateSummary(sub: { culture: Culture; strength: number }): string {
  const c = sub.culture;
  const styleLabel = c.architecturalStyle ? formatStyleLabel(c.architecturalStyle) : 'Ancient';
  const status = c.status ?? 'living';
  if (status === 'extinct') {
    return `Ancient substrate: ${c.name} (Extinct · ${styleLabel})`;
  }
  if (status === 'subsumed') {
    return `Former heartland: ${c.name} (Subsumed · ${styleLabel})`;
  }
  return `Former heartland: ${c.name} (${styleLabel})`;
}
