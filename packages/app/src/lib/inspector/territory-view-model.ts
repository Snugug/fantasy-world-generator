// Territory view-model builder (`Realm`, `Province`, `Municipality`).
import {
  isLivingCulture,
  type Culture,
  type Language,
  type Religion,
  type Settlement,
  type WealthStratum,
} from '@fantasy-maps/core';
import type { WorldSummary } from '../../worker/protocol.js';
import { formatSlugLabel, resolveDeFactoPolityLanguage } from '../studioHelpers.js';
import { wealthBucket } from '../town-standing.js';
import { buildBreadcrumbs } from './formatters.js';
import { selectTerritoryMajorLandmarks } from './territory-landmarks.js';
import {
  BIOME_SWATCH_HEX,
  type BreadcrumbItem,
  STRATA_ORDER,
  type TerritoryKind,
  type TerritoryViewModel,
} from './types.js';

function aggregateWeightedIds(
  towns: readonly Settlement[],
  extract: (s: Settlement) => Record<number, number> | undefined,
): Array<[number, number]> {
  const weighted = new Map<number, number>();
  let totalWeight = 0;
  for (const s of towns) {
    const w = Math.max(1, s.population);
    const map = extract(s);
    if (!map) continue;
    let sumShares = 0;
    for (const [rawId, share] of Object.entries(map)) {
      if (!share || share <= 0) continue;
      const id = Number(rawId);
      weighted.set(id, (weighted.get(id) ?? 0) + share * w);
      sumShares += share;
    }
    if (sumShares > 0) totalWeight += w;
  }
  if (totalWeight <= 0) return [];
  const entries: Array<[number, number]> = [];
  for (const [id, sum] of weighted) {
    const share = sum / totalWeight;
    if (share > 0.005) entries.push([id, share]);
  }
  entries.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  return entries;
}

interface SummaryLookups {
  polityById: Map<number, WorldSummary['polities'][number]>;
  provinceById: Map<number, NonNullable<WorldSummary['provinces']>[number]>;
  municipalityById: Map<number, NonNullable<WorldSummary['municipalities']>[number]>;
  religionById: Map<number, Religion>;
  languageById: Map<number, Language>;
  cultureById: Map<number, Culture>;
}

interface TerritoryBase {
  name: string;
  polity: WorldSummary['polities'][number] | null;
  province: NonNullable<WorldSummary['provinces']>[number] | null;
  breadcrumbs: BreadcrumbItem[];
  towns: Settlement[];
  seatId: number | undefined;
  seatRole: 'Capital' | 'Provincial seat' | 'Municipal seat';
  subdivisionCount: number | null;
  subdivisionLabel: 'Provinces' | 'Municipalities' | null;
}

function buildSummaryLookups(summary: WorldSummary): SummaryLookups {
  return {
    polityById: new Map(summary.polities.map((p) => [p.id, p])),
    provinceById: new Map((summary.provinces ?? []).map((p) => [p.id, p])),
    municipalityById: new Map((summary.municipalities ?? []).map((m) => [m.id, m])),
    religionById: new Map((summary.religions ?? []).map((r) => [r.id, r])),
    languageById: new Map((summary.languages ?? []).map((l) => [l.id, l])),
    cultureById: new Map((summary.cultures ?? []).map((c) => [c.id, c])),
  };
}

function resolveTerritoryBase(
  kind: TerritoryKind,
  id: number,
  summary: WorldSummary,
  lookups: SummaryLookups,
): TerritoryBase | null {
  if (kind === 'realm') {
    const polity = lookups.polityById.get(id) ?? null;
    if (!polity) return null;
    return {
      name: polity.name,
      polity,
      province: null,
      breadcrumbs: [],
      towns: summary.settlements.filter((s) => s.polityId === id),
      seatId: polity.capitalSettlementId,
      seatRole: 'Capital',
      subdivisionCount: (summary.provinces ?? []).filter((p) => p.polityId === id).length,
      subdivisionLabel: 'Provinces',
    };
  }
  if (kind === 'province') {
    const province = lookups.provinceById.get(id) ?? null;
    if (!province) return null;
    const polity = lookups.polityById.get(province.polityId) ?? null;
    return {
      name: province.name,
      polity,
      province,
      breadcrumbs: buildBreadcrumbs({ polity }),
      towns: summary.settlements.filter((s) => s.provinceId === id),
      seatId: province.seatSettlementId,
      seatRole: 'Provincial seat',
      subdivisionCount: (summary.municipalities ?? []).filter((m) => m.provinceId === id).length,
      subdivisionLabel: 'Municipalities',
    };
  }
  const muni = lookups.municipalityById.get(id) ?? null;
  if (!muni) return null;
  const polity = lookups.polityById.get(muni.polityId) ?? null;
  const province = lookups.provinceById.get(muni.provinceId) ?? null;
  return {
    name: muni.name,
    polity,
    province,
    breadcrumbs: buildBreadcrumbs({ polity, province }),
    towns: summary.settlements.filter((s) => s.municipalityId === id),
    seatId: muni.seatSettlementId,
    seatRole: 'Municipal seat',
    subdivisionCount: null,
    subdivisionLabel: null,
  };
}

function computeTerritoryWealth(
  kind: TerritoryKind,
  towns: readonly Settlement[],
  allSettlements: readonly Settlement[],
): { wealthSummary: string; wealthShares: Record<WealthStratum, number> } {
  const wealthShares: Record<WealthStratum, number> = {
    elite: 0,
    affluent: 0,
    modest: 0,
    poor: 0,
    destitute: 0,
  };
  let totalWeight = 0;
  let weightedProsperity = 0;
  for (const s of towns) {
    const w = Math.max(1, s.population);
    totalWeight += w;
    weightedProsperity += s.economy.prosperity * w;
    for (const st of STRATA_ORDER) {
      wealthShares[st.id] += (s.economy.wealthShares[st.id] ?? 0) * w;
    }
  }
  if (totalWeight > 0) {
    for (const st of STRATA_ORDER) {
      wealthShares[st.id] = wealthShares[st.id] / totalWeight;
    }
    weightedProsperity /= totalWeight;
  }
  const bucket = wealthBucket(
    weightedProsperity,
    allSettlements.map((s) => s.economy.prosperity),
  );
  return {
    wealthSummary: towns.length > 0 ? `${bucket} ${kind}` : `Unsettled ${kind}`,
    wealthShares,
  };
}

function resolveTerritoryDemographics(
  towns: readonly Settlement[],
  geography: TerritoryViewModel['geography'],
  lookups: SummaryLookups,
): Pick<TerritoryViewModel, 'religions' | 'languages' | 'cultures'> {
  const religionsRaw = aggregateWeightedIds(towns, (s) => s.religionShares);
  const religions = (
    religionsRaw.length > 0
      ? religionsRaw.map(([rid, share]) => ({ religion: lookups.religionById.get(rid), share }))
      : (geography?.cellReligions ?? []).map((e) => ({
          religion: lookups.religionById.get(e.id),
          share: e.share,
        }))
  ).filter((x): x is { religion: Religion; share: number } => Boolean(x.religion));

  const languagesRaw = aggregateWeightedIds(towns, (s) => s.languageShares);
  const languages = (
    languagesRaw.length > 0
      ? languagesRaw.map(([lid, share]) => ({ language: lookups.languageById.get(lid), share }))
      : (geography?.cellLanguages ?? []).map((e) => ({
          language: lookups.languageById.get(e.id),
          share: e.share,
        }))
  ).filter((x): x is { language: Language; share: number } => Boolean(x.language));

  const culturesRaw = aggregateWeightedIds(towns, (s) => {
    if (s.cultureShares && Object.keys(s.cultureShares).length > 0) return s.cultureShares;
    return s.cultureId > 0 ? { [s.cultureId]: 1 } : {};
  });
  const cultures = (
    culturesRaw.length > 0
      ? culturesRaw.map(([cid, share]) => ({ culture: lookups.cultureById.get(cid), share }))
      : (geography?.cellCultures ?? []).map((e) => ({
          culture: lookups.cultureById.get(e.id),
          share: e.share,
        }))
  ).filter(
    (x): x is { culture: Culture; share: number } =>
      Boolean(x.culture && isLivingCulture(x.culture)),
  );
  return { religions, languages, cultures };
}

function resolvePrimaryLanguageAndReligion(
  kind: TerritoryKind,
  polity: WorldSummary['polities'][number] | null,
  demographics: Pick<TerritoryViewModel, 'religions' | 'languages'>,
  summary: WorldSummary,
  lookups: SummaryLookups,
): {
  primaryLanguage: Language | null;
  primaryLanguageDeFacto: boolean;
  primaryReligion: Religion | null;
} {
  let primaryLanguage: Language | null = null;
  let primaryLanguageDeFacto = false;
  if (kind === 'realm' && polity) {
    const officialLang = (polity.officialLanguageIds ?? [])
      .map((lid) => lookups.languageById.get(lid))
      .find((l): l is Language => Boolean(l));
    if (officialLang) {
      primaryLanguage = officialLang;
    } else {
      primaryLanguage = resolveDeFactoPolityLanguage(
        polity,
        summary.settlements,
        summary.languages ?? [],
      );
      primaryLanguageDeFacto = primaryLanguage !== null;
    }
  }
  primaryLanguage ??= demographics.languages[0]?.language ?? null;

  let primaryReligion: Religion | null = null;
  if (kind === 'realm' && polity) {
    const offRelId =
      polity.officialReligionIds && polity.officialReligionIds.length > 0
        ? polity.officialReligionIds[0]
        : polity.stateReligionId;
    if (offRelId != null) primaryReligion = lookups.religionById.get(offRelId) ?? null;
  }
  primaryReligion ??= demographics.religions[0]?.religion ?? null;
  return { primaryLanguage, primaryLanguageDeFacto, primaryReligion };
}

/** Builds a complete view-model for `Realm`, `Province`, or `Municipality`. */
export function buildTerritoryViewModel(
  kind: TerritoryKind,
  id: number,
  summary: WorldSummary,
): TerritoryViewModel | null {
  const lookups = buildSummaryLookups(summary);
  const base = resolveTerritoryBase(kind, id, summary, lookups);
  if (!base) return null;

  const { towns, seatId, polity, province, name } = base;
  const seatTier =
    kind === 'realm' ? 'capital' : kind === 'province' ? 'provincial' : 'municipal';
  const seatSettlement =
    (seatId !== undefined ? towns.find((s) => s.id === seatId) : undefined) ??
    summary.settlements.find((s) => s.id === seatId) ??
    towns.find((s) => s.administrativeTier === seatTier) ??
    null;

  const geoKey = kind === 'realm' ? `polity:${id}` : `${kind}:${id}`;
  const geography = summary.territoryGeography?.[geoKey] ?? null;
  const { wealthSummary, wealthShares } = computeTerritoryWealth(kind, towns, summary.settlements);
  const demographics = resolveTerritoryDemographics(towns, geography, lookups);
  const { primaryLanguage, primaryLanguageDeFacto, primaryReligion } =
    resolvePrimaryLanguageAndReligion(kind, polity, demographics, summary, lookups);

  const biomes = (geography?.biomes ?? []).map((b) => ({
    biome: b.biome,
    label: formatSlugLabel(b.biome),
    colorHex: BIOME_SWATCH_HEX[b.biome] ?? '#888888',
    share: b.share,
  }));
  const seatTerritoryName =
    kind === 'realm' ? (polity?.name ?? name) : kind === 'province' ? (province?.name ?? name) : name;

  return {
    kind,
    id,
    name,
    breadcrumbs: base.breadcrumbs,
    seat: seatSettlement
      ? { id: seatSettlement.id, name: seatSettlement.name, role: base.seatRole }
      : null,
    population: towns.reduce((sum, s) => sum + s.population, 0),
    settlementCount: towns.length,
    subdivisionCount: base.subdivisionCount,
    subdivisionLabel: base.subdivisionLabel,
    primaryLanguage,
    primaryLanguageDeFacto,
    primaryReligion,
    dominantCulture: demographics.cultures[0]?.culture ?? null,
    wealthSummary,
    wealthShares,
    ...demographics,
    biomes,
    majorLandmarks: selectTerritoryMajorLandmarks({
      kind,
      seatTerritoryName,
      towns,
      seatSettlement,
      summary,
      geography,
      religions: demographics.religions,
      primaryReligion,
      religionById: lookups.religionById,
      cultureById: lookups.cultureById,
    }),
    geography,
  };
}
