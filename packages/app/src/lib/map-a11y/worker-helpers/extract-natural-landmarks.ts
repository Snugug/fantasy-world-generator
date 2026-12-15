// Deterministic natural landmark extraction (Lakes, Mountain Peaks, Forests, and Sacred Sites).
import { haversineMeters, type WorldState } from '@fantasy-maps/core';
import type { NaturalLandmarkSummary } from '../../../worker/protocol.js';
import {
  computeRingsAreaKm2,
  computeRingsBounds,
  extractCellsBoundaryRings,
} from './boundary-rings.js';
import { extractForestTracts } from './extract-forests.js';
import { createNaturalLandmarkContext, type SacredCandidate } from './natural-landmark-types.js';
import {
  assignSacredNaturalLandmarks,
  finalizeForestLandmarks,
} from './sacred-natural-landmarks.js';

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
  const ctx = createNaturalLandmarkContext(state);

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
    if (ctx.hasNeighbors && cids.length > 0) {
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
    const pid = ctx.majorityOwner(lakePolityVals);
    const polityIds = ctx.overlappingPolities(lakePolityVals);
    const ownerCells = pid > 0 ? sampleCells.filter((c) => (cells.polityId[c] ?? 0) === pid) : [];
    const provId = pid > 0 ? ctx.majorityPositive(ownerCells.map((c) => cells.provinceId[c] ?? 0)) : 0;
    const muniId =
      pid > 0 ? ctx.majorityPositive(ownerCells.map((c) => cells.municipalityId?.[c] ?? 0)) : 0;
    const cultureCell = shoreCells.find((c) => (cells.cultureId[c] ?? 0) > 0) ?? shoreCells[0] ?? refCell;

    // Prefer the exact rendered smoothed lake contour rings (`w.polygonRings`) so inspector & hover
    // outlines match WebGL lakes/coastlines identically; only fall back to Voronoi cells if absent.
    const polyOutlines = (w.polygonRings ?? [])
      .filter((ring) => ring.length >= 3)
      .map((ring) => ring.flatMap(([rx, ry]) => [rx, ry]));
    const outlines =
      polyOutlines.length > 0
        ? polyOutlines
        : cids.length > 0
          ? extractCellsBoundaryRings(mesh, cids, meta.bounds)
          : [];
    if (outlines.length > 0) {
      lakeOutlines[w.id] = outlines;
    }

    const bounds = outlines.length > 0 ? computeRingsBounds(outlines) : undefined;
    const measuredArea = outlines.length > 0 ? computeRingsAreaKm2(outlines, ctx.planetR) : 0;
    const areaKm2 =
      measuredArea > 0
        ? Math.max(1, Math.round(measuredArea))
        : Math.round(Math.max(1, cids.length) * ctx.avgCellAreaKm2);

    const rustName = typeof w.name === 'string' ? w.name.trim() : '';
    let name: string;
    if (rustName.length > 0) {
      name = rustName;
    } else {
      const word = ctx.pickWord(cultureCell, lon, lat);
      const allowTarn = w.surfaceElevationMeters >= 900 && areaKm2 <= 180;
      const candidates =
        w.kind === 'saltwater-lake'
          ? ctx.prioritizeCandidate(
              [`${word} Salt Lake`, `${word} Salt Sea`, `${word} Basin`],
              [0.45, 0.35, 0.2],
            )
          : allowTarn
            ? ctx.prioritizeCandidate(
                [`Lake ${word}`, `${word} Tarn`, `${word} Loch`, `${word} Mere`],
                [0.48, 0.24, 0.16, 0.12],
              )
            : ctx.prioritizeCandidate(
                [`Lake ${word}`, `${word} Mere`, `${word} Loch`],
                [0.64, 0.22, 0.14],
              );
      name = ctx.makeUniqueName(candidates);
    }
    lakeNames[w.id] = name;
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
  if (ctx.hasNeighbors) {
    const peakCandidates: number[] = [];
    for (let c = 0; c < mesh.cellCount; c++) {
      if (ctx.occupiedPointCells.has(c)) continue;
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
        if (haversineMeters(lon, lat, v.lon, v.lat, ctx.planetR) < 35_000) {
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
        if (haversineMeters(cLon, cLat, mesh.cellLon[p]!, mesh.cellLat[p]!, ctx.planetR) < 45_000) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) pickedPeaks.push(c);
    }

    for (const c of pickedPeaks) {
      const pLon = mesh.cellLon[c]!;
      const pLat = mesh.cellLat[c]!;
      const word = ctx.pickWord(c, pLon, pLat);
      const name = ctx.makeUniqueName(
        ctx.prioritizeCandidate(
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
        areaKm2: Math.round(ctx.avgCellAreaKm2),
        ref: peakSummary,
      });
    }
  }

  // Register volcanoes as sacred landform candidates alongside natural peaks
  for (const v of state.volcanoes ?? []) {
    const vCells: number[] = [v.cellId];
    if (ctx.hasNeighbors && v.cellId >= 0 && v.cellId < mesh.cellCount) {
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
      areaKm2: Math.round(ctx.avgCellAreaKm2),
      isActiveVolcano: v.activity === 'active',
      ref: null,
      volcanoId: v.id,
    });
  }

  // 3. ALL Forests
  const pendingForests = extractForestTracts(state, ctx, sacredCandidates);

  // 4. Per-religion curated sacred natural landmark selection
  assignSacredNaturalLandmarks(state, ctx, sacredCandidates, volcanoSacredReligionIds);

  // 5. Finalize forest names after sacred site designation
  finalizeForestLandmarks(state, ctx, pendingForests, naturalLandmarks);

  return { naturalLandmarks, lakeNames, lakeOutlines, volcanoSacredReligionIds };
}
