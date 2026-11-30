import {
  BIOMES,
  CITY_METER_SCALE,
  createPrng,
  degToRad,
  deriveSeed,
  haversineMeters,
  lonLatToMercatorNormalized,
  mercatorNormalizedToLonLat,
  type Biome,
  type GeoBounds,
  type RealizedSettlementGeometry,
  type Religion,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { generateMarkovWord } from '@fantasy-maps/generator';
import { computePolityLabelAnchors } from '@fantasy-maps/tiles';
import type {
  CityA11yLandmark,
  CityA11yWard,
  NaturalLandmarkSummary,
  PolityGeoSummary,
  TerritoryGeographySummary,
} from '../../worker/protocol.js';

/** Projects local settlement meters using the exact linearized Web Mercator basis used by city-tile.ts. */
function cityMetersToLonLat(
  originLon: number,
  originLat: number,
  dxMeters: number,
  dyMeters: number,
  planetRadiusMeters: number,
): [number, number] {
  const [originNx, originNy] = lonLatToMercatorNormalized(originLon, originLat);
  const cosLat = Math.max(1e-4, Math.cos(degToRad(originLat)));
  const worldMetersAtLat = 2 * Math.PI * planetRadiusMeters * cosLat;
  const nx = Math.min(1, Math.max(0, originNx + dxMeters / worldMetersAtLat));
  const ny = Math.min(1 - 1e-7, Math.max(1e-7, originNy - dyMeters / worldMetersAtLat));
  return mercatorNormalizedToLonLat(nx, ny);
}

/** Computes geographic bounds and exact country-label anchors for each polity, falling back to centroid/capital. */
export function computePolityGeoSummaries(state: WorldState): Record<number, PolityGeoSummary> {
  const accum = new Map<
    number,
    {
      minLon: number;
      minLat: number;
      maxLon: number;
      maxLat: number;
      sumLon: number;
      sumLat: number;
      count: number;
    }
  >();

  const { cells, mesh } = state;
  for (let i = 0; i < mesh.cellCount; i++) {
    if (cells.elevationMeters[i]! < 0) continue;
    const pid = cells.polityId[i]!;
    if (pid <= 0) continue;
    const lon = mesh.cellLon[i]!;
    const lat = mesh.cellLat[i]!;
    let entry = accum.get(pid);
    if (!entry) {
      entry = {
        minLon: lon,
        minLat: lat,
        maxLon: lon,
        maxLat: lat,
        sumLon: lon,
        sumLat: lat,
        count: 1,
      };
      accum.set(pid, entry);
    } else {
      if (lon < entry.minLon) entry.minLon = lon;
      if (lon > entry.maxLon) entry.maxLon = lon;
      if (lat < entry.minLat) entry.minLat = lat;
      if (lat > entry.maxLat) entry.maxLat = lat;
      entry.sumLon += lon;
      entry.sumLat += lat;
      entry.count++;
    }
  }

  const labelAnchors =
    mesh.cellNeighborOffsets && mesh.cellNeighborIds && mesh.cellBoundaryFlags
      ? computePolityLabelAnchors(state)
      : null;

  const settlementById = new Map(state.settlements.map((s) => [s.id, s]));
  const result: Record<number, PolityGeoSummary> = {};

  for (const polity of state.polities) {
    const entry = accum.get(polity.id);
    if (entry && entry.count > 0) {
      const bounds: GeoBounds = {
        minLon: entry.minLon,
        minLat: entry.minLat,
        maxLon: entry.maxLon,
        maxLat: entry.maxLat,
      };
      const labelAnchor = labelAnchors?.get(polity.id);
      result[polity.id] = {
        anchorLon: labelAnchor ? labelAnchor[0] : entry.sumLon / entry.count,
        anchorLat: labelAnchor ? labelAnchor[1] : entry.sumLat / entry.count,
        bounds,
      };
    } else {
      const cap = settlementById.get(polity.capitalSettlementId);
      const anchorLon = cap ? cap.lon : (state.meta.bounds.minLon + state.meta.bounds.maxLon) * 0.5;
      const anchorLat = cap ? cap.lat : (state.meta.bounds.minLat + state.meta.bounds.maxLat) * 0.5;
      const pad = 0.5;
      result[polity.id] = {
        anchorLon,
        anchorLat,
        bounds: {
          minLon: anchorLon - pad,
          minLat: anchorLat - pad,
          maxLon: anchorLon + pad,
          maxLat: anchorLat + pad,
        },
      };
    }
  }

  return result;
}

interface TerritoryAccum {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  sumLon: number;
  sumLat: number;
  count: number;
  biomeCounts: Map<number, number>;
  minElevM: number;
  maxElevM: number;
  minTempC: number;
  maxTempC: number;
  sumPrecipMm: number;
  peakSeismic: number;
  religionCounts: Map<number, number>;
  languageCounts: Map<number, number>;
  cultureCounts: Map<number, number>;
}

function addCellToAccum(
  map: Map<string, TerritoryAccum>,
  key: string,
  lon: number,
  lat: number,
  biomeId: number,
  elev: number,
  temp: number,
  precip: number,
  seismic: number,
  religionId: number,
  languageId: number,
  cultureId: number,
): void {
  let entry = map.get(key);
  if (!entry) {
    entry = {
      minLon: lon,
      minLat: lat,
      maxLon: lon,
      maxLat: lat,
      sumLon: lon,
      sumLat: lat,
      count: 0,
      biomeCounts: new Map(),
      minElevM: elev,
      maxElevM: elev,
      minTempC: temp,
      maxTempC: temp,
      sumPrecipMm: 0,
      peakSeismic: seismic,
      religionCounts: new Map(),
      languageCounts: new Map(),
      cultureCounts: new Map(),
    };
    map.set(key, entry);
  } else {
    if (lon < entry.minLon) entry.minLon = lon;
    if (lon > entry.maxLon) entry.maxLon = lon;
    if (lat < entry.minLat) entry.minLat = lat;
    if (lat > entry.maxLat) entry.maxLat = lat;
    if (elev < entry.minElevM) entry.minElevM = elev;
    if (elev > entry.maxElevM) entry.maxElevM = elev;
    if (temp < entry.minTempC) entry.minTempC = temp;
    if (temp > entry.maxTempC) entry.maxTempC = temp;
    if (seismic > entry.peakSeismic) entry.peakSeismic = seismic;
  }
  entry.sumLon += lon;
  entry.sumLat += lat;
  entry.sumPrecipMm += precip;
  entry.count++;
  entry.biomeCounts.set(biomeId, (entry.biomeCounts.get(biomeId) ?? 0) + 1);
  if (religionId > 0) entry.religionCounts.set(religionId, (entry.religionCounts.get(religionId) ?? 0) + 1);
  if (languageId > 0) entry.languageCounts.set(languageId, (entry.languageCounts.get(languageId) ?? 0) + 1);
  if (cultureId > 0) entry.cultureCounts.set(cultureId, (entry.cultureCounts.get(cultureId) ?? 0) + 1);
}

function normalizeIdShares(counts: Map<number, number>, total: number): Array<{ id: number; share: number }> {
  if (total <= 0) return [];
  const out: Array<{ id: number; share: number }> = [];
  for (const [id, count] of counts) {
    if (count > 0) out.push({ id, share: count / total });
  }
  out.sort((a, b) => b.share - a.share || a.id - b.id);
  return out;
}

const FOREST_BIOMES = new Set<Biome>([
  'boreal-forest',
  'temperate-rainforest',
  'temperate-deciduous-forest',
  'tropical-seasonal-forest',
  'tropical-rainforest',
]);

interface SacredCandidate {
  id: string;
  kind: 'lake' | 'peak' | 'forest' | 'volcano';
  lon: number;
  lat: number;
  primaryCellId: number;
  cellIds: readonly number[];
  elevationMeters: number;
  areaKm2: number;
  isActiveVolcano?: boolean;
  ref: { sacredReligionId?: number; sacredReligionIds?: number[]; prominence: number } | null;
  volcanoId?: number;
}

interface DeferredForest {
  id: string;
  centerCell: number;
  tract: number[];
  word: string;
  biome: Biome;
  meanElev: number;
  pid: number;
  polityIds?: number[];
  provId: number;
  muniId: number;
  outlines: number[][];
  bounds: GeoBounds | undefined;
  areaKm2: number;
  prominence: number;
  sacredReligionId?: number;
  sacredReligionIds?: number[];
}

/**
 * Extracts closed, 1-pass Chaikin-smoothed geographic boundary rings (`[lon0, lat0, ...]`) for
 * a set of contiguous or disjoint Voronoi cells (canceling interior half-edges, preserving holes).
 */
export function extractCellsBoundaryRings(
  mesh: Pick<WorldState['mesh'], 'cellVertexOffsets' | 'cellVertexIds' | 'vertexLon' | 'vertexLat'>,
  cellIds: readonly number[],
  mapBounds?: GeoBounds,
): number[][] {
  if (!mesh.cellVertexOffsets || !mesh.cellVertexIds || cellIds.length === 0) return [];

  const outEdges = new Map<number, number[]>();
  const addHalfEdge = (u: number, v: number) => {
    const rev = outEdges.get(v);
    if (rev) {
      const idx = rev.indexOf(u);
      if (idx !== -1) {
        rev.splice(idx, 1);
        if (rev.length === 0) outEdges.delete(v);
        return;
      }
    }
    const list = outEdges.get(u);
    if (list) list.push(v);
    else outEdges.set(u, [v]);
  };

  for (const c of cellIds) {
    const s = mesh.cellVertexOffsets[c];
    const e = mesh.cellVertexOffsets[c + 1];
    if (s === undefined || e === undefined || e - s < 3) continue;

    const vids: number[] = [];
    for (let i = s; i < e; i++) {
      const vid = mesh.cellVertexIds[i]!;
      if (vids.length === 0 || vids[vids.length - 1] !== vid) {
        vids.push(vid);
      }
    }
    while (vids.length >= 2 && vids[0] === vids[vids.length - 1]) {
      vids.pop();
    }
    if (vids.length < 3) continue;

    let area2 = 0;
    for (let i = 0, len = vids.length, j = len - 1; i < len; j = i++) {
      const vj = vids[j]!;
      const vi = vids[i]!;
      area2 +=
        mesh.vertexLon[vj]! * mesh.vertexLat[vi]! - mesh.vertexLon[vi]! * mesh.vertexLat[vj]!;
    }
    if (area2 < 0) vids.reverse();

    for (let k = 0; k < vids.length; k++) {
      const u = vids[k]!;
      const v = vids[(k + 1) % vids.length]!;
      if (u !== v) addHalfEdge(u, v);
    }
  }

  const rawLoops: number[][] = [];
  while (outEdges.size > 0) {
    const iter = outEdges.entries().next();
    if (iter.done) break;
    const [startU, firstList] = iter.value;
    if (firstList.length === 0) {
      outEdges.delete(startU);
      continue;
    }

    const loop: number[] = [startU];
    let cur = firstList.pop()!;
    if (firstList.length === 0) outEdges.delete(startU);

    let closed = false;
    let safety = 0;
    const maxSteps = 50_000;
    while (safety++ < maxSteps) {
      if (cur === startU) {
        closed = true;
        break;
      }
      loop.push(cur);
      const nextList = outEdges.get(cur);
      if (!nextList || nextList.length === 0) {
        outEdges.delete(cur);
        break;
      }
      const next = nextList.pop()!;
      if (nextList.length === 0) outEdges.delete(cur);
      cur = next;
    }

    if (closed && loop.length >= 3) {
      rawLoops.push(loop);
    }
  }

  const clampLon = (x: number) =>
    mapBounds ? Math.max(mapBounds.minLon, Math.min(mapBounds.maxLon, x)) : x;
  const clampLat = (y: number) =>
    mapBounds ? Math.max(mapBounds.minLat, Math.min(mapBounds.maxLat, y)) : y;

  const rings: number[][] = [];
  for (const loop of rawLoops) {
    const n = loop.length;
    const flat: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = loop[i]!;
      const b = loop[(i + 1) % n]!;
      const ax = mesh.vertexLon[a]!;
      const ay = mesh.vertexLat[a]!;
      const bx = mesh.vertexLon[b]!;
      const by = mesh.vertexLat[b]!;
      flat.push(
        clampLon(0.75 * ax + 0.25 * bx),
        clampLat(0.75 * ay + 0.25 * by),
        clampLon(0.25 * ax + 0.75 * bx),
        clampLat(0.25 * ay + 0.75 * by),
      );
    }
    if (flat.length >= 6) rings.push(flat);
  }
  return rings;
}

/** Computes the geographic bounding box enclosing one or more flattened rings `[lon0, lat0, ...]`. */
export function computeRingsBounds(outlines: readonly number[][]): GeoBounds | undefined {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  let hasPoint = false;
  for (const ring of outlines) {
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const x = ring[i]!;
      const y = ring[i + 1]!;
      if (x < minLon) minLon = x;
      if (x > maxLon) maxLon = x;
      if (y < minLat) minLat = y;
      if (y > maxLat) maxLat = y;
      hasPoint = true;
    }
  }
  return hasPoint ? { minLon, minLat, maxLon, maxLat } : undefined;
}

/**
 * Computes the spherical surface area (km²) enclosed by one or more flattened `[lon0, lat0, ...]` rings
 * (CCW outer rings contribute positive area and CW interior holes subtract automatically).
 */
export function computeRingsAreaKm2(
  outlines: readonly number[][],
  planetRadiusMeters: number,
): number {
  if (outlines.length === 0 || planetRadiusMeters <= 0) return 0;
  const rKm = planetRadiusMeters / 1000;
  const deg2Rad = Math.PI / 180;
  let signedTotal = 0;
  for (const ring of outlines) {
    const n = ring.length >> 1;
    if (n < 3) continue;
    let ringSum = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const lon1 = ring[i * 2]! * deg2Rad;
      const lat1 = ring[i * 2 + 1]! * deg2Rad;
      const lon2 = ring[j * 2]! * deg2Rad;
      const lat2 = ring[j * 2 + 1]! * deg2Rad;
      ringSum += (lon2 - lon1) * (Math.sin(lat1) + Math.sin(lat2));
    }
    signedTotal += -0.5 * rKm * rKm * ringSum;
  }
  return Math.abs(signedTotal);
}

/** Min-heap helper for fast multi-source geodesic/topographic Voronoi subdivision inside large forests. */
function pushHeap(
  heap: Array<{ cell: number; seedIdx: number; cost: number }>,
  item: { cell: number; seedIdx: number; cost: number },
): void {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heap[p]!.cost <= heap[i]!.cost) break;
    const tmp = heap[p]!;
    heap[p] = heap[i]!;
    heap[i] = tmp;
    i = p;
  }
}

function popHeap(
  heap: Array<{ cell: number; seedIdx: number; cost: number }>,
): { cell: number; seedIdx: number; cost: number } | undefined {
  const top = heap[0];
  const last = heap.pop();
  if (heap.length > 0 && last) {
    heap[0] = last;
    let i = 0;
    const n = heap.length;
    while (true) {
      let best = i;
      const l = i * 2 + 1;
      const r = l + 1;
      if (l < n && heap[l]!.cost < heap[best]!.cost) best = l;
      if (r < n && heap[r]!.cost < heap[best]!.cost) best = r;
      if (best === i) break;
      const tmp = heap[i]!;
      heap[i] = heap[best]!;
      heap[best] = tmp;
      i = best;
    }
  }
  return top;
}

/**
 * Extracts deterministic named natural landmarks (Lakes, Mountain Peaks, and realistically
 * subdivided Forests) across both realms and unclaimed wilderness, with smoothed boundary rings
 * and area bounds for Lakes and Forests.
 */
export function extractNaturalLandmarks(state: WorldState): {
  naturalLandmarks: NaturalLandmarkSummary[];
  lakeNames: Record<number, string>;
  lakeOutlines: Record<number, number[][]>;
  volcanoSacredReligionIds: Record<number, number[]>;
} {
  const { mesh, cells, meta } = state;
  const rng = createPrng(deriveSeed(meta.worldSeed, 'natural-landmarks'));
  const cultureById = new Map((state.cultures ?? []).map((c) => [c.id, c]));
  const namebaseById = new Map((state.namebases ?? []).map((nb) => [nb.id, nb]));
  const defaultNamebase = (state.namebases ?? [])[0];
  const livingSettlements = (state.settlements ?? []).filter((s) => s.cultureId > 0);
  const settlementById = new Map((state.settlements ?? []).map((s) => [s.id, s]));
  const hasNeighbors = Boolean(mesh.cellNeighborOffsets && mesh.cellNeighborIds);
  const occupiedPointCells = new Set<number>();
  for (const s of state.settlements ?? []) occupiedPointCells.add(s.cellId);
  for (const rs of state.ruralSites ?? []) occupiedPointCells.add(rs.cellId);
  for (const v of state.volcanoes ?? []) occupiedPointCells.add(v.cellId);
  const nearOccupiedCells = new Set<number>();
  if (hasNeighbors) {
    for (const oc of occupiedPointCells) {
      if (oc < 0 || oc >= mesh.cellCount) continue;
      const s = mesh.cellNeighborOffsets[oc]!;
      const e = mesh.cellNeighborOffsets[oc + 1]!;
      for (let i = s; i < e; i++) nearOccupiedCells.add(mesh.cellNeighborIds[i]!);
    }
  }

  const minLon = meta.bounds?.minLon ?? -180;
  const maxLon = meta.bounds?.maxLon ?? 180;
  const minLat = meta.bounds?.minLat ?? -90;
  const maxLat = meta.bounds?.maxLat ?? 90;
  const midLon = (minLon + maxLon) * 0.5;
  const midLat = (minLat + maxLat) * 0.5;
  const planetR = meta.planetRadiusMeters ?? 6_371_000;
  const widthKm = Math.max(10, haversineMeters(minLon, midLat, maxLon, midLat, planetR) / 1000);
  const heightKm = Math.max(10, haversineMeters(midLon, minLat, midLon, maxLat, planetR) / 1000);
  const avgCellAreaKm2 = Math.max(10, (widthKm * heightKm) / Math.max(1, mesh.cellCount));
  const approxCellSpacingKm = Math.sqrt(avgCellAreaKm2);
  const minForestCells = Math.max(2, Math.round(450 / avgCellAreaKm2));
  const targetForestCells = Math.max(3, Math.round(5_500 / avgCellAreaKm2));
  const maxForestCells = Math.max(6, Math.round(9_500 / avgCellAreaKm2));

  const usedWords = new Set<string>();
  const usedNames = new Set<string>((state.volcanoes ?? []).map((v) => v.name));
  const prioritizeCandidate = (
    candidates: readonly string[],
    weights?: readonly number[],
  ): string[] => {
    if (candidates.length <= 1) return [...candidates];
    let idx = 0;
    if (weights && weights.length === candidates.length) {
      let total = 0;
      for (const w of weights) total += w;
      let r = rng.next() * total;
      for (let i = 0; i < weights.length; i++) {
        r -= weights[i]!;
        if (r <= 0) {
          idx = i;
          break;
        }
      }
    } else {
      idx = Math.floor(rng.next() * candidates.length);
    }
    return [candidates[idx]!, ...candidates.filter((_, i) => i !== idx)];
  };
  const pickWord = (cellId: number, fallbackLon?: number, fallbackLat?: number): string => {
    let cid = cellId >= 0 && cellId < mesh.cellCount ? (cells.cultureId[cellId] ?? 0) : 0;
    if (cid <= 0 && livingSettlements.length > 0) {
      const qLon = fallbackLon ?? (cellId >= 0 && cellId < mesh.cellCount ? mesh.cellLon[cellId]! : midLon);
      const qLat = fallbackLat ?? (cellId >= 0 && cellId < mesh.cellCount ? mesh.cellLat[cellId]! : midLat);
      let bestD = Infinity;
      for (const s of livingSettlements) {
        const d = (s.lon - qLon) ** 2 + (s.lat - qLat) ** 2;
        if (d < bestD) {
          bestD = d;
          cid = s.cultureId;
        }
      }
    }
    const nbId = cultureById.get(cid)?.namebaseId;
    const nb = (nbId ? namebaseById.get(nbId) : undefined) ?? defaultNamebase;
    if (!nb) return `Land${usedWords.size + 1}`;
    return generateMarkovWord(nb, rng, usedWords);
  };
  const makeUniqueName = (candidates: string[]): string => {
    for (const c of candidates) {
      if (!usedNames.has(c)) {
        usedNames.add(c);
        return c;
      }
    }
    const base = candidates[0]!;
    let idx = 2;
    while (usedNames.has(`${base} ${idx}`)) idx++;
    const resolved = `${base} ${idx}`;
    usedNames.add(resolved);
    return resolved;
  };

  const majorityPositive = (vals: number[]): number => {
    const counts = new Map<number, number>();
    let best = 0;
    let bestCount = 0;
    for (const v of vals) {
      if (v <= 0) continue;
      const next = (counts.get(v) ?? 0) + 1;
      counts.set(v, next);
      if (next > bestCount) {
        bestCount = next;
        best = v;
      }
    }
    return best;
  };

  /**
   * Resolves primary ownership across all sampled cells including unclaimed (`0`).
   * On an exact tie between unclaimed wilderness and a polity, prefers the polity.
   */
  const majorityOwner = (vals: number[]): number => {
    const counts = new Map<number, number>();
    for (const v of vals) counts.set(v, (counts.get(v) ?? 0) + 1);
    let best = 0;
    let bestCount = -1;
    for (const [id, cnt] of counts) {
      if (cnt > bestCount || (cnt === bestCount && id > 0 && (best === 0 || id < best))) {
        best = id;
        bestCount = cnt;
      }
    }
    return best;
  };

  /** Returns distinct positive polity IDs covering >= 15% of sampled cells, sorted by cell count desc. */
  const overlappingPolities = (vals: number[]): number[] => {
    const counts = new Map<number, number>();
    for (const v of vals) {
      if (v > 0) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    const minCells = Math.max(1, Math.ceil(vals.length * 0.15));
    return Array.from(counts.entries())
      .filter(([, cnt]) => cnt >= minCells)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .map(([id]) => id);
  };

  const naturalLandmarks: NaturalLandmarkSummary[] = [];
  const lakeNames: Record<number, string> = {};
  const lakeOutlines: Record<number, number[][]> = {};
  const volcanoSacredReligionIds: Record<number, number[]> = {};
  const sacredCandidates: SacredCandidate[] = [];

  // 1. ALL Lakes (claimed & unclaimed)
  const lakeCellsByWid = new Map<number, number[]>();
  for (let c = 0; c < mesh.cellCount; c++) {
    const wid = cells.waterbodyId[c] ?? -1;
    if (wid > 0) {
      const arr = lakeCellsByWid.get(wid);
      if (arr) arr.push(c);
      else lakeCellsByWid.set(wid, [c]);
    }
  }

  for (const w of state.waterbodies) {
    if (w.kind === 'ocean') continue;
    const cids = lakeCellsByWid.get(w.id) ?? [];
    if (cids.length === 0 && (!w.polygonRings?.[0] || w.polygonRings[0].length < 3)) continue;

    let lon = 0;
    let lat = 0;
    let refCell = cids[0] ?? 0;
    if (cids.length > 0) {
      for (const c of cids) {
        lon += mesh.cellLon[c]!;
        lat += mesh.cellLat[c]!;
      }
      lon /= cids.length;
      lat /= cids.length;
      let bestD = Infinity;
      for (const c of cids) {
        const d = (mesh.cellLon[c]! - lon) ** 2 + (mesh.cellLat[c]! - lat) ** 2;
        if (d < bestD) {
          bestD = d;
          refCell = c;
        }
      }
    } else if (w.polygonRings[0] && w.polygonRings[0].length > 0) {
      const ring = w.polygonRings[0];
      for (const p of ring) {
        lon += p[0];
        lat += p[1];
      }
      lon /= ring.length;
      lat /= ring.length;
    }

    const shoreCells: number[] = [];
    if (hasNeighbors && cids.length > 0) {
      const seenShore = new Set<number>();
      for (const c of cids) {
        const s = mesh.cellNeighborOffsets[c]!;
        const e = mesh.cellNeighborOffsets[c + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (seenShore.has(nb)) continue;
          if ((cells.elevationMeters[nb] ?? -1) >= 0 && (cells.waterbodyId[nb] ?? -1) === -1) {
            seenShore.add(nb);
            shoreCells.push(nb);
          }
        }
      }
    }
    const sampleCells = shoreCells.length > 0 ? shoreCells : cids;
    const lakePolityVals = sampleCells.map((c) => cells.polityId[c] ?? 0);
    const pid = majorityOwner(lakePolityVals);
    const polityIds = overlappingPolities(lakePolityVals);
    const ownerCells = pid > 0 ? sampleCells.filter((c) => (cells.polityId[c] ?? 0) === pid) : [];
    const provId = pid > 0 ? majorityPositive(ownerCells.map((c) => cells.provinceId[c] ?? 0)) : 0;
    const muniId = pid > 0 ? majorityPositive(ownerCells.map((c) => cells.municipalityId?.[c] ?? 0)) : 0;
    const cultureCell = shoreCells.find((c) => (cells.cultureId[c] ?? 0) > 0) ?? shoreCells[0] ?? refCell;

    const word = pickWord(cultureCell, lon, lat);
    const candidates =
      w.kind === 'saltwater-lake'
        ? prioritizeCandidate(
            [`${word} Salt Lake`, `${word} Salt Sea`, `${word} Basin`],
            [0.45, 0.35, 0.2],
          )
        : prioritizeCandidate(
            [`Lake ${word}`, `${word} Mere`, `${word} Tarn`, `${word} Loch`],
            [0.58, 0.18, 0.14, 0.1],
          );
    const name = makeUniqueName(candidates);
    lakeNames[w.id] = name;

    const outlines =
      cids.length > 0
        ? extractCellsBoundaryRings(mesh, cids, meta.bounds)
        : (w.polygonRings ?? [])
            .filter((ring) => ring.length >= 3)
            .map((ring) => ring.flatMap(([rx, ry]) => [rx, ry]));
    if (outlines.length > 0) {
      lakeOutlines[w.id] = outlines;
    }

    const bounds = outlines.length > 0 ? computeRingsBounds(outlines) : undefined;
    const measuredArea = outlines.length > 0 ? computeRingsAreaKm2(outlines, planetR) : 0;
    const areaKm2 =
      measuredArea > 0
        ? Math.max(1, Math.round(measuredArea))
        : Math.round(Math.max(1, cids.length) * avgCellAreaKm2);
    const lakeSummary: NaturalLandmarkSummary = {
      id: `lake:${w.id}`,
      kind: 'lake',
      name,
      lon,
      lat,
      cellId: cultureCell,
      waterbodyId: w.id,
      waterbodyKind: w.kind === 'saltwater-lake' ? 'saltwater-lake' : 'freshwater-lake',
      polityId: pid,
      ...(polityIds.length > 0 ? { polityIds } : {}),
      provinceId: provId,
      municipalityId: muniId,
      prominence: Math.max(1, cids.length) * 100,
      areaKm2,
      ...(outlines.length > 0 ? { outlines, ...(bounds ? { bounds } : {}) } : {}),
    };
    naturalLandmarks.push(lakeSummary);
    if (sampleCells.length > 0) {
      sacredCandidates.push({
        id: lakeSummary.id,
        kind: 'lake',
        lon,
        lat,
        primaryCellId: cultureCell,
        cellIds: sampleCells,
        elevationMeters: 0,
        areaKm2,
        ref: lakeSummary,
      });
    }
  }

  // 2. ALL Prominent Mountain Peaks (>= 1200m, away from volcanoes, global minimum spacing 45 km)
  if (hasNeighbors) {
    const peakCandidates: number[] = [];
    for (let c = 0; c < mesh.cellCount; c++) {
      if (occupiedPointCells.has(c)) continue;
      const elev = cells.elevationMeters[c] ?? 0;
      if (elev < 1_200 || (cells.waterbodyId[c] ?? -1) !== -1) continue;

      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      let isLocalMax = true;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if ((cells.elevationMeters[nb] ?? 0) > elev) {
          isLocalMax = false;
          break;
        }
      }
      if (!isLocalMax) continue;

      const lon = mesh.cellLon[c]!;
      const lat = mesh.cellLat[c]!;
      let nearVolcano = false;
      for (const v of state.volcanoes ?? []) {
        if (haversineMeters(lon, lat, v.lon, v.lat, planetR) < 35_000) {
          nearVolcano = true;
          break;
        }
      }
      if (!nearVolcano) peakCandidates.push(c);
    }

    peakCandidates.sort(
      (a, b) => (cells.elevationMeters[b] ?? 0) - (cells.elevationMeters[a] ?? 0) || a - b,
    );
    const pickedPeaks: number[] = [];
    for (const c of peakCandidates) {
      const cLon = mesh.cellLon[c]!;
      const cLat = mesh.cellLat[c]!;
      let tooClose = false;
      for (const p of pickedPeaks) {
        if (haversineMeters(cLon, cLat, mesh.cellLon[p]!, mesh.cellLat[p]!, planetR) < 45_000) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) pickedPeaks.push(c);
    }

    for (const c of pickedPeaks) {
      const pLon = mesh.cellLon[c]!;
      const pLat = mesh.cellLat[c]!;
      const word = pickWord(c, pLon, pLat);
      const name = makeUniqueName(
        prioritizeCandidate(
          [
            `Mount ${word}`,
            `${word} Peak`,
            `${word} Crag`,
            `${word} Spire`,
            `${word} Horn`,
            `${word} Tor`,
          ],
          [0.52, 0.2, 0.1, 0.08, 0.05, 0.05],
        ),
      );
      const elev = Math.round(cells.elevationMeters[c] ?? 0);
      const ringCells: number[] = [c];
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) ringCells.push(mesh.cellNeighborIds[i]!);
      const peakSummary: NaturalLandmarkSummary = {
        id: `peak:${c}`,
        kind: 'peak',
        name,
        lon: pLon,
        lat: pLat,
        cellId: c,
        elevationMeters: elev,
        polityId: cells.polityId[c] ?? 0,
        provinceId: cells.provinceId[c] ?? 0,
        municipalityId: cells.municipalityId?.[c] ?? 0,
        prominence: elev,
      };
      naturalLandmarks.push(peakSummary);
      sacredCandidates.push({
        id: peakSummary.id,
        kind: 'peak',
        lon: pLon,
        lat: pLat,
        primaryCellId: c,
        cellIds: ringCells,
        elevationMeters: elev,
        areaKm2: Math.round(avgCellAreaKm2),
        ref: peakSummary,
      });
    }
  }

  // Register volcanoes as sacred landform candidates alongside natural peaks
  for (const v of state.volcanoes ?? []) {
    const vCells: number[] = [v.cellId];
    if (hasNeighbors && v.cellId >= 0 && v.cellId < mesh.cellCount) {
      const s = mesh.cellNeighborOffsets[v.cellId]!;
      const e = mesh.cellNeighborOffsets[v.cellId + 1]!;
      for (let i = s; i < e; i++) vCells.push(mesh.cellNeighborIds[i]!);
    }
    sacredCandidates.push({
      id: `volcano:${v.id}`,
      kind: 'volcano',
      lon: v.lon,
      lat: v.lat,
      primaryCellId: v.cellId,
      cellIds: vCells,
      elevationMeters: v.elevationMeters,
      areaKm2: Math.round(avgCellAreaKm2),
      isActiveVolcano: v.activity === 'active',
      ref: null,
      volcanoId: v.id,
    });
  }

  // 3. ALL Forests (divided strictly by physical geography: biome, relief regime, major river barriers & sub-watersheds)
  const pendingForests: DeferredForest[] = [];
  if (hasNeighbors && mesh.cellCount > 0) {
    // Index all cells in a 64x36 spatial grid to detect major river bank barriers & river toponyms quickly
    const GW = 64;
    const GH = 36;
    const lonSpan = Math.max(1e-4, maxLon - minLon);
    const latSpan = Math.max(1e-4, maxLat - minLat);
    const gridBuckets: number[][] = Array.from({ length: GW * GH }, () => []);
    for (let c = 0; c < mesh.cellCount; c++) {
      const gx = Math.max(0, Math.min(GW - 1, Math.floor(((mesh.cellLon[c]! - minLon) / lonSpan) * GW)));
      const gy = Math.max(0, Math.min(GH - 1, Math.floor(((mesh.cellLat[c]! - minLat) / latSpan) * GH)));
      gridBuckets[gy * GW + gx]!.push(c);
    }

    // Major rivers (top 45% by discharge / vertex count) split floodplains/basins cleanly
    const rankedRivers = (state.rivers ?? [])
      .filter((rv) => rv.coordinates.length >= 4)
      .map((rv) => {
        let maxQ = 0;
        for (let i = 0; i < rv.dischargeAtVertex.length; i++) {
          if (rv.dischargeAtVertex[i]! > maxQ) maxQ = rv.dischargeAtVertex[i]!;
        }
        return { rv, score: maxQ > 0 ? maxQ : rv.coordinates.length };
      })
      .sort((a, b) => b.score - a.score);
    const majorRiverCutoff = Math.max(1, Math.ceil(rankedRivers.length * 0.45));
    const majorRivers = rankedRivers.slice(0, majorRiverCutoff).map((x) => x.rv);

    // Map cells near a major river segment -> { riverId, side (-1 or +1), name }
    const cellRiverBank = new Map<number, { riverId: number; side: number; dist2: number }>();
    const cellNamedRiver = new Map<number, string>();
    const searchDeg = Math.max(lonSpan / GW, latSpan / GH) * 0.9;
    const searchD2 = searchDeg * searchDeg;

    for (const rv of majorRivers) {
      const coords = rv.coordinates;
      for (let i = 0; i + 3 < coords.length; i += 2) {
        const ax = coords[i]!;
        const ay = coords[i + 1]!;
        const bx = coords[i + 2]!;
        const by = coords[i + 3]!;
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5;
        const gx0 = Math.max(0, Math.min(GW - 1, Math.floor(((mx - minLon) / lonSpan) * GW)));
        const gy0 = Math.max(0, Math.min(GH - 1, Math.floor(((my - minLat) / latSpan) * GH)));
        const dx = bx - ax;
        const dy = by - ay;
        if (dx === 0 && dy === 0) continue;

        for (let gy = Math.max(0, gy0 - 1); gy <= Math.min(GH - 1, gy0 + 1); gy++) {
          for (let gx = Math.max(0, gx0 - 1); gx <= Math.min(GW - 1, gx0 + 1); gx++) {
            for (const c of gridBuckets[gy * GW + gx]!) {
              const cx = mesh.cellLon[c]!;
              const cy = mesh.cellLat[c]!;
              const d2 = (cx - mx) ** 2 + (cy - my) ** 2;
              if (d2 > searchD2) continue;
              if (!cellNamedRiver.has(c) && rv.name) cellNamedRiver.set(c, rv.name);
              const cross = dx * (cy - ay) - dy * (cx - ax);
              const side = cross >= 0 ? 1 : -1;
              const prev = cellRiverBank.get(c);
              if (!prev || d2 < prev.dist2) {
                cellRiverBank.set(c, { riverId: rv.id, side, dist2: d2 });
              }
            }
          }
        }
      }
    }

    const crossesMajorRiver = (u: number, v: number): boolean => {
      const bu = cellRiverBank.get(u);
      const bv = cellRiverBank.get(v);
      return Boolean(bu && bv && bu.riverId === bv.riverId && bu.side !== bv.side);
    };

    const reliefTier = (c: number): number => ((cells.elevationMeters[c] ?? 0) >= 550 ? 1 : 0);
    const visited = new Uint8Array(mesh.cellCount);
    const rawComponents: number[][] = [];

    for (let c = 0; c < mesh.cellCount; c++) {
      if (visited[c]) continue;
      if ((cells.elevationMeters[c] ?? -1) < 0 || (cells.waterbodyId[c] ?? -1) !== -1) continue;
      const biome = BIOMES[cells.biomeId[c]!];
      if (!biome || !FOREST_BIOMES.has(biome)) continue;

      const bId = cells.biomeId[c]!;
      const rTier = reliefTier(c);

      const comp: number[] = [c];
      visited[c] = 1;
      for (let head = 0; head < comp.length; head++) {
        const cur = comp[head]!;
        const s = mesh.cellNeighborOffsets[cur]!;
        const e = mesh.cellNeighborOffsets[cur + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (visited[nb]) continue;
          if ((cells.elevationMeters[nb] ?? -1) < 0 || (cells.waterbodyId[nb] ?? -1) !== -1) continue;
          if (cells.biomeId[nb] !== bId) continue;
          if (reliefTier(nb) !== rTier) continue;
          if (crossesMajorRiver(cur, nb)) continue;
          visited[nb] = 1;
          comp.push(nb);
        }
      }
      if (comp.length >= minForestCells) {
        rawComponents.push(comp);
      }
    }

    // Subdivide any oversized forest tract > maxForestCells into k topographic/administrative sub-tracts
    const finalTracts: number[][] = [];
    for (const comp of rawComponents) {
      if (comp.length <= maxForestCells) {
        finalTracts.push(comp);
        continue;
      }

      const compSet = new Set(comp);
      const k = Math.max(2, Math.round(comp.length / targetForestCells));
      const seeds: number[] = [comp[Math.floor(rng.next() * comp.length)]!];
      while (seeds.length < k) {
        let bestCell = -1;
        let bestMinD2 = -1;
        for (const c of comp) {
          let minD2 = Infinity;
          const cx = mesh.cellLon[c]!;
          const cy = mesh.cellLat[c]!;
          for (const sd of seeds) {
            const d2 = (cx - mesh.cellLon[sd]!) ** 2 + (cy - mesh.cellLat[sd]!) ** 2;
            if (d2 < minD2) minD2 = d2;
          }
          if (minD2 > bestMinD2) {
            bestMinD2 = minD2;
            bestCell = c;
          }
        }
        if (bestCell < 0 || seeds.includes(bestCell)) break;
        seeds.push(bestCell);
      }

      const seedWeights = seeds.map(() => 0.72 + rng.next() * 0.65);
      const assigned = new Map<number, number>();
      const bestCost = new Map<number, number>();
      const heap: Array<{ cell: number; seedIdx: number; cost: number }> = [];
      for (let si = 0; si < seeds.length; si++) {
        const sc = seeds[si]!;
        bestCost.set(sc, 0);
        pushHeap(heap, { cell: sc, seedIdx: si, cost: 0 });
      }

      while (heap.length > 0) {
        const cur = popHeap(heap)!;
        if (assigned.has(cur.cell)) continue;
        assigned.set(cur.cell, cur.seedIdx);

        const u = cur.cell;
        const uLon = mesh.cellLon[u]!;
        const uLat = mesh.cellLat[u]!;
        const uElev = cells.elevationMeters[u] ?? 0;
        const s = mesh.cellNeighborOffsets[u]!;
        const e = mesh.cellNeighborOffsets[u + 1]!;
        for (let i = s; i < e; i++) {
          const v = mesh.cellNeighborIds[i]!;
          if (!compSet.has(v) || assigned.has(v)) continue;
          const distKm = Math.max(
            approxCellSpacingKm * 0.3,
            haversineMeters(uLon, uLat, mesh.cellLon[v]!, mesh.cellLat[v]!, planetR) / 1000,
          );
          const elevPenalty = 1 + 2.5 * (Math.abs(uElev - (cells.elevationMeters[v] ?? 0)) / 250);
          const nextCost = cur.cost + distKm * elevPenalty * seedWeights[cur.seedIdx]!;
          if (nextCost < (bestCost.get(v) ?? Infinity)) {
            bestCost.set(v, nextCost);
            pushHeap(heap, { cell: v, seedIdx: cur.seedIdx, cost: nextCost });
          }
        }
      }

      const buckets = Array.from({ length: seeds.length }, () => [] as number[]);
      for (const c of comp) {
        const idx = assigned.get(c) ?? 0;
        buckets[idx]!.push(c);
      }

      // Absorb tiny slivers (< minForestCells) into the most-adjacent larger sibling tract
      const activeIds = new Set<number>(buckets.map((_, i) => i).filter((i) => buckets[i]!.length > 0));
      let mergedAny = true;
      while (mergedAny && activeIds.size > 1) {
        mergedAny = false;
        for (const tid of Array.from(activeIds)) {
          if (!activeIds.has(tid) || buckets[tid]!.length >= minForestCells) continue;
          const borderCounts = new Map<number, number>();
          for (const u of buckets[tid]!) {
            const s = mesh.cellNeighborOffsets[u]!;
            const e = mesh.cellNeighborOffsets[u + 1]!;
            for (let i = s; i < e; i++) {
              const nb = mesh.cellNeighborIds[i]!;
              const nbTid = assigned.get(nb);
              if (nbTid !== undefined && nbTid !== tid && activeIds.has(nbTid)) {
                borderCounts.set(nbTid, (borderCounts.get(nbTid) ?? 0) + 1);
              }
            }
          }
          let bestTarget = -1;
          let bestEdges = -1;
          for (const [candTid, cnt] of borderCounts) {
            if (cnt > bestEdges) {
              bestEdges = cnt;
              bestTarget = candTid;
            }
          }
          if (bestTarget >= 0) {
            for (const c of buckets[tid]!) {
              assigned.set(c, bestTarget);
              buckets[bestTarget]!.push(c);
            }
            buckets[tid] = [];
            activeIds.delete(tid);
            mergedAny = true;
          }
        }
      }

      for (const tid of activeIds) {
        if (buckets[tid]!.length >= minForestCells) {
          finalTracts.push(buckets[tid]!);
        }
      }
    }

    const usedRiverPrefixes = new Set<string>();
    for (const tract of finalTracts) {
      let sumLon = 0;
      let sumLat = 0;
      let sumElev = 0;
      for (const c of tract) {
        sumLon += mesh.cellLon[c]!;
        sumLat += mesh.cellLat[c]!;
        sumElev += cells.elevationMeters[c] ?? 0;
      }
      const meanLon = sumLon / tract.length;
      const meanLat = sumLat / tract.length;
      const meanElev = sumElev / tract.length;

      let bestOpen: { c: number; d: number } | null = null;
      let bestUnoccupied: { c: number; d: number } | null = null;
      let bestAny: { c: number; d: number } | null = null;
      for (const c of tract) {
        const d = (mesh.cellLon[c]! - meanLon) ** 2 + (mesh.cellLat[c]! - meanLat) ** 2;
        if (!bestAny || d < bestAny.d) bestAny = { c, d };
        if (!occupiedPointCells.has(c)) {
          if (!bestUnoccupied || d < bestUnoccupied.d) bestUnoccupied = { c, d };
          if (!nearOccupiedCells.has(c) && (!bestOpen || d < bestOpen.d)) bestOpen = { c, d };
        }
      }
      const centerCell = (bestOpen ?? bestUnoccupied ?? bestAny)?.c ?? tract[0]!;

      const biome = BIOMES[cells.biomeId[centerCell]!] ?? 'temperate-deciduous-forest';

      // Hydrographic cue when bordered/crossed by an unused named river
      let riverStem: string | null = null;
      const riverCounts = new Map<string, number>();
      for (const c of tract) {
        const rn = cellNamedRiver.get(c);
        if (rn) riverCounts.set(rn, (riverCounts.get(rn) ?? 0) + 1);
      }
      if (riverCounts.size > 0) {
        const bestRiver = Array.from(riverCounts.entries()).sort((a, b) => b[1] - a[1])[0]![0];
        const stem = bestRiver.replace(/\s+(River|Brook|Creek|Stream)$/i, '').trim();
        if (stem.length >= 3 && !usedRiverPrefixes.has(stem)) {
          usedRiverPrefixes.add(stem);
          riverStem = stem;
        }
      }

      const word = riverStem ?? pickWord(centerCell, meanLon, meanLat);
      const tractPolityVals = tract.map((c) => cells.polityId[c] ?? 0);
      const pid = majorityOwner(tractPolityVals);
      const polityIds = overlappingPolities(tractPolityVals);
      const ownerCells = pid > 0 ? tract.filter((c) => (cells.polityId[c] ?? 0) === pid) : [];
      const provId = pid > 0 ? majorityPositive(ownerCells.map((c) => cells.provinceId[c] ?? 0)) : 0;
      const muniId = pid > 0 ? majorityPositive(ownerCells.map((c) => cells.municipalityId?.[c] ?? 0)) : 0;
      const outlines = extractCellsBoundaryRings(mesh, tract, meta.bounds);
      const bounds = computeRingsBounds(outlines);
      const measuredArea = outlines.length > 0 ? computeRingsAreaKm2(outlines, planetR) : 0;
      const areaKm2 =
        measuredArea > 0
          ? Math.max(1, Math.round(measuredArea))
          : Math.round(tract.length * avgCellAreaKm2);

      const deferred: DeferredForest = {
        id: `forest:${centerCell}`,
        centerCell,
        tract,
        word,
        biome,
        meanElev,
        pid,
        ...(polityIds.length > 0 ? { polityIds } : {}),
        provId,
        muniId,
        outlines,
        bounds,
        areaKm2,
        prominence: tract.length * 40,
      };
      pendingForests.push(deferred);
      sacredCandidates.push({
        id: deferred.id,
        kind: 'forest',
        lon: mesh.cellLon[centerCell]!,
        lat: mesh.cellLat[centerCell]!,
        primaryCellId: centerCell,
        cellIds: tract,
        elevationMeters: Math.round(meanElev),
        areaKm2,
        ref: deferred,
      });
    }
  }

  // 4. Per-religion curated sacred natural landmark selection (theology + prominence + hearth proximity)
  if ((state.religions?.length ?? 0) > 0 && sacredCandidates.length > 0 && mesh.cellCount > 0) {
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

    const minSpacingKm = Math.min(150, widthKm * 0.12);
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
      const centerS = settlementById.get(r.centerSettlementId);
      if (centerS) anchorPoints.push({ lon: centerS.lon, lat: centerS.lat });
      for (const hsId of r.holySiteSettlementIds ?? []) {
        const hs = settlementById.get(hsId);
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
          const dKm = haversineMeters(cand.lon, cand.lat, ap.lon, ap.lat, planetR) / 1000;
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
          prominenceScore = Math.min(90, cand.elevationMeters / 40 + (cand.isActiveVolcano ? 30 : 0));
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
            if (haversineMeters(cand.lon, cand.lat, prev.lon, prev.lat, planetR) < minSpacingKm * 1000) {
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

  // Finalize forest names after sacred site designation so ordinary timberlands never carry 'Grove'/'Sacred Wood'
  for (const df of pendingForests) {
    const isSacred = (df.sacredReligionIds?.length ?? 0) > 0 || df.sacredReligionId !== undefined;
    let candidates: string[];
    if (isSacred) {
      candidates = [
        ...prioritizeCandidate(
          [`${df.word} Grove`, `${df.word} Sacred Wood`, `${df.word} Sanctuary Wood`],
          [0.55, 0.25, 0.2],
        ),
        `${df.word} Wood`,
      ];
    } else if (df.biome === 'boreal-forest') {
      candidates = [
        ...prioritizeCandidate(
          [`${df.word} Taiga`, `${df.word} Pines`, `${df.word} Boreal Wood`],
          [0.5, 0.3, 0.2],
        ),
        `${df.word} Wood`,
      ];
    } else if (df.biome === 'temperate-rainforest') {
      candidates = [
        ...prioritizeCandidate(
          [`${df.word} Wildwood`, `${df.word} Rainforest`, `${df.word} Moss Wood`],
          [0.5, 0.3, 0.2],
        ),
        `${df.word} Wood`,
      ];
    } else if (df.biome === 'tropical-seasonal-forest' || df.biome === 'tropical-rainforest') {
      candidates = [
        ...prioritizeCandidate(
          [`${df.word} Jungle`, `${df.word} Deepwood`, `${df.word} Canopy`],
          [0.55, 0.25, 0.2],
        ),
        `${df.word} Wilds`,
      ];
    } else if (df.meanElev >= 550) {
      candidates = [
        ...prioritizeCandidate(
          [`${df.word} Wold`, `${df.word} Highwood`, `${df.word} Ridgewood`],
          [0.4, 0.35, 0.25],
        ),
        `${df.word} Forest`,
      ];
    } else {
      candidates = prioritizeCandidate(
        [`${df.word} Forest`, `${df.word} Wood`, `${df.word} Weald`, `${df.word} Timberland`],
        [0.48, 0.24, 0.16, 0.12],
      );
    }

    const name = makeUniqueName(candidates);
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
      ...(df.outlines.length > 0 ? { outlines: df.outlines, ...(df.bounds ? { bounds: df.bounds } : {}) } : {}),
    });
  }

  return { naturalLandmarks, lakeNames, lakeOutlines, volcanoSacredReligionIds };
}

/**
 * Single O(cellCount) pass computing terrain ranges, biome distributions, bounds, anchors, and
 * cell-level demographic fallbacks across every realm (`polity:<id>`), province (`province:<id>`),
 * and municipality (`municipality:<id>`).
 */
export function computeTerritoryGeographySummaries(
  state: WorldState,
  polityGeo: Record<number, PolityGeoSummary>,
  naturalLandmarks: readonly NaturalLandmarkSummary[] = [],
): Record<string, TerritoryGeographySummary> {
  const accums = new Map<string, TerritoryAccum>();
  const { cells, mesh } = state;

  for (let i = 0; i < mesh.cellCount; i++) {
    const elev = cells.elevationMeters[i]!;
    if (elev < 0 || cells.waterbodyId[i] !== -1) continue;

    const lon = mesh.cellLon[i]!;
    const lat = mesh.cellLat[i]!;
    const biomeId = cells.biomeId[i]!;
    const temp = cells.tempMeanC[i]!;
    const precip = cells.precipMm[i]!;
    const seismic = cells.seismicHazard?.[i] ?? 0;
    const rid = cells.religionId[i] ?? 0;
    const lid = cells.languageId?.[i] ?? 0;
    const cid = cells.cultureId[i] ?? 0;

    const pid = cells.polityId[i] ?? 0;
    if (pid > 0) {
      addCellToAccum(accums, `polity:${pid}`, lon, lat, biomeId, elev, temp, precip, seismic, rid, lid, cid);
    }
    const provId = cells.provinceId[i] ?? 0;
    if (provId > 0) {
      addCellToAccum(accums, `province:${provId}`, lon, lat, biomeId, elev, temp, precip, seismic, rid, lid, cid);
    }
    const muniId = cells.municipalityId?.[i] ?? 0;
    if (muniId > 0) {
      addCellToAccum(accums, `municipality:${muniId}`, lon, lat, biomeId, elev, temp, precip, seismic, rid, lid, cid);
    }
  }

  const volcanoIdsByKey = new Map<string, number[]>();
  const addKeyed = <T>(map: Map<string, T[]>, k: string, v: T) => {
    const list = map.get(k);
    if (!list) map.set(k, [v]);
    else if (!list.includes(v)) list.push(v);
  };
  for (const v of state.volcanoes ?? []) {
    if (v.cellId < 0 || v.cellId >= mesh.cellCount) continue;
    const pid = cells.polityId[v.cellId] ?? 0;
    if (pid > 0) addKeyed(volcanoIdsByKey, `polity:${pid}`, v.id);
    const provId = cells.provinceId[v.cellId] ?? 0;
    if (provId > 0) addKeyed(volcanoIdsByKey, `province:${provId}`, v.id);
    const muniId = cells.municipalityId?.[v.cellId] ?? 0;
    if (muniId > 0) addKeyed(volcanoIdsByKey, `municipality:${muniId}`, v.id);
  }

  const naturalIdsByKey = new Map<string, string[]>();
  for (const nl of naturalLandmarks) {
    const overlapping =
      nl.polityIds && nl.polityIds.length > 0
        ? nl.polityIds
        : nl.polityId > 0
          ? [nl.polityId]
          : [];
    for (const pid of overlapping) {
      if (pid > 0) addKeyed(naturalIdsByKey, `polity:${pid}`, nl.id);
    }
    if (nl.provinceId > 0) addKeyed(naturalIdsByKey, `province:${nl.provinceId}`, nl.id);
    if (nl.municipalityId > 0) addKeyed(naturalIdsByKey, `municipality:${nl.municipalityId}`, nl.id);
  }

  const settlementById = new Map(state.settlements.map((s) => [s.id, s]));
  const result: Record<string, TerritoryGeographySummary> = {};

  const finalize = (
    key: string,
    fallbackSettlement: Settlement | undefined,
    geoOverride: PolityGeoSummary | undefined,
  ): void => {
    const entry = accums.get(key);
    if (entry && entry.count > 0) {
      const biomes: Array<{ biome: Biome; share: number }> = [];
      for (const [bid, count] of entry.biomeCounts) {
        const biome = BIOMES[bid];
        if (!biome || count <= 0) continue;
        biomes.push({ biome, share: count / entry.count });
      }
      biomes.sort((a, b) => b.share - a.share || a.biome.localeCompare(b.biome));

      result[key] = {
        anchorLon:
          geoOverride?.anchorLon ??
          fallbackSettlement?.lon ??
          entry.sumLon / entry.count,
        anchorLat:
          geoOverride?.anchorLat ??
          fallbackSettlement?.lat ??
          entry.sumLat / entry.count,
        bounds: geoOverride?.bounds ?? {
          minLon: entry.minLon,
          minLat: entry.minLat,
          maxLon: entry.maxLon,
          maxLat: entry.maxLat,
        },
        biomes,
        minElevM: Math.round(entry.minElevM),
        maxElevM: Math.round(entry.maxElevM),
        minTempC: Math.round(entry.minTempC * 10) / 10,
        maxTempC: Math.round(entry.maxTempC * 10) / 10,
        meanPrecipMm: Math.round(entry.sumPrecipMm / entry.count),
        peakSeismicHazard: entry.peakSeismic,
        cellReligions: normalizeIdShares(entry.religionCounts, entry.count),
        cellLanguages: normalizeIdShares(entry.languageCounts, entry.count),
        cellCultures: normalizeIdShares(entry.cultureCounts, entry.count),
        ...(volcanoIdsByKey.has(key) ? { volcanoIds: volcanoIdsByKey.get(key) } : {}),
        ...(naturalIdsByKey.has(key) ? { naturalLandmarkIds: naturalIdsByKey.get(key) } : {}),
      };
      return;
    }

    const anchorLon =
      geoOverride?.anchorLon ??
      fallbackSettlement?.lon ??
      (state.meta.bounds.minLon + state.meta.bounds.maxLon) * 0.5;
    const anchorLat =
      geoOverride?.anchorLat ??
      fallbackSettlement?.lat ??
      (state.meta.bounds.minLat + state.meta.bounds.maxLat) * 0.5;
    const pad = 0.5;
    const cid = fallbackSettlement?.cellId ?? 0;
    const fallbackBiome = cid < mesh.cellCount ? (BIOMES[cells.biomeId[cid]!] ?? 'temperate-grassland') : 'temperate-grassland';
    const fallbackElev = cid < mesh.cellCount ? Math.round(cells.elevationMeters[cid]!) : 0;
    const fallbackTemp = cid < mesh.cellCount ? Math.round(cells.tempMeanC[cid]! * 10) / 10 : 12;
    const fallbackPrecip = cid < mesh.cellCount ? Math.round(cells.precipMm[cid]!) : 600;
    result[key] = {
      anchorLon,
      anchorLat,
      bounds: geoOverride?.bounds ?? {
        minLon: anchorLon - pad,
        minLat: anchorLat - pad,
        maxLon: anchorLon + pad,
        maxLat: anchorLat + pad,
      },
      biomes: [{ biome: fallbackBiome, share: 1 }],
      minElevM: fallbackElev,
      maxElevM: fallbackElev,
      minTempC: fallbackTemp,
      maxTempC: fallbackTemp,
      meanPrecipMm: fallbackPrecip,
      peakSeismicHazard: cid < mesh.cellCount ? (cells.seismicHazard?.[cid] ?? 0) : 0,
      cellReligions: [],
      cellLanguages: [],
      cellCultures: [],
      ...(volcanoIdsByKey.has(key) ? { volcanoIds: volcanoIdsByKey.get(key) } : {}),
      ...(naturalIdsByKey.has(key) ? { naturalLandmarkIds: naturalIdsByKey.get(key) } : {}),
    };
  };

  for (const p of state.polities) {
    finalize(`polity:${p.id}`, settlementById.get(p.capitalSettlementId), polityGeo[p.id]);
  }
  for (const prov of state.provinces ?? []) {
    finalize(`province:${prov.id}`, settlementById.get(prov.seatSettlementId), undefined);
  }
  for (const muni of state.municipalities ?? []) {
    finalize(`municipality:${muni.id}`, settlementById.get(muni.seatSettlementId), undefined);
  }

  return result;
}

/** Projects street-level ward and landmark centroids from local settlement meters to geographic coordinates. */
export function extractCityA11yDetails(
  settlement: Settlement,
  geom: RealizedSettlementGeometry,
  planetRadiusMeters: number,
): { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] } {
  const wards: CityA11yWard[] = geom.wards.map((w) => {
    const [lon, lat] = cityMetersToLonLat(
      settlement.lon,
      settlement.lat,
      w.centroid[0],
      w.centroid[1],
      planetRadiusMeters,
    );
    const outline: number[] = [];
    for (let i = 0; i + 1 < w.ring.length; i += 2) {
      outline.push(
        ...cityMetersToLonLat(
          settlement.lon,
          settlement.lat,
          w.ring[i]! / CITY_METER_SCALE,
          w.ring[i + 1]! / CITY_METER_SCALE,
          planetRadiusMeters,
        ),
      );
    }
    return {
      id: w.wardId,
      name: w.name,
      landUse: w.landUse,
      lon,
      lat,
      outline,
    };
  });

  const landmarks: CityA11yLandmark[] = geom.landmarks.map((lm) => {
    const [lon, lat] = cityMetersToLonLat(
      settlement.lon,
      settlement.lat,
      lm.centroid[0],
      lm.centroid[1],
      planetRadiusMeters,
    );
    return {
      institutionId: lm.institutionId,
      localizedLabel: lm.localizedLabel,
      kind: lm.kind,
      scale: lm.scale,
      lon,
      lat,
    };
  });

  return { wards, landmarks };
}
