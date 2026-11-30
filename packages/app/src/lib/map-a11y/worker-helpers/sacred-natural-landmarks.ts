// Per-religion sacred natural landmark scoring and post-designation forest naming.
import { haversineMeters, type WorldState } from '@fantasy-maps/core';
import type { NaturalLandmarkSummary } from '../../../worker/protocol.js';
import type {
  DeferredForest,
  NaturalLandmarkContext,
  SacredCandidate,
} from './natural-landmark-types.js';

export function assignSacredNaturalLandmarks(
  state: WorldState,
  ctx: NaturalLandmarkContext,
  sacredCandidates: readonly SacredCandidate[],
  volcanoSacredReligionIds: Record<number, number[]>,
): void {
  const { mesh, cells } = state;
  if ((state.religions?.length ?? 0) === 0 || sacredCandidates.length === 0 || mesh.cellCount <= 0) {
    return;
  }

  const religionCellCounts = new Map<number, number>();
  for (let c = 0; c < mesh.cellCount; c++) {
    if ((cells.elevationMeters[c] ?? -1) < 0 || (cells.waterbodyId[c] ?? -1) !== -1) continue;
    const rid = cells.religionId[c] ?? 0;
    if (rid > 0) religionCellCounts.set(rid, (religionCellCounts.get(rid) ?? 0) + 1);
  }

  const candidateRelCounts = sacredCandidates.map((cand) => {
    const counts = new Map<number, number>();
    for (const cid of cand.cellIds) {
      const rid = cells.religionId[cid] ?? 0;
      if (rid > 0) counts.set(rid, (counts.get(rid) ?? 0) + 1);
    }
    return counts;
  });

  const minSpacingKm = Math.min(150, ctx.widthKm * 0.12);
  for (const r of state.religions ?? []) {
    const relCells = religionCellCounts.get(r.id) ?? 0;
    if (relCells === 0) continue;

    const tenets = r.tenets ?? [];
    const spheres = (r.deities ?? []).map((d) => d.sphere);
    const hasGrovesTenet =
      tenets.includes('Sacred Groves') || spheres.some((s) => /grove|root|canopy|wood/i.test(s));
    const hasWatersTenet =
      tenets.includes('Sacred Waters') ||
      tenets.includes('Tidal Offerings') ||
      spheres.some((s) => /river|spring|tide|sea|water/i.test(s));
    const hasPeaksTenet =
      tenets.includes('Highland Sanctuaries') ||
      spheres.some((s) => /peak|stone|flame|crag|ascent|mountain/i.test(s));
    const hasLandmarksTenet = tenets.includes('Sacred Landmarks');

    const isAnimism = r.form === 'animism';
    const isMidNature = r.form === 'discipline' || r.form === 'pantheon' || r.form === 'patron';
    const isDoctrinal = !isAnimism && !isMidNature;

    const maxSacred = isAnimism
      ? relCells >= 120
        ? 3
        : relCells >= 30
          ? 2
          : 1
      : isMidNature
        ? (hasPeaksTenet || hasWatersTenet || hasGrovesTenet) && relCells >= 140
          ? 2
          : 1
        : 1;
    const minScore = isAnimism ? 85 : isMidNature ? 125 : 155;

    const anchorPoints: Array<{ lon: number; lat: number }> = [];
    const centerS = ctx.settlementById.get(r.centerSettlementId);
    if (centerS) anchorPoints.push({ lon: centerS.lon, lat: centerS.lat });
    for (const hsId of r.holySiteSettlementIds ?? []) {
      const hs = ctx.settlementById.get(hsId);
      if (hs) anchorPoints.push({ lon: hs.lon, lat: hs.lat });
    }

    let highestSummitIdx = -1;
    let highestSummitElev = -Infinity;
    for (let i = 0; i < sacredCandidates.length; i++) {
      const cand = sacredCandidates[i]!;
      if (cand.kind !== 'peak' && cand.kind !== 'volcano') continue;
      const primaryRel = cells.religionId[cand.primaryCellId] ?? 0;
      const ringShare = (candidateRelCounts[i]!.get(r.id) ?? 0) / Math.max(1, cand.cellIds.length);
      if ((primaryRel === r.id || ringShare >= 0.3) && cand.elevationMeters > highestSummitElev) {
        highestSummitElev = cand.elevationMeters;
        highestSummitIdx = i;
      }
    }

    const scored: Array<{ idx: number; score: number }> = [];
    for (let i = 0; i < sacredCandidates.length; i++) {
      const cand = sacredCandidates[i]!;
      if (cand.kind === 'forest' && !isAnimism && !hasGrovesTenet && !hasLandmarksTenet) {
        continue;
      }

      let minDistKm = Infinity;
      for (const ap of anchorPoints) {
        const dKm = haversineMeters(cand.lon, cand.lat, ap.lon, ap.lat, ctx.planetR) / 1000;
        if (dKm < minDistKm) minDistKm = dKm;
      }

      const primaryRel = cells.religionId[cand.primaryCellId] ?? 0;
      const share = (candidateRelCounts[i]!.get(r.id) ?? 0) / Math.max(1, cand.cellIds.length);
      if (cand.kind === 'peak' || cand.kind === 'volcano') {
        if (primaryRel !== r.id && share < 0.3) continue;
      } else {
        const reqShare = minDistKm <= 120 ? 0.35 : 0.45;
        if (share < reqShare) continue;
      }

      if (isDoctrinal && anchorPoints.length > 0 && minDistKm > 320 && i !== highestSummitIdx) {
        continue;
      }

      let theologyAffinity = 0;
      if (cand.kind === 'volcano') {
        theologyAffinity =
          (hasPeaksTenet ? 130 : isAnimism || isMidNature ? 65 : 35) +
          (cand.isActiveVolcano ? 25 : 0);
      } else if (cand.kind === 'peak') {
        theologyAffinity = hasPeaksTenet
          ? 125
          : isAnimism || r.form === 'discipline' || r.form === 'pantheon'
            ? 60
            : cand.elevationMeters >= 1800
              ? 30
              : 0;
      } else if (cand.kind === 'lake') {
        theologyAffinity = hasWatersTenet
          ? 130
          : isAnimism
            ? 60
            : isMidNature
              ? 40
              : cand.areaKm2 >= 300 || minDistKm <= 120
                ? 25
                : 0;
      } else {
        theologyAffinity = hasGrovesTenet ? 135 : isAnimism && hasLandmarksTenet ? 70 : 45;
      }

      let prominenceScore = 0;
      if (cand.kind === 'volcano') {
        prominenceScore = Math.min(
          90,
          cand.elevationMeters / 40 + (cand.isActiveVolcano ? 30 : 0),
        );
      } else if (cand.kind === 'peak') {
        prominenceScore = Math.min(85, Math.max(0, (cand.elevationMeters - 1000) / 30));
      } else if (cand.kind === 'lake') {
        prominenceScore = Math.min(80, Math.log1p(Math.max(1, cand.areaKm2)) * 10);
      } else {
        prominenceScore = Math.max(5, Math.min(55, 55 - Math.abs(cand.areaKm2 - 2200) / 150));
      }

      const proximityBonus =
        anchorPoints.length === 0
          ? 0
          : minDistKm <= 120
            ? 70
            : minDistKm <= 280
              ? 45
              : minDistKm <= 550
                ? 20
                : 0;

      const totalScore = theologyAffinity + prominenceScore + proximityBonus;
      if (totalScore >= minScore) {
        scored.push({ idx: i, score: totalScore });
      }
    }

    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    const chosenIndices: number[] = [];
    const pickedKinds = new Map<SacredCandidate['kind'], number>();
    const remaining = [...scored];

    while (chosenIndices.length < maxSacred && remaining.length > 0) {
      let bestPos = -1;
      let bestAdj = -Infinity;
      for (let pos = 0; pos < remaining.length; pos++) {
        const item = remaining[pos]!;
        const cand = sacredCandidates[item.idx]!;
        let tooClose = false;
        for (const prevIdx of chosenIndices) {
          const prev = sacredCandidates[prevIdx]!;
          if (haversineMeters(cand.lon, cand.lat, prev.lon, prev.lat, ctx.planetR) < minSpacingKm * 1000) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;

        const dupKind = (pickedKinds.get(cand.kind) ?? 0) > 0;
        const specificTenet =
          (cand.kind === 'forest' && hasGrovesTenet) ||
          (cand.kind === 'lake' && hasWatersTenet) ||
          ((cand.kind === 'peak' || cand.kind === 'volcano') && hasPeaksTenet);
        const adj = item.score - (dupKind && !specificTenet ? 30 : 0);
        if (adj >= minScore && adj > bestAdj) {
          bestAdj = adj;
          bestPos = pos;
        }
      }
      if (bestPos < 0) break;
      const picked = remaining.splice(bestPos, 1)[0]!;
      const cand = sacredCandidates[picked.idx]!;
      chosenIndices.push(picked.idx);
      pickedKinds.set(cand.kind, (pickedKinds.get(cand.kind) ?? 0) + 1);

      if (cand.volcanoId !== undefined) {
        const arr = volcanoSacredReligionIds[cand.volcanoId] ?? [];
        if (!arr.includes(r.id)) arr.push(r.id);
        volcanoSacredReligionIds[cand.volcanoId] = arr;
      } else if (cand.ref) {
        const arr = cand.ref.sacredReligionIds ?? [];
        if (!arr.includes(r.id)) arr.push(r.id);
        cand.ref.sacredReligionIds = arr;
        if (cand.ref.sacredReligionId === undefined) {
          cand.ref.sacredReligionId = r.id;
          cand.ref.prominence += cand.kind === 'peak' ? 400 : 300;
        }
      }
    }
  }
}

export function finalizeForestLandmarks(
  state: WorldState,
  ctx: NaturalLandmarkContext,
  pendingForests: readonly DeferredForest[],
  naturalLandmarks: NaturalLandmarkSummary[],
): void {
  const { mesh } = state;
  for (const df of pendingForests) {
    const isSacred = (df.sacredReligionIds?.length ?? 0) > 0 || df.sacredReligionId !== undefined;
    let candidates: string[];
    if (isSacred) {
      candidates = [
        ...ctx.prioritizeCandidate(
          [`${df.word} Grove`, `${df.word} Sacred Wood`, `${df.word} Sanctuary Wood`],
          [0.55, 0.25, 0.2],
        ),
        `${df.word} Wood`,
      ];
    } else if (df.biome === 'boreal-forest') {
      candidates = [
        ...ctx.prioritizeCandidate(
          [`${df.word} Taiga`, `${df.word} Pines`, `${df.word} Boreal Wood`],
          [0.5, 0.3, 0.2],
        ),
        `${df.word} Wood`,
      ];
    } else if (df.biome === 'temperate-rainforest') {
      candidates = [
        ...ctx.prioritizeCandidate(
          [`${df.word} Wildwood`, `${df.word} Rainforest`, `${df.word} Moss Wood`],
          [0.5, 0.3, 0.2],
        ),
        `${df.word} Wood`,
      ];
    } else if (df.biome === 'tropical-seasonal-forest' || df.biome === 'tropical-rainforest') {
      candidates = [
        ...ctx.prioritizeCandidate(
          [`${df.word} Jungle`, `${df.word} Deepwood`, `${df.word} Canopy`],
          [0.55, 0.25, 0.2],
        ),
        `${df.word} Wilds`,
      ];
    } else if (df.meanElev >= 550) {
      candidates = [
        ...ctx.prioritizeCandidate(
          [`${df.word} Wold`, `${df.word} Highwood`, `${df.word} Ridgewood`],
          [0.4, 0.35, 0.25],
        ),
        `${df.word} Forest`,
      ];
    } else {
      candidates = ctx.prioritizeCandidate(
        [`${df.word} Forest`, `${df.word} Wood`, `${df.word} Weald`, `${df.word} Timberland`],
        [0.48, 0.24, 0.16, 0.12],
      );
    }

    const name = ctx.makeUniqueName(candidates);
    naturalLandmarks.push({
      id: df.id,
      kind: 'forest',
      name,
      lon: mesh.cellLon[df.centerCell]!,
      lat: mesh.cellLat[df.centerCell]!,
      cellId: df.centerCell,
      ...(df.sacredReligionId !== undefined ? { sacredReligionId: df.sacredReligionId } : {}),
      ...(df.sacredReligionIds && df.sacredReligionIds.length > 0
        ? { sacredReligionIds: df.sacredReligionIds }
        : {}),
      polityId: df.pid,
      ...(df.polityIds && df.polityIds.length > 0 ? { polityIds: df.polityIds } : {}),
      provinceId: df.provId,
      municipalityId: df.muniId,
      prominence: df.prominence,
      areaKm2: df.areaKm2,
      ...(df.outlines.length > 0
        ? { outlines: df.outlines, ...(df.bounds ? { bounds: df.bounds } : {}) }
        : {}),
    });
  }
}
