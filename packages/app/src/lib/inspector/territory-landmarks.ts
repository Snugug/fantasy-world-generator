// Curated built + natural landmark ranking and selection for territory inspector cards.
import type { Culture, InstitutionKind, Religion, Settlement } from '@fantasy-maps/core';
import type {
  NaturalLandmarkSummary,
  TerritoryGeographySummary,
  WorldSummary,
} from '../../worker/protocol.js';
import {
  formatInstitutionDisplayName,
  formatRuinDisplayName,
  SACRED_INSTITUTION_KINDS,
  SEAT_INSTITUTION_KINDS,
} from './formatters.js';
import type { TerritoryKind, TerritoryLandmark } from './types.js';

const NATURE_RELIGION_FORMS = new Set<Religion['form']>(['animism']);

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

export function selectTerritoryMajorLandmarks(params: {
  kind: TerritoryKind;
  seatTerritoryName: string;
  towns: readonly Settlement[];
  seatSettlement: Settlement | null;
  summary: WorldSummary;
  geography: TerritoryGeographySummary | null;
  religions: ReadonlyArray<{ religion: Religion; share: number }>;
  primaryReligion: Religion | null;
  religionById: ReadonlyMap<number, Religion>;
  cultureById: ReadonlyMap<number, Culture>;
}): TerritoryLandmark[] {
  const {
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
  } = params;

  const holyCenterIds = new Set<number>();
  const holySeeIds = new Set<number>();
  for (const r of summary.religions ?? []) {
    if (r.centerSettlementId != null) holyCenterIds.add(r.centerSettlementId);
    for (const sid of r.holySiteSettlementIds ?? []) holySeeIds.add(sid);
  }

  const territoryReligionNames = new Map<number, string>(
    religions.map((r) => [r.religion.id, r.religion.name]),
  );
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
      (topRelId != null
        ? (religionById.get(topRelId)?.name ?? territoryReligionNames.get(topRelId))
        : null) ??
      primaryReligion?.name ??
      null;

    for (const inst of s.institutions) {
      const sw = scaleWeight[inst.scale] ?? 1;
      const isSacredKind = SACRED_INSTITUTION_KINDS.has(inst.kind);
      const isHolySacred = (isHearth || isSee) && isSacredKind;
      const isTerritorySeatBuilding = isSeat && SEAT_INSTITUTION_KINDS.has(inst.kind);

      let worthy = false;
      if (isSacredKind) {
        worthy =
          isHolySacred || (isLocalScope && (inst.scale === 'monumental' || inst.scale === 'major'));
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
  const volcanoItems: Extract<TerritoryLandmark, { kind: 'volcano' }>[] = (
    geography?.volcanoIds ?? []
  )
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

  type NaturalEntry = Extract<TerritoryLandmark, { kind: 'volcano' | 'natural' }>;
  const combinedNatural: NaturalEntry[] = [];
  const naturalItemsMapped: Extract<TerritoryLandmark, { kind: 'natural' }>[] =
    rawNaturalItems.map((n) => ({
      kind: 'natural',
      landmarkId: n.id,
      naturalKind: n.kind,
      label: n.name,
      sacred: isNaturalSacred(n),
    }));

  const pickedNaturalKeys = new Set<string>();
  const keyOfNatural = (e: NaturalEntry) =>
    e.kind === 'volcano' ? `volc-${e.volcanoId}` : `nat-${e.landmarkId}`;
  for (const n of [...volcanoItems, ...naturalItemsMapped]) {
    if (!n.sacred) continue;
    const k = keyOfNatural(n);
    if (pickedNaturalKeys.has(k)) continue;
    combinedNatural.push(n);
    pickedNaturalKeys.add(k);
  }
  const seenKinds = new Set<string>(
    combinedNatural.map((e) => (e.kind === 'volcano' ? 'volcano' : e.naturalKind)),
  );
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
  const targetNaturalReserve =
    isNatureAligned || combinedNatural.some((n) => n.kind === 'natural' && n.sacred) ? 4 : 3;
  const reservedNatural = combinedNatural.slice(
    0,
    Math.min(targetNaturalReserve, combinedNatural.length),
  );
  const builtBudget = MAX_LANDMARKS - reservedNatural.length;
  const pickedBuilt: BuiltCandidate[] = [];
  const countPerTown = new Map<number, number>();
  const distinctTownsWithBuilt = new Set(builtCandidates.map((c) => c.settlementId)).size;

  for (const cand of builtCandidates) {
    if (pickedBuilt.length >= builtBudget) break;
    if ((countPerTown.get(cand.settlementId) ?? 0) >= 1) continue;
    pickedBuilt.push(cand);
    countPerTown.set(cand.settlementId, 1);
  }
  const maxPerTown = distinctTownsWithBuilt > 1 ? 2 : builtBudget;
  for (const cand of builtCandidates) {
    if (pickedBuilt.length >= builtBudget) break;
    if (
      pickedBuilt.some(
        (p) => p.settlementId === cand.settlementId && p.institutionId === cand.institutionId,
      )
    ) {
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

  return [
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
}
