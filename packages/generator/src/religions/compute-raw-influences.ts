// `computeRawInfluences`.
import { haversineMeters } from '../det-geo.js';
import { detExp } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import type { SettlementGraph } from '../settlement-graph.js';
import { polityOfficialReligionWeight, stateHierarchyBonus } from './assign-state-religions.js';
import { BORDER_MULTIPLIER, deriveReligionEcology, ecologicalCompatibility, settlementHasHarbor } from './ecological-compatibility.js';
import { BIOMES, type Religion, type WorldState } from '@fantasy-maps/core';

/**
 * Computes raw unnormalized religious influence matrix: `raw[settlementIdx][religionIdx]`.
 */
export function computeRawInfluences(
  state: WorldState,
  graph: SettlementGraph,
  religions: readonly Religion[],
): Float64Array[] {
  const { settlements, polities, cells, meta } = state;
  const sCount = settlements.length;
  const rCount = religions.length;
  const raw: Float64Array[] = Array.from({ length: sCount }, () => new Float64Array(rCount));
  if (sCount === 0 || rCount === 0) return raw;

  const polityById = new Map(polities.map((p) => [p.id, p]));
  const radius = meta.planetRadiusMeters;

  // Precompute settlement attributes
  const sBiome = new Uint8Array(sCount);
  const sElev = new Float32Array(sCount);
  const sFlux = new Float32Array(sCount);
  const sHarbor = new Uint8Array(sCount);
  const sTradeSum = new Float32Array(sCount);
  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    sBiome[i] = cells.biomeId[s.cellId] ?? 0;
    sElev[i] = cells.elevationMeters[s.cellId] ?? 0;
    sFlux[i] = cells.runoffFlux[s.cellId] ?? 0;
    sHarbor[i] = settlementHasHarbor(state, s) ? 1 : 0;
    let tSum = 0;
    for (const e of graph.adj[i]!) tSum += e.trade;
    sTradeSum[i] = tSum;
  }

  const dist = new Float64Array(sCount);

  for (let ri = 0; ri < rCount; ri++) {
    const r = religions[ri]!;
    const hearthIdx = graph.idxById.get(r.centerSettlementId);
    if (hearthIdx === undefined) continue;

    const hearth = settlements[hearthIdx]!;
    const hearthBiomeId = sBiome[hearthIdx]!;
    const hearthBiome = BIOMES[hearthBiomeId] ?? 'temperate-grassland';
    const rEcology = deriveReligionEcology(
      r,
      hearthBiome,
      sElev[hearthIdx]!,
      sFlux[hearthIdx]!,
      sHarbor[hearthIdx] === 1,
    );
    const borderMul = BORDER_MULTIPLIER[r.outreach];
    const expansionism = Math.max(0.4, r.expansionism || 1);

    dist.fill(Infinity);
    dist[hearthIdx] = 0;
    const heap = new MinHeap();
    heap.push(hearthIdx, 0);

    while (heap.size > 0) {
      const d = heap.peekKey();
      const u = heap.popId();
      if (d > dist[u]!) continue;

      const su = settlements[u]!;
      const edges = graph.adj[u]!;
      for (let ei = 0; ei < edges.length; ei++) {
        const edge = edges[ei]!;
        const v = edge.toIdx;
        const sv = settlements[v]!;
        let cost = edge.baseCost;

        // Cultural & political friction (modulated by outreach & paradigm)
        const crossesPolity = su.polityId !== sv.polityId;
        const crossesCulture = su.cultureId !== sv.cultureId;
        const vPolity = polityById.get(sv.polityId);

        if (crossesPolity) {
          cost *= vPolity?.stateReligionId === r.id ? 0.78 : borderMul.polity;
        }
        if (crossesCulture) {
          if (r.form === 'animism') {
            // Animism follows ecology more than culture, but still slows across foreign peoples
            cost *= 1.45;
          } else if (r.form === 'veneration') {
            cost *= sv.cultureId === r.originCultureId ? 0.55 : 3.2;
          } else {
            cost *= borderMul.culture;
          }
        }

        // Paradigm-specific edge mechanics & ecological affinity
        const vBiome = BIOMES[sBiome[v]!] ?? 'temperate-grassland';
        const vEcoCompat =
          rEcology !== 'universal'
            ? ecologicalCompatibility(rEcology, vBiome, sElev[v]!, sFlux[v]!, sHarbor[v] === 1)
            : 1.0;

        if (r.form === 'animism') {
          cost *= vEcoCompat >= 0.85 ? 0.92 : Math.min(4.2, 1.15 / Math.max(0.22, vEcoCompat));
        } else if (r.form === 'veneration') {
          if (sv.cultureId === r.originCultureId) {
            cost *= edge.medium === 'sea' ? 0.48 : 0.45;
          } else {
            cost *= 2.4;
          }
        } else if (r.form === 'patron') {
          if (edge.medium === 'sea' || edge.medium === 'open-sea') cost *= rEcology === 'maritime' ? 1.25 : 4.0;
          else if (rEcology !== 'universal' && vEcoCompat < 0.5) cost *= 1.9;
        } else if (r.form === 'discipline') {
          if (sv.population >= 6_000 || sElev[v]! >= 600 || sv.administrativeTier !== 'none') {
            cost *= 0.6;
          } else {
            cost *= 1.35;
          }
          if (rEcology !== 'universal' && vEcoCompat < 0.5) cost *= 1.5;
        } else if (r.form === 'mystery') {
          if (edge.trade >= 0.5 || edge.medium === 'sea') cost *= 0.62;
        } else if (r.form === 'sovereign' && polityOfficialReligionWeight(vPolity, r.id) > 0) {
          cost *= polityOfficialReligionWeight(vPolity, r.id) >= 1 ? 0.72 : 0.85;
        } else if (rEcology !== 'universal' && vEcoCompat < 0.5) {
          cost *= 1.65;
        }

        const nextD = d + Math.max(1, cost);
        if (nextD < dist[v]!) {
          dist[v] = nextD;
          heap.push(v, nextD);
        }
      }
    }

    // Convert effective distance + paradigm affinities into raw influence scores
    const scaleKm =
      r.form === 'sovereign'
        ? 410 * expansionism
        : r.form === 'pantheon'
          ? 360 * expansionism
          : r.form === 'discipline'
            ? 380 * expansionism
            : r.form === 'communion'
              ? 340 * expansionism
              : r.form === 'patron'
                ? 220 * expansionism
                : r.form === 'mystery'
                  ? 240 * expansionism
                  : r.form === 'animism'
                    ? 210 * expansionism
                    : 300 * expansionism;
    const maxReachEff = scaleKm * (r.form === 'animism' ? 2.8 : r.form === 'mystery' ? 2.5 : 3.4);

    for (let i = 0; i < sCount; i++) {
      const s = settlements[i]!;
      const pol = polityById.get(s.polityId);
      const stateWeight = polityOfficialReligionWeight(pol, r.id);
      const isStateFaith = stateWeight > 0;

      // Mystery orders skip small villages (< 2500) unless state-adopted
      if (r.form === 'mystery' && s.population < 2_500 && !isStateFaith) {
        raw[i]![ri] = 0;
        continue;
      }

      const effD = dist[i]!;
      const withinReach = Number.isFinite(effD) && (effD <= maxReachEff || isStateFaith || (r.form === 'veneration' && s.cultureId === r.originCultureId));
      let score = withinReach && Number.isFinite(effD) ? detExp(-effD / scaleKm) : 0;

      if (i === hearthIdx) {
        score = Math.max(score, r.form === 'patron' ? 2.6 : r.form === 'mystery' ? 0.85 : 1.55);
      }

      let patronRadial = 1;
      const iBiome = BIOMES[sBiome[i]!] ?? 'temperate-grassland';
      const iEcoCompat =
        rEcology !== 'universal'
          ? ecologicalCompatibility(rEcology, iBiome, sElev[i]!, sFlux[i]!, sHarbor[i] === 1)
          : 1.0;

      if (r.form === 'patron') {
        const directKm = haversineMeters(hearth.lon, hearth.lat, s.lon, s.lat, radius) / 1000;
        patronRadial = detExp(-directKm / (210 * expansionism));
        score = score * 0.55 + patronRadial * 0.75 * (i === hearthIdx ? 2.0 : 1.0);
        if (rEcology !== 'universal' && i !== hearthIdx) {
          score *= 0.45 + 0.55 * iEcoCompat;
        }
      } else if (r.form === 'animism') {
        if (iEcoCompat >= 0.85 && effD < 520) {
          score += i === hearthIdx ? 0.5 : 0.28 * detExp(-effD / 360);
        } else if (iEcoCompat < 0.85) {
          score *= iEcoCompat;
        }
      } else if (r.form === 'veneration') {
        if (s.cultureId === r.originCultureId) {
          score += i === hearthIdx ? 0.45 : 0.32 * detExp(-effD / 520);
        } else {
          score *= 0.22;
        }
      } else if (r.form === 'discipline') {
        if (s.population >= 6_000 || sElev[i]! >= 600 || s.administrativeTier !== 'none') {
          score *= 1.4;
        } else if (s.population < 2_500 && sElev[i]! < 450) {
          score *= 0.45;
        }
        if (rEcology !== 'universal' && i !== hearthIdx) {
          score *= 0.55 + 0.45 * iEcoCompat;
        }
      } else if (r.form === 'pantheon') {
        score *= 1 + Math.min(0.28, sTradeSum[i]! * 0.12);
        if (rEcology !== 'universal' && i !== hearthIdx) {
          score *= 0.55 + 0.45 * iEcoCompat;
        }
      } else if (r.form === 'mystery') {
        const urbanPull =
          (s.population >= 15_000 ? 0.48 : s.population >= 6_000 ? 0.24 : 0.09) +
          (sHarbor[i] ? 0.14 : 0) +
          s.economy.inequality * 0.22 +
          Math.min(0.18, sTradeSum[i]! * 0.09);
        score *= urbanPull;
      }

      if (isStateFaith) {
        const stateBonus = stateHierarchyBonus(pol?.regime, s.administrativeTier, r.form) * stateWeight;
        // A physical patron's state authority also weakens far from its seat
        score += r.form === 'patron' ? stateBonus * (0.35 + 0.65 * patronRadial) : stateBonus;
      }

      raw[i]![ri] = score;
    }
  }

  // Communion network-density / critical-mass reinforcement (2 consensus relaxation passes)
  for (let ri = 0; ri < rCount; ri++) {
    if (religions[ri]!.form !== 'communion') continue;
    for (let pass = 0; pass < 2; pass++) {
      const shares = new Float64Array(sCount);
      for (let i = 0; i < sCount; i++) {
        let sum = 0;
        for (let k = 0; k < rCount; k++) sum += raw[i]![k]!;
        shares[i] = sum > 1e-9 ? raw[i]![ri]! / sum : 0;
      }
      const nextCol = new Float64Array(sCount);
      for (let i = 0; i < sCount; i++) {
        const edges = graph.adj[i]!;
        if (edges.length === 0) {
          nextCol[i] = raw[i]![ri]!;
          continue;
        }
        let commSum = 0;
        let strongNeighbors = 0;
        for (let ei = 0; ei < edges.length; ei++) {
          const e = edges[ei]!;
          const w = 1 / (1 + e.baseCost / 180);
          const ns = shares[e.toIdx]!;
          commSum += w * ns;
          if (ns >= 0.25) strongNeighbors++;
        }
        const resonance = Math.min(2.4, commSum);
        const clusterBonus = strongNeighbors >= 2 ? 0.35 * resonance * Math.min(2, strongNeighbors - 1) : 0;
        nextCol[i] = raw[i]![ri]! * (0.72 + 0.65 * resonance) + clusterBonus;
      }
      for (let i = 0; i < sCount; i++) {
        raw[i]![ri] = nextCol[i]!;
      }
    }
  }

  return raw;
}
