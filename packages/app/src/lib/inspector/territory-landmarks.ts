// Curated built + natural landmark ranking and selection for territory inspector cards.
import type { Culture, InstitutionKind, Religion, Settlement } from '@fantasy-maps/core';
import type { TerritoryGeographySummary, WorldSummary } from '../../worker/protocol.js';
import {
  formatInstitutionDisplayName,
  formatRuinDisplayName,
  SACRED_INSTITUTION_KINDS,
  SEAT_INSTITUTION_KINDS,
} from './formatters.js';
import { rankTerritoryNaturalLandmarks } from './territory-natural-landmarks.js';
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

const ICONIC_BONUS_KINDS = new Set<InstitutionKind>([
  'palace',
  'parliament',
  'temple',
  'arcane-spire',
  'university',
  'citadel',
]);

const SCALE_WEIGHT: Record<string, number> = {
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

interface BuiltLandmarkContext {
  kind: TerritoryKind;
  seatTerritoryName: string;
  seatSettlement: Settlement | null;
  isLocalScope: boolean;
  holyCenterIds: ReadonlySet<number>;
  holySeeIds: ReadonlySet<number>;
  territoryReligionNames: ReadonlyMap<number, string>;
  primaryReligion: Religion | null;
  religionById: ReadonlyMap<number, Religion>;
  cultureById: ReadonlyMap<number, Culture>;
}

function resolveSettlementFallbackReligionName(
  s: Settlement,
  ctx: BuiltLandmarkContext,
): string | null {
  let topRelId: number | undefined;
  let topRelShare = -1;
  for (const [rawId, share] of Object.entries(s.religionShares ?? {})) {
    if (share > topRelShare) {
      topRelShare = share;
      topRelId = Number(rawId);
    }
  }
  return (
    (topRelId != null
      ? (ctx.religionById.get(topRelId)?.name ?? ctx.territoryReligionNames.get(topRelId))
      : null) ??
    ctx.primaryReligion?.name ??
    null
  );
}

function isInstitutionWorthy(
  inst: Settlement['institutions'][number],
  isHolySacred: boolean,
  isTerritorySeatBuilding: boolean,
  ctx: BuiltLandmarkContext,
): boolean {
  if (SACRED_INSTITUTION_KINDS.has(inst.kind)) {
    return (
      isHolySacred || (ctx.isLocalScope && (inst.scale === 'monumental' || inst.scale === 'major'))
    );
  }
  if (SEAT_INSTITUTION_KINDS.has(inst.kind)) return isTerritorySeatBuilding;
  if (LANDMARK_WONDER_KINDS.has(inst.kind)) {
    return inst.scale === 'monumental' || (ctx.isLocalScope && inst.scale === 'major');
  }
  if (SECONDARY_CIVIC_KINDS.has(inst.kind) || MONUMENTAL_TRANSIT.has(inst.kind)) {
    return inst.scale === 'monumental' || (ctx.kind === 'municipality' && inst.scale === 'major');
  }
  return false;
}

function collectTownInstitutionCandidates(
  s: Settlement,
  ctx: BuiltLandmarkContext,
  seenLabelsPerTown: Set<string>,
  out: BuiltCandidate[],
): void {
  const isHearth = ctx.holyCenterIds.has(s.id);
  const isSee = ctx.holySeeIds.has(s.id);
  const isSeat = ctx.seatSettlement?.id === s.id;
  const fallbackReligionName = resolveSettlementFallbackReligionName(s, ctx);

  for (const inst of s.institutions) {
    const isHolySacred = (isHearth || isSee) && SACRED_INSTITUTION_KINDS.has(inst.kind);
    const isTerritorySeatBuilding = isSeat && SEAT_INSTITUTION_KINDS.has(inst.kind);
    if (!isInstitutionWorthy(inst, isHolySacred, isTerritorySeatBuilding, ctx)) continue;

    const label = formatInstitutionDisplayName(inst, s, {
      territoryName: isTerritorySeatBuilding ? ctx.seatTerritoryName : undefined,
      religionName: fallbackReligionName,
    });
    const dedupKey = `${s.id}:${label}`;
    if (seenLabelsPerTown.has(dedupKey)) continue;
    seenLabelsPerTown.add(dedupKey);

    const sw = SCALE_WEIGHT[inst.scale] ?? 1;
    const holyBoost = isHolySacred ? (isHearth ? 2_200_000 : 1_300_000) : 0;
    const seatBoost = isTerritorySeatBuilding ? 1_100_000 : 0;
    const iconicBonus = ICONIC_BONUS_KINDS.has(inst.kind) ? 250_000 : 0;
    out.push({
      kind: 'institution',
      settlementId: s.id,
      institutionId: inst.id,
      label,
      settlementName: s.name,
      score: sw * 1_000_000 + holyBoost + seatBoost + iconicBonus + s.population,
    });
  }
}

function recordTownRuinCandidate(
  s: Settlement,
  cultureById: ReadonlyMap<number, Culture>,
  bestRuinBySubstrate: Map<string, BuiltCandidate>,
): void {
  if (s.architecture?.layeringMode !== 'reoccupied-ruin') return;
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

function rankBuiltCandidates(
  towns: readonly Settlement[],
  ctx: BuiltLandmarkContext,
): BuiltCandidate[] {
  const builtCandidates: BuiltCandidate[] = [];
  const seenLabelsPerTown = new Set<string>();
  const bestRuinBySubstrate = new Map<string, BuiltCandidate>();

  for (const s of towns) {
    collectTownInstitutionCandidates(s, ctx, seenLabelsPerTown, builtCandidates);
    recordTownRuinCandidate(s, ctx.cultureById, bestRuinBySubstrate);
  }
  for (const ruin of bestRuinBySubstrate.values()) {
    builtCandidates.push(ruin);
  }
  builtCandidates.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  return builtCandidates;
}

function pickDiverseBuiltLandmarks(
  builtCandidates: readonly BuiltCandidate[],
  builtBudget: number,
): BuiltCandidate[] {
  const picked: BuiltCandidate[] = [];
  const countPerTown = new Map<number, number>();
  const distinctTowns = new Set(builtCandidates.map((c) => c.settlementId)).size;

  for (const cand of builtCandidates) {
    if (picked.length >= builtBudget) break;
    if ((countPerTown.get(cand.settlementId) ?? 0) >= 1) continue;
    picked.push(cand);
    countPerTown.set(cand.settlementId, 1);
  }
  const maxPerTown = distinctTowns > 1 ? 2 : builtBudget;
  for (const cand of builtCandidates) {
    if (picked.length >= builtBudget) break;
    if (
      picked.some(
        (p) => p.settlementId === cand.settlementId && p.institutionId === cand.institutionId,
      )
    ) {
      continue;
    }
    const cur = countPerTown.get(cand.settlementId) ?? 0;
    if (cur >= maxPerTown) continue;
    picked.push(cand);
    countPerTown.set(cand.settlementId, cur + 1);
  }
  return picked;
}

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
  const { kind, towns, summary, geography, religions, primaryReligion } = params;
  const holyCenterIds = new Set<number>();
  const holySeeIds = new Set<number>();
  for (const r of summary.religions ?? []) {
    if (r.centerSettlementId != null) holyCenterIds.add(r.centerSettlementId);
    for (const sid of r.holySiteSettlementIds ?? []) holySeeIds.add(sid);
  }

  const builtCandidates = rankBuiltCandidates(towns, {
    kind,
    seatTerritoryName: params.seatTerritoryName,
    seatSettlement: params.seatSettlement,
    isLocalScope: kind === 'municipality' || towns.length <= 2,
    holyCenterIds,
    holySeeIds,
    territoryReligionNames: new Map(religions.map((r) => [r.religion.id, r.religion.name])),
    primaryReligion,
    religionById: params.religionById,
    cultureById: params.cultureById,
  });

  const combinedNatural = rankTerritoryNaturalLandmarks(summary, geography);
  const isNatureAligned =
    Boolean(primaryReligion && NATURE_RELIGION_FORMS.has(primaryReligion.form)) ||
    religions.some((r) => NATURE_RELIGION_FORMS.has(r.religion.form) && r.share >= 0.25);

  const MAX_LANDMARKS = 8;
  const targetNaturalReserve =
    isNatureAligned || combinedNatural.some((n) => n.kind === 'natural' && n.sacred) ? 4 : 3;
  const reservedNatural = combinedNatural.slice(
    0,
    Math.min(targetNaturalReserve, combinedNatural.length),
  );
  const pickedBuilt = pickDiverseBuiltLandmarks(
    builtCandidates,
    MAX_LANDMARKS - reservedNatural.length,
  );
  const remainingNatural = combinedNatural
    .slice(reservedNatural.length)
    .slice(0, Math.max(0, MAX_LANDMARKS - pickedBuilt.length - reservedNatural.length));

  return [
    ...pickedBuilt.map(({ kind, settlementId, institutionId, label, settlementName }) => ({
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
