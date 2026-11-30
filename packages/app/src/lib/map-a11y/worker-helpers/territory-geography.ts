// O(cellCount) territory geography & demographic fallback aggregation across realms, provinces, and municipalities.
import { BIOMES, type Biome, type Settlement, type WorldState } from '@fantasy-maps/core';
import type {
  NaturalLandmarkSummary,
  PolityGeoSummary,
  TerritoryGeographySummary,
} from '../../../worker/protocol.js';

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

function normalizeIdShares(
  counts: Map<number, number>,
  total: number,
): Array<{ id: number; share: number }> {
  if (total <= 0) return [];
  const out: Array<{ id: number; share: number }> = [];
  for (const [id, count] of counts) {
    if (count > 0) out.push({ id, share: count / total });
  }
  out.sort((a, b) => b.share - a.share || a.id - b.id);
  return out;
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
          geoOverride?.anchorLon ?? fallbackSettlement?.lon ?? entry.sumLon / entry.count,
        anchorLat:
          geoOverride?.anchorLat ?? fallbackSettlement?.lat ?? entry.sumLat / entry.count,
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
    const fallbackBiome =
      cid < mesh.cellCount
        ? (BIOMES[cells.biomeId[cid]!] ?? 'temperate-grassland')
        : 'temperate-grassland';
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
