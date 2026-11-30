import {
  isLivingCulture,
  resolveInstitutionLabel,
  type Biome,
  type Culture,
  type Institution,
  type InstitutionKind,
  type Language,
  type Religion,
  type Route,
  type Settlement,
  type TravelSpeedsKmh,
  type WealthStratum,
} from '@fantasy-maps/core';
import type { HitRailServiceSummary } from '@fantasy-maps/tiles';
import type {
  NaturalLandmarkKind,
  NaturalLandmarkSummary,
  TerritoryGeographySummary,
  WorldSummary,
} from '../../worker/protocol.js';
import { formatSlugLabel, resolveDeFactoPolityLanguage, type DistanceUnit } from '../studioHelpers.js';
import { wealthBucket } from '../town-standing.js';

/**
 * Exact hex swatches matching `biomeColor()` in `packages/renderer/src/default-shaders.ts`.
 */
export const BIOME_SWATCH_HEX: Record<Biome, string> = {
  ocean: '#4971a4',
  lake: '#5b88bb',
  ice: '#e8f1f6',
  tundra: '#bbc0ac',
  'boreal-forest': '#558165',
  'temperate-rainforest': '#447e62',
  'temperate-deciduous-forest': '#74a26b',
  'temperate-grassland': '#b6cb88',
  'mediterranean-scrub': '#c3b981',
  desert: '#e7d5a2',
  savanna: '#d1c380',
  'tropical-seasonal-forest': '#5d985d',
  'tropical-rainforest': '#39794f',
  wetland: '#5d9386',
  alpine: '#b9b4ad',
};

export type TerritoryKind = 'realm' | 'province' | 'municipality';

export interface BreadcrumbItem {
  id: string;
  label: string;
  target:
    | { kind: TerritoryKind; id: number }
    | { kind: 'settlement'; settlementId: number }
    | { kind: 'ward'; settlementId: number; wardId: string };
}

export const STRATA_ORDER: ReadonlyArray<{ id: WealthStratum; label: string }> = [
  { id: 'elite', label: 'Elite' },
  { id: 'affluent', label: 'Well-off' },
  { id: 'modest', label: 'Modest' },
  { id: 'poor', label: 'Poor' },
  { id: 'destitute', label: 'Destitute' },
];

export type TerritoryLandmark =
  | {
      kind: 'institution';
      settlementId: number;
      institutionId: string;
      label: string;
      settlementName: string;
    }
  | {
      kind: 'volcano';
      volcanoId: number;
      label: string;
      activity: 'active' | 'dormant';
      sacred?: boolean;
    }
  | {
      kind: 'natural';
      landmarkId: string;
      naturalKind: NaturalLandmarkKind;
      label: string;
      sacred?: boolean;
    };

export interface TerritoryViewModel {
  kind: TerritoryKind;
  id: number;
  name: string;
  breadcrumbs: BreadcrumbItem[];
  seat: { id: number; name: string; role: 'Capital' | 'Provincial seat' | 'Municipal seat' } | null;
  population: number;
  settlementCount: number;
  subdivisionCount: number | null;
  subdivisionLabel: 'Provinces' | 'Municipalities' | null;
  primaryLanguage: Language | null;
  primaryLanguageDeFacto: boolean;
  primaryReligion: Religion | null;
  dominantCulture: Culture | null;
  wealthSummary: string;
  wealthShares: Record<WealthStratum, number>;
  religions: Array<{ religion: Religion; share: number }>;
  languages: Array<{ language: Language; share: number }>;
  cultures: Array<{ culture: Culture; share: number }>;
  biomes: Array<{ biome: Biome; label: string; colorHex: string; share: number }>;
  majorLandmarks: TerritoryLandmark[];
  geography: TerritoryGeographySummary | null;
}

/** Honest qualitative height classification for `CityBuilding.heightClass` (`1 | 2 | 3`). */
export function formatBuildingHeightClass(heightClass: 1 | 2 | 3): 'Low' | 'Medium' | 'Tall' {
  switch (heightClass) {
    case 3:
      return 'Tall';
    case 2:
      return 'Medium';
    default:
      return 'Low';
  }
}

export function formatDistanceKm(km: number, unit: DistanceUnit = 'metric'): string {
  if (unit === 'imperial') {
    const mi = km * 0.621371;
    return mi >= 100
      ? `${Math.round(mi).toLocaleString('en-US')} mi`
      : `${(Math.round(mi * 10) / 10).toLocaleString('en-US')} mi`;
  }
  return km >= 100
    ? `${Math.round(km).toLocaleString('en-US')} km`
    : `${(Math.round(km * 10) / 10).toLocaleString('en-US')} km`;
}

export function formatChannelWidth(meters: number, unit: DistanceUnit = 'metric'): string {
  if (unit === 'imperial') {
    const ft = Math.round(meters * 3.28084);
    return `${ft.toLocaleString('en-US')} ft`;
  }
  return `${Math.round(meters).toLocaleString('en-US')} m`;
}

export function routeLengthKm(route: Pick<Route, 'lengthMeters' | 'coordinates'>, radiusM: number): number {
  if (typeof route.lengthMeters === 'number' && route.lengthMeters > 0) {
    return route.lengthMeters / 1000;
  }
  const coords = route.coordinates;
  let totalM = 0;
  const toRad = Math.PI / 180;
  for (let i = 0; i + 3 < coords.length; i += 2) {
    const phi1 = coords[i + 1]! * toRad;
    const phi2 = coords[i + 3]! * toRad;
    const dPhi = phi2 - phi1;
    const dLam = (coords[i + 2]! - coords[i]!) * toRad;
    const a =
      Math.sin(dPhi * 0.5) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLam * 0.5) ** 2;
    totalM += 2 * radiusM * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }
  return totalM / 1000;
}

/** Concise service label matching owner UI copy rules (`Express Passenger` | `Passenger` | `Goods`). */
export function formatRailServiceName(
  service: Pick<HitRailServiceSummary, 'kind' | 'pattern'>,
): 'Express Passenger' | 'Passenger' | 'Goods' {
  if (service.kind === 'goods') return 'Goods';
  return service.pattern === 'express' ? 'Express Passenger' : 'Passenger';
}

/**
 * Estimates point-to-point route travel time in minutes using configured `TravelSpeedsKmh`.
 * Returns `null` for `teleportation` (instantaneous).
 */
export function estimateRouteTravelMinutes(
  route: Pick<Route, 'medium' | 'surface' | 'lengthMeters' | 'coordinates'>,
  speeds: TravelSpeedsKmh,
  planetRadiusMeters: number,
): number | null {
  if (route.medium === 'teleportation') return null;
  const km = routeLengthKm(route, planetRadiusMeters);
  let speedKmh: number;
  switch (route.medium) {
    case 'rail':
      speedKmh = speeds.rail;
      break;
    case 'airship':
      speedKmh = speeds.airship;
      break;
    case 'sea':
      speedKmh = speeds.sea;
      break;
    case 'river':
      speedKmh = speeds.river;
      break;
    default: {
      const key = route.surface ?? 'unpaved-road';
      speedKmh = speeds[key] ?? speeds['unpaved-road'];
      break;
    }
  }
  const safeSpeed = Math.max(1, speedKmh);
  return Math.max(5, Math.round((km / safeSpeed) * 60));
}

/**
 * Estimates end-to-end journey time (minutes) for a `RailService`, accounting for distance,
 * service operating speed, acceleration/deceleration, and intermediate station dwell/loading.
 */
export function estimateRailServiceDurationMinutes(
  service: Pick<HitRailServiceSummary, 'kind' | 'pattern' | 'stationIds' | 'totalDistanceKm'>,
  railSpeedKmh: number,
): number {
  const baseSpeed = Math.max(10, railSpeedKmh);
  const speedMultiplier =
    service.kind === 'goods' ? 0.62 : service.pattern === 'express' ? 1.24 : 0.94;
  const runningHours = service.totalDistanceKm / (baseSpeed * speedMultiplier);
  const intermediateStops = Math.max(0, service.stationIds.length - 2);
  const minutesPerStop =
    service.kind === 'goods' ? 22 : service.pattern === 'express' ? 9 : 6;
  const terminalHandlingMinutes = service.kind === 'goods' ? 18 : 6;
  return Math.max(
    12,
    Math.round(runningHours * 60 + intermediateStops * minutesPerStop + terminalHandlingMinutes),
  );
}

export function formatDuration(minutes: number): string {
  const mins = Math.max(1, Math.round(minutes));
  if (mins < 60) return `~${mins}m`;
  const totalHours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (totalHours >= 48) {
    const days = Math.floor(totalHours / 24);
    const remHours = totalHours % 24;
    return remHours > 0 ? `~${days}d ${remHours}h` : `~${days}d`;
  }
  return remMins >= 5 ? `~${totalHours}h ${remMins}m` : `~${totalHours}h`;
}

/** Builds hierarchical breadcrumbs (broad -> narrow) up to the inspected subject's parent container. */
export function buildBreadcrumbs(params: {
  polity?: { id: number; name: string } | null;
  province?: { id: number; name: string } | null;
  municipality?: { id: number; name: string } | null;
  settlement?: { id: number; name: string } | null;
  ward?: { id: string; name: string } | null;
}): BreadcrumbItem[] {
  const items: BreadcrumbItem[] = [];
  if (params.polity) {
    items.push({
      id: `realm-${params.polity.id}`,
      label: params.polity.name,
      target: { kind: 'realm', id: params.polity.id },
    });
  }
  if (params.province) {
    items.push({
      id: `province-${params.province.id}`,
      label: params.province.name,
      target: { kind: 'province', id: params.province.id },
    });
  }
  if (params.municipality) {
    items.push({
      id: `municipality-${params.municipality.id}`,
      label: params.municipality.name,
      target: { kind: 'municipality', id: params.municipality.id },
    });
  }
  if (params.settlement) {
    items.push({
      id: `settlement-${params.settlement.id}`,
      label: params.settlement.name,
      target: { kind: 'settlement', settlementId: params.settlement.id },
    });
  }
  if (params.ward && params.settlement) {
    items.push({
      id: `ward-${params.settlement.id}-${params.ward.id}`,
      label: params.ward.name,
      target: { kind: 'ward', settlementId: params.settlement.id, wardId: params.ward.id },
    });
  }
  return items;
}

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

/** Converts flattened `[lon0, lat0, ...]` closed rings into a single SVG path string in screen px. */
export function ringsToSvgPath(
  outlines: readonly number[][],
  project: (lon: number, lat: number) => [number, number],
): string | null {
  let path = '';
  for (const ring of outlines) {
    if (ring.length < 6) continue;
    let sub = '';
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const [x, y] = project(ring[i]!, ring[i + 1]!);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        sub = '';
        break;
      }
      sub += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    if (sub) path += `${sub}Z`;
  }
  return path.length > 0 ? path : null;
}

const SACRED_INSTITUTION_KINDS = new Set<InstitutionKind>(['temple', 'monastery', 'shrine']);
const SEAT_INSTITUTION_KINDS = new Set<InstitutionKind>(['palace', 'parliament']);
const CITY_PREFIXED_KINDS = new Set<InstitutionKind>([
  'citadel',
  'university',
  'library',
  'archive',
  'academy',
  'observatory',
  'theater',
  'arena',
  'racecourse',
  'bathhouse',
  'waterworks',
  'garden',
  'park',
  'arcane-spire',
  'skyport',
  'rail-station',
  'harbor',
  'teleportation-circle',
  'caravanserai',
  'manufactory',
  'naval-yard',
  'armory',
  'mint',
  'guildhall',
  'bank',
  'courthouse',
  'embassy',
  'treasury',
]);

function cleanDedicationTag(tag?: string): string | null {
  if (!tag) return null;
  const trimmed = tag.trim();
  if (!trimmed) return null;
  const parenIdx = trimmed.indexOf(' (');
  return parenIdx > 0 ? trimmed.slice(0, parenIdx).trim() : trimmed;
}

/**
 * Formats an institution label with descriptive dedication or place context so landmarks and city
 * buildings are distinguishable across a realm (e.g. `Sobor Cathedral of Kalyug`, `Yaroslav University`).
 */
export function formatInstitutionDisplayName(
  inst: Pick<Institution, 'kind' | 'scale' | 'domain' | 'tag'>,
  settlement: Pick<Settlement, 'name' | 'architecture'>,
  ctx?: { territoryName?: string | null; religionName?: string | null },
): string {
  const archStyle = settlement.architecture?.primaryStyle ?? 'medieval-european';
  const baseLabel = resolveInstitutionLabel(inst.kind, archStyle, inst.scale);
  const dedication = cleanDedicationTag(inst.tag) ?? ctx?.religionName ?? null;

  if (SACRED_INSTITUTION_KINDS.has(inst.kind) || inst.domain === 'religious') {
    if (dedication && !baseLabel.toLowerCase().includes(dedication.toLowerCase())) {
      return `${baseLabel} of ${dedication}`;
    }
    if (!baseLabel.toLowerCase().includes(settlement.name.toLowerCase())) {
      return `${settlement.name} ${baseLabel}`;
    }
    return baseLabel;
  }

  if (SEAT_INSTITUTION_KINDS.has(inst.kind)) {
    const place = ctx?.territoryName?.trim() || settlement.name;
    if (!baseLabel.toLowerCase().includes(place.toLowerCase())) {
      return `${baseLabel} of ${place}`;
    }
    return baseLabel;
  }

  if (CITY_PREFIXED_KINDS.has(inst.kind) || inst.scale === 'monumental' || inst.scale === 'major') {
    if (!baseLabel.toLowerCase().includes(settlement.name.toLowerCase())) {
      return `${settlement.name} ${baseLabel}`;
    }
  }

  return baseLabel;
}

/**
 * Formats a reoccupied ruin anchor distinctly using its precursor culture when available.
 */
export function formatRuinDisplayName(
  settlement: Pick<Settlement, 'name'>,
  substrateCultureName?: string | null,
): string {
  const cleanSubstrate = substrateCultureName?.trim();
  if (cleanSubstrate && !cleanSubstrate.toLowerCase().includes('sanctuary')) {
    return `${cleanSubstrate} Sanctuary Ruins`;
  }
  return `${settlement.name} Sanctuary Ruins`;
}

const NATURE_RELIGION_FORMS = new Set<Religion['form']>(['animism']);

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

  // Wealth strata (population-weighted across territory settlements)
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
  const wealthSummary =
    towns.length > 0 ? `${bucket} ${kind}` : `Unsettled ${kind}`;

  // Religions, Languages, Cultures (population-weighted across settlements, cell fallback when 0 towns)
  const religionsRaw = aggregateWeightedIds(towns, (s) => s.religionShares);
  const religions = (
    religionsRaw.length > 0
      ? religionsRaw.map(([rid, share]) => ({ religion: religionById.get(rid), share }))
      : (geography?.cellReligions ?? []).map((e) => ({ religion: religionById.get(e.id), share: e.share }))
  ).filter((x): x is { religion: Religion; share: number } => Boolean(x.religion));

  const languagesRaw = aggregateWeightedIds(towns, (s) => s.languageShares);
  const languages = (
    languagesRaw.length > 0
      ? languagesRaw.map(([lid, share]) => ({ language: languageById.get(lid), share }))
      : (geography?.cellLanguages ?? []).map((e) => ({ language: languageById.get(e.id), share: e.share }))
  ).filter((x): x is { language: Language; share: number } => Boolean(x.language));

  const culturesRaw = aggregateWeightedIds(towns, (s) => {
    if (s.cultureShares && Object.keys(s.cultureShares).length > 0) return s.cultureShares;
    return s.cultureId > 0 ? { [s.cultureId]: 1 } : {};
  });
  const cultures = (
    culturesRaw.length > 0
      ? culturesRaw.map(([cid, share]) => ({ culture: cultureById.get(cid), share }))
      : (geography?.cellCultures ?? []).map((e) => ({ culture: cultureById.get(e.id), share: e.share }))
  ).filter(
    (x): x is { culture: Culture; share: number } =>
      Boolean(x.culture && isLivingCulture(x.culture)),
  );

  // High-level identity designations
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

  // Genuinely notable built landmarks only (avoid flooding realms/provinces with generic provincial buildings):
  // - Sacred temples/monasteries/shrines only in faith centers/holy sites on realm/province scopes
  // - Palaces/parliaments only on the inspected territory's own seat settlement
  // - Unique monumental wonders & high-prestige major monuments (with major civics kept as fallback on small scopes)
  // - At most one ruin entry per distinct precursor culture across the territory
  const LANDMARK_WONDER_KINDS = new Set<InstitutionKind>([
    'palace',
    'temple',
    'arcane-spire',
    'citadel',
    'university',
    'parliament',
    'monastery',
    'necropolis',
    'observatory',
    'library',
    'archive',
    'academy',
  ]);
  const SECONDARY_CIVIC_KINDS = new Set<InstitutionKind>([
    'arena',
    'racecourse',
    'theater',
    'bathhouse',
    'waterworks',
    'garden',
    'park',
  ]);
  const MONUMENTAL_TRANSIT = new Set<InstitutionKind>([
    'rail-station',
    'skyport',
    'harbor',
    'teleportation-circle',
    'caravanserai',
  ]);

  const holyCenterIds = new Set<number>();
  const holySeeIds = new Set<number>();
  for (const r of summary.religions ?? []) {
    if (r.centerSettlementId != null) holyCenterIds.add(r.centerSettlementId);
    for (const sid of r.holySiteSettlementIds ?? []) holySeeIds.add(sid);
  }

  const territoryReligionNames = new Map<number, string>(religions.map((r) => [r.religion.id, r.religion.name]));
  const scaleWeight: Record<string, number> = {
    monumental: 4,
    major: 3,
    standard: 2,
    minor: 1,
  };
  interface BuiltCandidate {
    kind: 'institution';
    settlementId: number;
    institutionId: string;
    label: string;
    settlementName: string;
    score: number;
  }
  const builtCandidates: BuiltCandidate[] = [];
  const seenLabelsPerTown = new Set<string>();
  const bestRuinBySubstrate = new Map<string, BuiltCandidate>();

  const isLocalScope = kind === 'municipality' || towns.length <= 2;
  const seatTerritoryName = kind === 'realm' ? polity?.name ?? name : kind === 'province' ? province?.name ?? name : name;

  for (const s of towns) {
    const isHearth = holyCenterIds.has(s.id);
    const isSee = holySeeIds.has(s.id);
    const isSeat = seatSettlement?.id === s.id;
    let topRelId: number | undefined;
    let topRelShare = -1;
    for (const [rawId, share] of Object.entries(s.religionShares ?? {})) {
      if (share > topRelShare) {
        topRelShare = share;
        topRelId = Number(rawId);
      }
    }
    const fallbackReligionName =
      (topRelId != null ? religionById.get(topRelId)?.name ?? territoryReligionNames.get(topRelId) : null) ??
      primaryReligion?.name ??
      null;

    for (const inst of s.institutions) {
      const sw = scaleWeight[inst.scale] ?? 1;
      const isSacredKind = SACRED_INSTITUTION_KINDS.has(inst.kind);
      const isHolySacred = (isHearth || isSee) && isSacredKind;
      const isTerritorySeatBuilding = isSeat && SEAT_INSTITUTION_KINDS.has(inst.kind);

      let worthy = false;
      if (isSacredKind) {
        worthy = isHolySacred || (isLocalScope && (inst.scale === 'monumental' || inst.scale === 'major'));
      } else if (SEAT_INSTITUTION_KINDS.has(inst.kind)) {
        worthy = isTerritorySeatBuilding;
      } else if (LANDMARK_WONDER_KINDS.has(inst.kind)) {
        worthy = inst.scale === 'monumental' || (isLocalScope && inst.scale === 'major');
      } else if (SECONDARY_CIVIC_KINDS.has(inst.kind) || MONUMENTAL_TRANSIT.has(inst.kind)) {
        worthy = inst.scale === 'monumental' || (kind === 'municipality' && inst.scale === 'major');
      }
      if (!worthy) continue;

      const label = formatInstitutionDisplayName(inst, s, {
        territoryName: isTerritorySeatBuilding ? seatTerritoryName : undefined,
        religionName: fallbackReligionName,
      });
      const dedupKey = `${s.id}:${label}`;
      if (seenLabelsPerTown.has(dedupKey)) continue;
      seenLabelsPerTown.add(dedupKey);

      const holyBoost = isHolySacred ? (isHearth ? 2_200_000 : 1_300_000) : 0;
      const seatBoost = isTerritorySeatBuilding ? 1_100_000 : 0;
      const iconicBonus =
        inst.kind === 'palace' ||
        inst.kind === 'parliament' ||
        inst.kind === 'temple' ||
        inst.kind === 'arcane-spire' ||
        inst.kind === 'university' ||
        inst.kind === 'citadel'
          ? 250_000
          : 0;
      builtCandidates.push({
        kind: 'institution',
        settlementId: s.id,
        institutionId: inst.id,
        label,
        settlementName: s.name,
        score: sw * 1_000_000 + holyBoost + seatBoost + iconicBonus + s.population,
      });
    }

    if (s.architecture?.layeringMode === 'reoccupied-ruin') {
      const substrateId = s.architecture.substrateCultureId;
      const substrateCulture = substrateId !== undefined ? cultureById.get(substrateId) : undefined;
      const substrateKey = substrateId !== undefined ? `sub-${substrateId}` : `town-${s.id}`;
      const label = formatRuinDisplayName(s, substrateCulture?.name ?? null);
      const score = 3.2 * 1_000_000 + s.population;
      const prev = bestRuinBySubstrate.get(substrateKey);
      if (!prev || score > prev.score) {
        bestRuinBySubstrate.set(substrateKey, {
          kind: 'institution',
          settlementId: s.id,
          institutionId: 'ruin-1',
          label,
          settlementName: s.name,
          score,
        });
      }
    }
  }
  for (const ruin of bestRuinBySubstrate.values()) {
    builtCandidates.push(ruin);
  }
  builtCandidates.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));

  const volcanoById = new Map((summary.volcanoes ?? []).map((v) => [v.id, v]));
  const volcanoSacredMap = summary.volcanoSacredReligionIds ?? {};
  const volcanoItems: Extract<TerritoryLandmark, { kind: 'volcano' }>[] = (geography?.volcanoIds ?? [])
    .map((vid) => volcanoById.get(vid))
    .filter((v): v is NonNullable<typeof v> => Boolean(v))
    .sort((a, b) => {
      const aSacred = (volcanoSacredMap[a.id]?.length ?? 0) > 0 ? 1 : 0;
      const bSacred = (volcanoSacredMap[b.id]?.length ?? 0) > 0 ? 1 : 0;
      if (aSacred !== bSacred) return bSacred - aSacred;
      return (
        Number(b.activity === 'active') - Number(a.activity === 'active') ||
        b.elevationMeters - a.elevationMeters ||
        a.name.localeCompare(b.name)
      );
    })
    .map((v) => ({
      kind: 'volcano',
      volcanoId: v.id,
      label: v.name,
      activity: v.activity,
      sacred: (volcanoSacredMap[v.id]?.length ?? 0) > 0,
    }));

  const isNatureAligned =
    Boolean(primaryReligion && NATURE_RELIGION_FORMS.has(primaryReligion.form)) ||
    religions.some((r) => NATURE_RELIGION_FORMS.has(r.religion.form) && r.share >= 0.25);

  const isNaturalSacred = (n: NaturalLandmarkSummary) =>
    (n.sacredReligionIds?.length ?? 0) > 0 || n.sacredReligionId != null;

  const naturalById = new Map((summary.naturalLandmarks ?? []).map((n) => [n.id, n]));
  const rawNaturalItems: NaturalLandmarkSummary[] = (geography?.naturalLandmarkIds ?? [])
    .map((lid) => naturalById.get(lid))
    .filter((n): n is NaturalLandmarkSummary => Boolean(n))
    .sort((a, b) => {
      const aSacred = isNaturalSacred(a) ? 1 : 0;
      const bSacred = isNaturalSacred(b) ? 1 : 0;
      if (aSacred !== bSacred) return bSacred - aSacred;
      return b.prominence - a.prominence || a.name.localeCompare(b.name);
    });

  // Interleave volcanoes + lakes + mountain peaks + great forests, prioritizing genuinely sacred sites.
  type NaturalEntry = Extract<TerritoryLandmark, { kind: 'volcano' | 'natural' }>;
  const combinedNatural: NaturalEntry[] = [];
  const naturalItemsMapped: Extract<TerritoryLandmark, { kind: 'natural' }>[] = rawNaturalItems.map((n) => ({
    kind: 'natural',
    landmarkId: n.id,
    naturalKind: n.kind,
    label: n.name,
    sacred: isNaturalSacred(n),
  }));

  const pickedNaturalKeys = new Set<string>();
  const keyOfNatural = (e: NaturalEntry) => (e.kind === 'volcano' ? `volc-${e.volcanoId}` : `nat-${e.landmarkId}`);
  for (const n of [...volcanoItems, ...naturalItemsMapped]) {
    if (!n.sacred) continue;
    const k = keyOfNatural(n);
    if (pickedNaturalKeys.has(k)) continue;
    combinedNatural.push(n);
    pickedNaturalKeys.add(k);
  }
  const seenKinds = new Set<string>(combinedNatural.map((e) => (e.kind === 'volcano' ? 'volcano' : e.naturalKind)));
  for (const candidate of [...volcanoItems, ...naturalItemsMapped]) {
    const k = keyOfNatural(candidate);
    if (pickedNaturalKeys.has(k)) continue;
    const cat = candidate.kind === 'volcano' ? 'volcano' : candidate.naturalKind;
    if (!seenKinds.has(cat)) {
      combinedNatural.push(candidate);
      pickedNaturalKeys.add(k);
      seenKinds.add(cat);
    }
  }
  for (const candidate of [...volcanoItems, ...naturalItemsMapped]) {
    const k = keyOfNatural(candidate);
    if (pickedNaturalKeys.has(k)) continue;
    combinedNatural.push(candidate);
    pickedNaturalKeys.add(k);
  }

  const MAX_LANDMARKS = 8;
  const targetNaturalReserve = isNatureAligned || combinedNatural.some((n) => n.kind === 'natural' && n.sacred) ? 4 : 3;
  const reservedNatural = combinedNatural.slice(0, Math.min(targetNaturalReserve, combinedNatural.length));
  const builtBudget = MAX_LANDMARKS - reservedNatural.length;
  const pickedBuilt: BuiltCandidate[] = [];
  const countPerTown = new Map<number, number>();
  const distinctTownsWithBuilt = new Set(builtCandidates.map((c) => c.settlementId)).size;

  // Round 1: pick the best landmark from each distinct city first so the capital cannot crowd everyone else out.
  for (const cand of builtCandidates) {
    if (pickedBuilt.length >= builtBudget) break;
    if ((countPerTown.get(cand.settlementId) ?? 0) >= 1) continue;
    pickedBuilt.push(cand);
    countPerTown.set(cand.settlementId, 1);
  }
  // Round 2+: fill any leftover headroom (cap at 2 per town on multi-town territories).
  const maxPerTown = distinctTownsWithBuilt > 1 ? 2 : builtBudget;
  for (const cand of builtCandidates) {
    if (pickedBuilt.length >= builtBudget) break;
    if (pickedBuilt.some((p) => p.settlementId === cand.settlementId && p.institutionId === cand.institutionId)) {
      continue;
    }
    const cur = countPerTown.get(cand.settlementId) ?? 0;
    if (cur >= maxPerTown) continue;
    pickedBuilt.push(cand);
    countPerTown.set(cand.settlementId, cur + 1);
  }

  const remainingNatural = combinedNatural
    .slice(reservedNatural.length)
    .slice(0, Math.max(0, MAX_LANDMARKS - pickedBuilt.length - reservedNatural.length));

  const majorLandmarks: TerritoryLandmark[] = [
    ...pickedBuilt.map(({ score: _score, kind, settlementId, institutionId, label, settlementName }) => ({
      kind,
      settlementId,
      institutionId,
      label,
      settlementName,
    })),
    ...reservedNatural,
    ...remainingNatural,
  ];

  return {
    kind,
    id,
    name,
    breadcrumbs,
    seat: seatSettlement ? { id: seatSettlement.id, name: seatSettlement.name, role: seatRole } : null,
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
