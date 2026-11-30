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

/** Builds a complete view-model for `Realm`, `Province`, or `Municipality`. */
export function buildTerritoryViewModel(
  kind: TerritoryKind,
  id: number,
  summary: WorldSummary,
): TerritoryViewModel | null {
  const polityById = new Map(summary.polities.map((p) => [p.id, p]));
  const provinceById = new Map((summary.provinces ?? []).map((p) => [p.id, p]));
  const municipalityById = new Map((summary.municipalities ?? []).map((m) => [m.id, m]));
  const religionById = new Map((summary.religions ?? []).map((r) => [r.id, r]));
  const languageById = new Map((summary.languages ?? []).map((l) => [l.id, l]));
  const cultureById = new Map((summary.cultures ?? []).map((c) => [c.id, c]));

  let name = '';
  let polity = null as (typeof summary.polities)[number] | null;
  let province = null as (typeof summary.provinces)[number] | null;
  let breadcrumbs: BreadcrumbItem[] = [];
  let towns: Settlement[] = [];
  let seatId: number | undefined;
  let seatRole: 'Capital' | 'Provincial seat' | 'Municipal seat' = 'Capital';
  let subdivisionCount: number | null = null;
  let subdivisionLabel: 'Provinces' | 'Municipalities' | null = null;

  if (kind === 'realm') {
    polity = polityById.get(id) ?? null;
    if (!polity) return null;
    name = polity.name;
    towns = summary.settlements.filter((s) => s.polityId === id);
    seatId = polity.capitalSettlementId;
    seatRole = 'Capital';
    subdivisionCount = (summary.provinces ?? []).filter((p) => p.polityId === id).length;
    subdivisionLabel = 'Provinces';
  } else if (kind === 'province') {
    province = provinceById.get(id) ?? null;
    if (!province) return null;
    name = province.name;
    polity = polityById.get(province.polityId) ?? null;
    breadcrumbs = buildBreadcrumbs({ polity });
    towns = summary.settlements.filter((s) => s.provinceId === id);
    seatId = province.seatSettlementId;
    seatRole = 'Provincial seat';
    subdivisionCount = (summary.municipalities ?? []).filter((m) => m.provinceId === id).length;
    subdivisionLabel = 'Municipalities';
  } else {
    const muni = municipalityById.get(id) ?? null;
    if (!muni) return null;
    name = muni.name;
    polity = polityById.get(muni.polityId) ?? null;
    province = provinceById.get(muni.provinceId) ?? null;
    breadcrumbs = buildBreadcrumbs({ polity, province });
    towns = summary.settlements.filter((s) => s.municipalityId === id);
    seatId = muni.seatSettlementId;
    seatRole = 'Municipal seat';
  }

  const seatSettlement =
    (seatId !== undefined ? towns.find((s) => s.id === seatId) : undefined) ??
    summary.settlements.find((s) => s.id === seatId) ??
    towns.find((s) =>
      kind === 'realm'
        ? s.administrativeTier === 'capital'
        : kind === 'province'
          ? s.administrativeTier === 'provincial'
          : s.administrativeTier === 'municipal',
    ) ??
    null;

  const population = towns.reduce((sum, s) => sum + s.population, 0);
  const geoKey = kind === 'realm' ? `polity:${id}` : `${kind}:${id}`;
  const geography = summary.territoryGeography?.[geoKey] ?? null;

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
  const allProsperities = summary.settlements.map((s) => s.economy.prosperity);
  const bucket = wealthBucket(weightedProsperity, allProsperities);
  const wealthSummary = towns.length > 0 ? `${bucket} ${kind}` : `Unsettled ${kind}`;

  const religionsRaw = aggregateWeightedIds(towns, (s) => s.religionShares);
  const religions = (
    religionsRaw.length > 0
      ? religionsRaw.map(([rid, share]) => ({ religion: religionById.get(rid), share }))
      : (geography?.cellReligions ?? []).map((e) => ({
          religion: religionById.get(e.id),
          share: e.share,
        }))
  ).filter((x): x is { religion: Religion; share: number } => Boolean(x.religion));

  const languagesRaw = aggregateWeightedIds(towns, (s) => s.languageShares);
  const languages = (
    languagesRaw.length > 0
      ? languagesRaw.map(([lid, share]) => ({ language: languageById.get(lid), share }))
      : (geography?.cellLanguages ?? []).map((e) => ({
          language: languageById.get(e.id),
          share: e.share,
        }))
  ).filter((x): x is { language: Language; share: number } => Boolean(x.language));

  const culturesRaw = aggregateWeightedIds(towns, (s) => {
    if (s.cultureShares && Object.keys(s.cultureShares).length > 0) return s.cultureShares;
    return s.cultureId > 0 ? { [s.cultureId]: 1 } : {};
  });
  const cultures = (
    culturesRaw.length > 0
      ? culturesRaw.map(([cid, share]) => ({ culture: cultureById.get(cid), share }))
      : (geography?.cellCultures ?? []).map((e) => ({
          culture: cultureById.get(e.id),
          share: e.share,
        }))
  ).filter(
    (x): x is { culture: Culture; share: number } =>
      Boolean(x.culture && isLivingCulture(x.culture)),
  );

  let primaryLanguage: Language | null = null;
  let primaryLanguageDeFacto = false;
  if (kind === 'realm' && polity) {
    const officialLang = (polity.officialLanguageIds ?? [])
      .map((lid) => languageById.get(lid))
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
  if (!primaryLanguage) {
    primaryLanguage = languages[0]?.language ?? null;
  }

  let primaryReligion: Religion | null = null;
  if (kind === 'realm' && polity) {
    const offRelId =
      polity.officialReligionIds && polity.officialReligionIds.length > 0
        ? polity.officialReligionIds[0]
        : polity.stateReligionId;
    if (offRelId != null) primaryReligion = religionById.get(offRelId) ?? null;
  }
  if (!primaryReligion) {
    primaryReligion = religions[0]?.religion ?? null;
  }

  const dominantCulture = cultures[0]?.culture ?? null;

  const biomes = (geography?.biomes ?? []).map((b) => ({
    biome: b.biome,
    label: formatSlugLabel(b.biome),
    colorHex: BIOME_SWATCH_HEX[b.biome] ?? '#888888',
    share: b.share,
  }));

  const seatTerritoryName =
    kind === 'realm'
      ? (polity?.name ?? name)
      : kind === 'province'
        ? (province?.name ?? name)
        : name;

  const majorLandmarks = selectTerritoryMajorLandmarks({
    kind,
    seatTerritoryName,
    towns,
    seatSettlement,
    summary,
    geography,
    religions,
    primaryReligion,
    religionById,
    cultureById,
  });

  return {
    kind,
    id,
    name,
    breadcrumbs,
    seat: seatSettlement
      ? { id: seatSettlement.id, name: seatSettlement.name, role: seatRole }
      : null,
    population,
    settlementCount: towns.length,
    subdivisionCount,
    subdivisionLabel,
    primaryLanguage,
    primaryLanguageDeFacto,
    primaryReligion,
    dominantCulture,
    wealthSummary,
    wealthShares,
    religions,
    languages,
    cultures,
    biomes,
    majorLandmarks,
    geography,
  };
}
