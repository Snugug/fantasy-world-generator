// Natural and volcanic landmark ranking for territory inspector cards.
import type { NaturalLandmarkSummary, TerritoryGeographySummary, WorldSummary } from '../../worker/protocol.js';
import type { TerritoryLandmark } from './types.js';

export type NaturalTerritoryEntry = Extract<TerritoryLandmark, { kind: 'volcano' | 'natural' }>;

function isNaturalSacred(n: NaturalLandmarkSummary): boolean {
  return (n.sacredReligionIds?.length ?? 0) > 0 || n.sacredReligionId != null;
}

function keyOfNatural(entry: NaturalTerritoryEntry): string {
  return entry.kind === 'volcano' ? `volc-${entry.volcanoId}` : `nat-${entry.landmarkId}`;
}

function collectVolcanoLandmarks(
  summary: WorldSummary,
  geography: TerritoryGeographySummary | null,
): Extract<TerritoryLandmark, { kind: 'volcano' }>[] {
  const volcanoById = new Map((summary.volcanoes ?? []).map((v) => [v.id, v]));
  const volcanoSacredMap = summary.volcanoSacredReligionIds ?? {};
  return (geography?.volcanoIds ?? [])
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
}

function collectNaturalFeatureLandmarks(
  summary: WorldSummary,
  geography: TerritoryGeographySummary | null,
): Extract<TerritoryLandmark, { kind: 'natural' }>[] {
  const naturalById = new Map((summary.naturalLandmarks ?? []).map((n) => [n.id, n]));
  return (geography?.naturalLandmarkIds ?? [])
    .map((lid) => naturalById.get(lid))
    .filter((n): n is NaturalLandmarkSummary => Boolean(n))
    .sort((a, b) => {
      const aSacred = isNaturalSacred(a) ? 1 : 0;
      const bSacred = isNaturalSacred(b) ? 1 : 0;
      if (aSacred !== bSacred) return bSacred - aSacred;
      return b.prominence - a.prominence || a.name.localeCompare(b.name);
    })
    .map((n) => ({
      kind: 'natural',
      landmarkId: n.id,
      naturalKind: n.kind,
      label: n.name,
      sacred: isNaturalSacred(n),
    }));
}

export function rankTerritoryNaturalLandmarks(
  summary: WorldSummary,
  geography: TerritoryGeographySummary | null,
): NaturalTerritoryEntry[] {
  const allCandidates: NaturalTerritoryEntry[] = [
    ...collectVolcanoLandmarks(summary, geography),
    ...collectNaturalFeatureLandmarks(summary, geography),
  ];
  const combined: NaturalTerritoryEntry[] = [];
  const pickedKeys = new Set<string>();

  for (const entry of allCandidates) {
    if (!entry.sacred) continue;
    const key = keyOfNatural(entry);
    if (pickedKeys.has(key)) continue;
    combined.push(entry);
    pickedKeys.add(key);
  }
  const seenKinds = new Set<string>(
    combined.map((e) => (e.kind === 'volcano' ? 'volcano' : e.naturalKind)),
  );
  for (const candidate of allCandidates) {
    const key = keyOfNatural(candidate);
    if (pickedKeys.has(key)) continue;
    const cat = candidate.kind === 'volcano' ? 'volcano' : candidate.naturalKind;
    if (!seenKinds.has(cat)) {
      combined.push(candidate);
      pickedKeys.add(key);
      seenKinds.add(cat);
    }
  }
  for (const candidate of allCandidates) {
    const key = keyOfNatural(candidate);
    if (pickedKeys.has(key)) continue;
    combined.push(candidate);
    pickedKeys.add(key);
  }
  return combined;
}
