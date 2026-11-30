// `getArchitecturalStyleSpec`, `selectStyleWardsForScale`, `selectStyleSignatureInstitutions`, `isFantasyArchitecturalStyle`, `getAllArchitecturalStyles`.
import { matchesSiteCondition } from './architectural-style-specs-1.js';
import { ARCHITECTURAL_STYLE_SPECS } from './architectural-style-specs-13.js';
import {
  type ArchitecturalStyleSpec,
  FANTASY_STYLE_SET,
  isScaleAtLeast,
  SCALE_BAND_RANK,
  type SignatureInstitutionContext,
  type SignatureInstitutionRule,
  type WardPlacementRule,
} from './ward.js';
import {
  ARCHITECTURAL_STYLES,
  type ArchitecturalStyle,
  type InstitutionKind,
  resolveInstitutionLabel,
  type SettlementScaleBand,
} from '@fantasy-maps/core';

/** Returns the full architectural grammar, tile-anchoring rules, and citations for a style. */
export function getArchitecturalStyleSpec(style: ArchitecturalStyle): ArchitecturalStyleSpec {
  return ARCHITECTURAL_STYLE_SPECS[style];
}

/** Returns all ward placement rules active at or below the given settlement scale band. */
export function selectStyleWardsForScale(
  style: ArchitecturalStyle,
  scaleBand: SettlementScaleBand,
): readonly WardPlacementRule[] {
  return ARCHITECTURAL_STYLE_SPECS[style].wards.filter((rule) =>
    isScaleAtLeast(scaleBand, rule.minScaleBand),
  );
}

/**
 * Selects site- and scale-eligible signature institutions for a style, upgrading same-kind
 * tiered rules (e.g., parish temple -> monumental cathedral) and attaching localized labels.
 */
export function selectStyleSignatureInstitutions(
  style: ArchitecturalStyle,
  context: SignatureInstitutionContext,
): Array<SignatureInstitutionRule & { localizedLabel: string }> {
  const rules = ARCHITECTURAL_STYLE_SPECS[style].signatureInstitutions;
  const selectedByKind = new Map<InstitutionKind, SignatureInstitutionRule>();

  for (const rule of rules) {
    if (!isScaleAtLeast(context.scaleBand, rule.minScaleBand)) continue;
    if (!matchesSiteCondition(rule.siteCondition, context)) continue;

    const existing = selectedByKind.get(rule.kind);
    if (
      existing === undefined ||
      SCALE_BAND_RANK[rule.minScaleBand] >= SCALE_BAND_RANK[existing.minScaleBand]
    ) {
      selectedByKind.set(rule.kind, rule);
    }
  }

  return Array.from(selectedByKind.values(), (rule) => ({
    ...rule,
    localizedLabel: resolveInstitutionLabel(rule.kind, style, rule.defaultScale),
  }));
}

/** Returns true if the architectural style is one of the 9 fantasy/non-human traditions. */
export function isFantasyArchitecturalStyle(style: ArchitecturalStyle): boolean {
  return FANTASY_STYLE_SET.has(style);
}

/** Returns all 27 canonical architectural styles (18 historical + 9 fantasy). */
export function getAllArchitecturalStyles(): readonly ArchitecturalStyle[] {
  return ARCHITECTURAL_STYLES;
}
