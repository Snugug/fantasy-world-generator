// Settlement demographics, institutions, river mouth, and breadcrumb parent helpers for FeatureInspectorView.
import {
  isLivingCulture,
  type Culture,
  type Institution,
  type Language,
  type Religion,
  type Settlement,
} from '@fantasy-maps/core';
import type { HitTestResult } from '../../renderer/hit-types.js';
import {
  formatInstitutionDisplayName,
  formatRuinDisplayName,
} from '../../inspector/inspector-model.js';
import { formatSlugLabel } from '../../studioHelpers.js';
import type { FeatureInspectorView } from './feature-inspector-view.svelte.js';

export function featureInspectorViewSortedSettlementFaiths(
  self: FeatureInspectorView,
  s: Settlement,
): Array<{ religion: Religion; share: number }> {
  const list = self.props.store.summary?.religions ?? [];
  if (list.length === 0) return [];
  const byId = new Map(list.map((r) => [r.id, r]));
  return Object.entries(s.religionShares)
    .map(([k, share]) => ({ religion: byId.get(Number(k)), share }))
    .filter((x): x is { religion: Religion; share: number } => Boolean(x.religion && x.share > 0))
    .sort((a, b) => b.share - a.share || a.religion.id - b.religion.id);
}

export function featureInspectorViewSortedSettlementLanguages(
  self: FeatureInspectorView,
  s: Settlement,
): Array<{ language: Language; share: number }> {
  const list = self.props.store.summary?.languages ?? [];
  if (list.length === 0 || !s.languageShares) return [];
  const byId = new Map(list.map((l) => [l.id, l]));
  return Object.entries(s.languageShares)
    .map(([k, share]) => ({ language: byId.get(Number(k)), share }))
    .filter((x): x is { language: Language; share: number } => Boolean(x.language && x.share > 0))
    .sort((a, b) => b.share - a.share || a.language.id - b.language.id);
}

export function featureInspectorViewSortedSettlementCultures(
  self: FeatureInspectorView,
  s: Settlement,
): Array<{ culture: Culture; share: number }> {
  const list = self.props.store.summary?.cultures ?? [];
  if (list.length === 0) return [];
  const byId = new Map(list.map((c) => [c.id, c]));
  const entries = Object.entries(s.cultureShares ?? {})
    .map(([k, share]) => ({ culture: byId.get(Number(k)), share }))
    .filter(
      (x): x is { culture: Culture; share: number } =>
        Boolean(x.culture && isLivingCulture(x.culture) && x.share > 0),
    )
    .sort((a, b) => b.share - a.share || a.culture.id - b.culture.id);
  if (entries.length > 0) return entries;
  const primary = byId.get(s.cultureId);
  return primary && isLivingCulture(primary) ? [{ culture: primary, share: 1 }] : [];
}

export function featureInspectorViewHolyStatusFor(
  self: FeatureInspectorView,
  s: Settlement,
): { role: string; religion: Religion } | null {
  const list = self.props.store.summary?.religions ?? [];
  for (const r of list) {
    if (r.centerSettlementId === s.id) {
      return {
        role:
          r.form === 'patron'
            ? "Patron's Seat"
            : r.form === 'mystery'
              ? 'Covenant Seat'
              : 'Founding Seat',
        religion: r,
      };
    }
  }
  for (const r of list) {
    if (r.holySiteSettlementIds?.includes(s.id)) {
      return { role: 'Holy See', religion: r };
    }
  }
  return null;
}

export function featureInspectorViewStreetHolyRole(rel: Religion, s: Settlement): string | null {
  if (rel.centerSettlementId === s.id) {
    return rel.form === 'patron'
      ? "Patron's Seat"
      : rel.form === 'mystery'
        ? 'Covenant Seat'
        : 'Founding Seat';
  }
  if (rel.holySiteSettlementIds?.includes(s.id)) {
    return 'Holy See';
  }
  return null;
}

export function featureInspectorViewPrioritizeInstitutions(
  self: FeatureInspectorView,
  list: readonly Institution[],
): Institution[] {
  const scaleRank: Record<string, number> = {
    monumental: 4,
    major: 3,
    standard: 2,
    minor: 1,
  };
  return [...list].sort((a, b) => {
    const aFeat = self.FEATURED_INSTITUTION_KINDS.has(a.kind) ? 1 : 0;
    const bFeat = self.FEATURED_INSTITUTION_KINDS.has(b.kind) ? 1 : 0;
    if (aFeat !== bFeat) return bFeat - aFeat;
    return (scaleRank[b.scale] ?? 0) - (scaleRank[a.scale] ?? 0);
  });
}

export function featureInspectorViewFormatPhysicalForm(s: Settlement): string {
  const parts: string[] = [formatSlugLabel(s.physicalForm.wallTopology)];
  if (s.physicalForm.terrainFeatures.length > 0) {
    parts.push(s.physicalForm.terrainFeatures.map(formatSlugLabel).join(', '));
  }
  const water = s.physicalForm.waterFeatures ?? [];
  if (water.length > 0) {
    parts.push(water.map(formatSlugLabel).join(', '));
  }
  return parts.join(' · ');
}

export function featureInspectorViewFormatRiverMouth(
  meta: NonNullable<HitTestResult['riverMeta']>,
): string {
  switch (meta.mouthKind) {
    case 'freshwater-lake':
      return meta.mouthForm === 'delta' ? 'Lake Delta' : 'Freshwater Lake';
    case 'saltwater-lake':
      return 'Saltwater Lake';
    case 'confluence':
      return meta.confluenceRiverName ? `Confluence (${meta.confluenceRiverName})` : 'Confluence';
    default:
      if (meta.mouthForm === 'delta') return 'Delta';
      if (meta.mouthForm === 'estuary') return 'Estuary';
      if (meta.mouthForm === 'ria') return 'Ria';
      return 'Ocean';
  }
}

export function featureInspectorViewResolveParents(
  self: FeatureInspectorView,
  hit: HitTestResult,
  settlement: Settlement | null,
) {
  const summary = self.props.store.summary;
  const polities = summary?.polities ?? [];
  const provinces = summary?.provinces ?? [];
  const municipalities = summary?.municipalities ?? [];
  const pid = settlement?.polityId ?? hit.polity?.id ?? null;
  const provId = settlement?.provinceId ?? hit.province?.id ?? null;
  const muniId = settlement?.municipalityId ?? hit.municipality?.id ?? null;
  return {
    polity: pid != null ? (polities.find((p) => p.id === pid) ?? hit.polity) : hit.polity,
    province: provId != null ? (provinces.find((p) => p.id === provId) ?? hit.province) : hit.province,
    municipality:
      muniId != null ? (municipalities.find((m) => m.id === muniId) ?? hit.municipality) : hit.municipality,
  };
}

export function featureInspectorViewInstitutionChipLabel(
  self: FeatureInspectorView,
  inst: Institution,
  s: Settlement,
): string {
  const faiths = self.sortedSettlementFaiths(s);
  const religionName = faiths[0]?.religion.name ?? null;
  const summary = self.props.store.summary;
  const polity = s.polityId >= 0 ? (summary?.polities ?? []).find((p) => p.id === s.polityId) : null;
  let territoryName = polity?.name ?? null;
  if (polity && polity.capitalSettlementId === s.id) territoryName = polity.name;
  else {
    const prov =
      s.provinceId !== undefined ? (summary?.provinces ?? []).find((p) => p.id === s.provinceId) : null;
    if (prov && prov.seatSettlementId === s.id) territoryName = prov.name;
  }
  return formatInstitutionDisplayName(inst, s, { religionName, territoryName });
}

export function featureInspectorViewRuinChipLabel(
  self: FeatureInspectorView,
  s: Settlement,
): string {
  const subId = s.architecture?.substrateCultureId;
  const precursor =
    subId !== undefined ? (self.props.store.summary?.cultures ?? []).find((c) => c.id === subId) : undefined;
  return formatRuinDisplayName(s, precursor?.name ?? null);
}
