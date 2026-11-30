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

const NATURE_RELIGION_FORMS = new Set<Religion['form']>(['animism', 'communion', 'veneration']);
const FOREST_BIOMES = new Set<Biome>([
  'boreal-forest',
  'temperate-rainforest',
  'temperate-deciduous-forest',
  'tropical-seasonal-forest',
  'tropical-rainforest',
]);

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
 * Extracts deterministic named natural landmarks (Lakes, Mountain Peaks, and Great Forests /
 * Sacred Groves) from the finished world state without touching any generator RNG stream.
 */
export function extractNaturalLandmarks(state: WorldState): {
  naturalLandmarks: NaturalLandmarkSummary[];
  lakeNames: Record<number, string>;
  lakeOutlines: Record<number, number[][]>;
} {
  const { mesh, cells, meta } = state;
  const rng = createPrng(deriveSeed(meta.worldSeed, 'natural-landmarks'));
  const cultureById = new Map(state.cultures.map((c) => [c.id, c]));
  const namebaseById = new Map(state.namebases.map((nb) => [nb.id, nb]));
  const defaultNamebase = state.namebases[0];
  const natureReligions = new Map(
    state.religions.filter((r) => NATURE_RELIGION_FORMS.has(r.form)).map((r) => [r.id, r]),
  );

  const usedWords = new Set<string>();
  const usedNames = new Set<string>();
  const pickWord = (cellId: number): string => {
    const cid = cellId >= 0 && cellId < mesh.cellCount ? (cells.cultureId[cellId] ?? 0) : 0;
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

  const findNatureReligionId = (cellIds: readonly number[]): number | undefined => {
    if (cellIds.length === 0 || natureReligions.size === 0) return undefined;
    const counts = new Map<number, number>();
    for (const cid of cellIds) {
      const rid = cells.religionId[cid] ?? 0;
      if (natureReligions.has(rid)) counts.set(rid, (counts.get(rid) ?? 0) + 1);
    }
    let bestId: number | undefined;
    let bestShare = 0;
    for (const [rid, count] of counts) {
      const share = count / cellIds.length;
      if (share >= 0.3 && share > bestShare) {
        bestShare = share;
        bestId = rid;
      }
    }
    return bestId;
  };

  const naturalLandmarks: NaturalLandmarkSummary[] = [];
  const lakeNames: Record<number, string> = {};
  const lakeOutlines: Record<number, number[][]> = {};

  // 1. Lakes (index cells once by waterbodyId)
  const lakeCellsByWid = new Map<number, number[]>();
  for (let c = 0; c < mesh.cellCount; c++) {
    const wid = cells.waterbodyId[c] ?? -1;
    if (wid > 0) {
      const arr = lakeCellsByWid.get(wid);
      if (arr) arr.push(c);
      else lakeCellsByWid.set(wid, [c]);
    }
  }

  const landCellsPerPolity = new Map<number, number>();
  for (let c = 0; c < mesh.cellCount; c++) {
    if ((cells.elevationMeters[c] ?? -1) < 0 || (cells.waterbodyId[c] ?? -1) !== -1) continue;
    const pid = cells.polityId[c] ?? 0;
    if (pid > 0) landCellsPerPolity.set(pid, (landCellsPerPolity.get(pid) ?? 0) + 1);
  }

  const hasNeighbors = Boolean(mesh.cellNeighborOffsets && mesh.cellNeighborIds);
  const largestLakeIdPerPolity = new Map<number, { wid: number; count: number }>();
  const lakeRecords: Array<{
    w: (typeof state.waterbodies)[number];
    cids: number[];
    lon: number;
    lat: number;
    refCell: number;
    polityId: number;
    provinceId: number;
    municipalityId: number;
    sacredReligionId?: number;
  }> = [];

  for (const w of state.waterbodies) {
    if (w.kind === 'ocean') continue;
    const cids = lakeCellsByWid.get(w.id) ?? [];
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
    const pid = majorityPositive(sampleCells.map((c) => cells.polityId[c] ?? 0));
    const provId = majorityPositive(sampleCells.map((c) => cells.provinceId[c] ?? 0));
    const muniId = majorityPositive(sampleCells.map((c) => cells.municipalityId?.[c] ?? 0));
    const cultureCell = shoreCells[0] ?? refCell;
    const sacredReligionId = findNatureReligionId(shoreCells);

    const word = pickWord(cultureCell);
    const candidates =
      w.kind === 'saltwater-lake'
        ? [`${word} Salt Sea`, `${word} Basin`, `Lake ${word}`]
        : sacredReligionId !== undefined
          ? [`Sacred Lake ${word}`, `Lake ${word}`, `${word} Mere`]
          : [`Lake ${word}`, `${word} Mere`, `${word} Tarn`];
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

    if (pid > 0) {
      const prev = largestLakeIdPerPolity.get(pid);
      if (!prev || cids.length > prev.count) {
        largestLakeIdPerPolity.set(pid, { wid: w.id, count: cids.length });
      }
    }
    lakeRecords.push({
      w,
      cids,
      lon,
      lat,
      refCell: cultureCell,
      polityId: pid,
      provinceId: provId,
      municipalityId: muniId,
      ...(sacredReligionId !== undefined ? { sacredReligionId } : {}),
    });
  }

  for (const lr of lakeRecords) {
    const isBiggestInPolity =
      lr.polityId > 0 && largestLakeIdPerPolity.get(lr.polityId)?.wid === lr.w.id;
    if (lr.cids.length >= 2 || isBiggestInPolity) {
      const outlines = lakeOutlines[lr.w.id];
      const bounds = outlines ? computeRingsBounds(outlines) : undefined;
      naturalLandmarks.push({
        id: `lake:${lr.w.id}`,
        kind: 'lake',
        name: lakeNames[lr.w.id]!,
        lon: lr.lon,
        lat: lr.lat,
        cellId: lr.refCell,
        waterbodyId: lr.w.id,
        waterbodyKind: lr.w.kind === 'saltwater-lake' ? 'saltwater-lake' : 'freshwater-lake',
        ...(lr.sacredReligionId !== undefined ? { sacredReligionId: lr.sacredReligionId } : {}),
        polityId: lr.polityId,
        provinceId: lr.provinceId,
        municipalityId: lr.municipalityId,
        prominence: lr.cids.length * 100 + (lr.sacredReligionId !== undefined ? 500 : 0),
        ...(outlines && outlines.length > 0 ? { outlines, ...(bounds ? { bounds } : {}) } : {}),
      });
    }
  }

  // 2. Mountain Peaks (local elevation maxima >= 1500m, away from volcanoes)
  if (hasNeighbors) {
    const peaksByPolity = new Map<number, number[]>();
    for (let c = 0; c < mesh.cellCount; c++) {
      const elev = cells.elevationMeters[c] ?? 0;
      if (elev < 1500 || (cells.waterbodyId[c] ?? -1) !== -1) continue;
      const pid = cells.polityId[c] ?? 0;
      if (pid <= 0) continue;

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
        if (haversineMeters(lon, lat, v.lon, v.lat, meta.planetRadiusMeters) < 40_000) {
          nearVolcano = true;
          break;
        }
      }
      if (nearVolcano) continue;

      const arr = peaksByPolity.get(pid);
      if (arr) arr.push(c);
      else peaksByPolity.set(pid, [c]);
    }

    const suffixes = ['Peak', 'Crag', 'Spire'] as const;
    for (const [pid, candCells] of peaksByPolity) {
      candCells.sort((a, b) => (cells.elevationMeters[b] ?? 0) - (cells.elevationMeters[a] ?? 0));
      const picked: number[] = [];
      for (const c of candCells) {
        if (picked.length >= 2) break;
        const cLon = mesh.cellLon[c]!;
        const cLat = mesh.cellLat[c]!;
        const tooClose = picked.some(
          (p) =>
            haversineMeters(cLon, cLat, mesh.cellLon[p]!, mesh.cellLat[p]!, meta.planetRadiusMeters) <
            60_000,
        );
        if (tooClose) continue;
        picked.push(c);
      }

      for (const c of picked) {
        const sacredReligionId = findNatureReligionId([c]);
        const word = pickWord(c);
        const altSuffix = suffixes[c % suffixes.length]!;
        const name = makeUniqueName(
          sacredReligionId !== undefined
            ? [`Sacred Mount ${word}`, `Mount ${word}`, `${word} ${altSuffix}`]
            : [`Mount ${word}`, `${word} ${altSuffix}`, `${word} Horn`],
        );
        const elev = Math.round(cells.elevationMeters[c] ?? 0);
        naturalLandmarks.push({
          id: `peak:${c}`,
          kind: 'peak',
          name,
          lon: mesh.cellLon[c]!,
          lat: mesh.cellLat[c]!,
          cellId: c,
          elevationMeters: elev,
          ...(sacredReligionId !== undefined ? { sacredReligionId } : {}),
          polityId: pid,
          provinceId: cells.provinceId[c] ?? 0,
          municipalityId: cells.municipalityId?.[c] ?? 0,
          prominence: elev + (sacredReligionId !== undefined ? 2000 : 0),
        });
      }
    }
  }

  // 3. Great Forests & Sacred Groves (connected components of forest biomes per polity)
  if (hasNeighbors) {
    const visited = new Uint8Array(mesh.cellCount);
    const forestsByPolity = new Map<
      number,
      Array<{ seedCell: number; cells: number[] }>
    >();

    for (let c = 0; c < mesh.cellCount; c++) {
      if (visited[c]) continue;
      if ((cells.elevationMeters[c] ?? -1) < 0 || (cells.waterbodyId[c] ?? -1) !== -1) continue;
      const biome = BIOMES[cells.biomeId[c]!];
      if (!biome || !FOREST_BIOMES.has(biome)) continue;
      const pid = cells.polityId[c] ?? 0;
      if (pid <= 0) continue;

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
          if ((cells.polityId[nb] ?? 0) !== pid) continue;
          const nbBiome = BIOMES[cells.biomeId[nb]!];
          if (!nbBiome || !FOREST_BIOMES.has(nbBiome)) continue;
          visited[nb] = 1;
          comp.push(nb);
        }
      }

      const arr = forestsByPolity.get(pid);
      if (arr) arr.push({ seedCell: c, cells: comp });
      else forestsByPolity.set(pid, [{ seedCell: c, cells: comp }]);
    }

    for (const [pid, comps] of forestsByPolity) {
      const polityLand = Math.max(1, landCellsPerPolity.get(pid) ?? 1);
      comps.sort((a, b) => b.cells.length - a.cells.length || a.seedCell - b.seedCell);
      const significant = comps.filter(
        (comp, idx) =>
          comp.cells.length >= 10 ||
          (idx === 0 && comp.cells.length >= 5 && comp.cells.length / polityLand >= 0.12),
      );

      for (const comp of significant.slice(0, 2)) {
        let sumLon = 0;
        let sumLat = 0;
        for (const c of comp.cells) {
          sumLon += mesh.cellLon[c]!;
          sumLat += mesh.cellLat[c]!;
        }
        const meanLon = sumLon / comp.cells.length;
        const meanLat = sumLat / comp.cells.length;
        let centerCell = comp.cells[0]!;
        let bestD = Infinity;
        for (const c of comp.cells) {
          const d = (mesh.cellLon[c]! - meanLon) ** 2 + (mesh.cellLat[c]! - meanLat) ** 2;
          if (d < bestD) {
            bestD = d;
            centerCell = c;
          }
        }
        const sacredReligionId = findNatureReligionId(comp.cells);
        const word = pickWord(centerCell);
        const name = makeUniqueName(
          sacredReligionId !== undefined
            ? [`Sacred ${word} Grove`, `Sacred ${word} Wood`, `${word} Grove`]
            : [`${word} Forest`, `${word} Wood`, `${word} Weald`],
        );

        const outlines = extractCellsBoundaryRings(mesh, comp.cells, meta.bounds);
        const bounds = computeRingsBounds(outlines);
        naturalLandmarks.push({
          id: `forest:${comp.seedCell}`,
          kind: 'forest',
          name,
          lon: mesh.cellLon[centerCell]!,
          lat: mesh.cellLat[centerCell]!,
          cellId: centerCell,
          ...(sacredReligionId !== undefined ? { sacredReligionId } : {}),
          polityId: pid,
          provinceId: majorityPositive(comp.cells.map((c) => cells.provinceId[c] ?? 0)),
          municipalityId: majorityPositive(comp.cells.map((c) => cells.municipalityId?.[c] ?? 0)),
          prominence: comp.cells.length * 40 + (sacredReligionId !== undefined ? 1500 : 0),
          ...(outlines.length > 0 ? { outlines, ...(bounds ? { bounds } : {}) } : {}),
        });
      }
    }
  }

  return { naturalLandmarks, lakeNames, lakeOutlines };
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
    if (nl.polityId > 0) addKeyed(naturalIdsByKey, `polity:${nl.polityId}`, nl.id);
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
