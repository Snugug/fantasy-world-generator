import { createPrng, deriveSeed, haversineMeters, type River, type Waterbody, type WorldState } from '@fantasy-maps/core';
import { generateClimate } from './climate.js';

const SYLLABLES_A = ['Al', 'Bel', 'Cor', 'Dan', 'El', 'Fae', 'Gar', 'Hal', 'Is', 'Kel', 'Lor', 'Mor', 'Nar', 'Or', 'Pel', 'Rhi', 'Sil', 'Tor', 'Val', 'Wyr'];
const SYLLABLES_B = ['uin', 'ar', 'en', 'is', 'on', 'ia', 'eth', 'or', 'an', 'ir', 'os', 'yn'];

function extractContourPolygons(
  state: WorldState,
  isInside: (cellId: number) => boolean,
): Array<Array<[number, number]>> {
  const { mesh } = state;
  // Collect directed boundary Voronoi edges separating inside from outside
  const nextVertex = new Map<number, number[]>();
  const startEdges: Array<[number, number]> = [];

  for (let c = 0; c < mesh.cellCount; c++) {
    if (!isInside(c)) continue;
    const vStart = mesh.cellVertexOffsets[c]!;
    const vEnd = mesh.cellVertexOffsets[c + 1]!;
    const vCount = vEnd - vStart;
    if (vCount < 3) continue;

    // Build neighbor shared-edge set
    const nStart = mesh.cellNeighborOffsets[c]!;
    const nEnd = mesh.cellNeighborOffsets[c + 1]!;
    const insideNeighborVerts = new Set<string>();
    for (let ni = nStart; ni < nEnd; ni++) {
      const nb = mesh.cellNeighborIds[ni]!;
      if (!isInside(nb)) continue;
      const nvS = mesh.cellVertexOffsets[nb]!;
      const nvE = mesh.cellVertexOffsets[nb + 1]!;
      const nvCount = nvE - nvS;
      for (let k = 0; k < nvCount; k++) {
        const a = mesh.cellVertexIds[nvS + k]!;
        const b = mesh.cellVertexIds[nvS + ((k + 1) % nvCount)]!;
        insideNeighborVerts.add(a < b ? `${a}:${b}` : `${b}:${a}`);
      }
    }

    for (let k = 0; k < vCount; k++) {
      const va = mesh.cellVertexIds[vStart + k]!;
      const vb = mesh.cellVertexIds[vStart + ((k + 1) % vCount)]!;
      const undirected = va < vb ? `${va}:${vb}` : `${vb}:${va}`;
      if (!insideNeighborVerts.has(undirected)) {
        const list = nextVertex.get(va) ?? [];
        list.push(vb);
        nextVertex.set(va, list);
        startEdges.push([va, vb]);
      }
    }
  }

  const used = new Set<string>();
  const rings: Array<Array<[number, number]>> = [];

  for (const [sA, sB] of startEdges) {
    const firstKey = `${sA}->${sB}`;
    if (used.has(firstKey)) continue;

    const ringIds: number[] = [sA, sB];
    used.add(firstKey);
    let curr = sB;
    let guard = 0;

    while (curr !== sA && guard++ < mesh.vertexCount + 5) {
      const candidates = nextVertex.get(curr);
      if (!candidates) break;
      const nxt = candidates.find((cand) => !used.has(`${curr}->${cand}`));
      if (nxt === undefined) break;
      used.add(`${curr}->${nxt}`);
      ringIds.push(nxt);
      curr = nxt;
    }

    if (ringIds.length >= 4 && curr === sA) {
      // Chaikin 1-pass corner smoothing for natural coastlines
      const raw: Array<[number, number]> = ringIds.slice(0, -1).map((vid) => [
        mesh.vertexLon[vid]!,
        mesh.vertexLat[vid]!,
      ]);
      const smooth: Array<[number, number]> = [];
      for (let i = 0; i < raw.length; i++) {
        const p0 = raw[i]!;
        const p1 = raw[(i + 1) % raw.length]!;
        smooth.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
        smooth.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
      }
      smooth.push(smooth[0]!);
      rings.push(smooth);
    }
  }

  return rings;
}

export function generateHydrology(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:hydrology'));
  const n = mesh.cellCount;

  cells.waterbodyId.fill(-1);
  cells.runoffFlux.fill(0);

  // 1. Identify ocean waterbody (id = 0) via flood-fill from negative-elevation cells
  const waterbodies: Waterbody[] = [
    { id: 0, kind: 'ocean', surfaceElevationMeters: 0, polygonRings: [] },
  ];
  for (let c = 0; c < n; c++) {
    if (cells.elevationMeters[c]! < 0) {
      cells.waterbodyId[c] = 0;
    }
  }

  // 2. Planchon-Darboux depression filling so every land cell has a strictly descending path to ocean
  const filled = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    filled[c] = cells.elevationMeters[c]! < 0 ? cells.elevationMeters[c]! : 1e9;
    if (mesh.cellBoundaryFlags[c] === 1 && cells.elevationMeters[c]! >= 0) {
      filled[c] = cells.elevationMeters[c]!;
    }
  }

  let changed = true;
  let iter = 0;
  while (changed && iter++ < 400) {
    changed = false;
    for (let c = 0; c < n; c++) {
      const orig = cells.elevationMeters[c]!;
      if (orig < 0 || filled[c]! <= orig) continue;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      let minNb = 1e9;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (filled[nb]! < minNb) minNb = filled[nb]!;
      }
      const target = Math.max(orig, minNb + 0.05);
      if (target < filled[c]! - 1e-4) {
        filled[c] = target;
        changed = true;
      }
    }
  }

  // Deep depressions (> 35m fill depth) become freshwater lakes
  let nextWaterbodyId = 1;
  for (let c = 0; c < n; c++) {
    if (cells.elevationMeters[c]! >= 0 && filled[c]! - cells.elevationMeters[c]! > 35) {
      cells.waterbodyId[c] = nextWaterbodyId;
    }
  }
  if (cells.waterbodyId.some((id) => id >= 1)) {
    const visited = new Uint8Array(n);
    nextWaterbodyId = 1;
    for (let c = 0; c < n; c++) {
      if (cells.waterbodyId[c]! >= 1 && !visited[c]) {
        const wid = nextWaterbodyId++;
        const queue = [c];
        visited[c] = 1;
        let surfElev = filled[c]!;
        while (queue.length > 0) {
          const cur = queue.pop()!;
          cells.waterbodyId[cur] = wid;
          surfElev = Math.max(surfElev, filled[cur]!);
          const s = mesh.cellNeighborOffsets[cur]!;
          const e = mesh.cellNeighborOffsets[cur + 1]!;
          for (let i = s; i < e; i++) {
            const nb = mesh.cellNeighborIds[i]!;
            if (cells.waterbodyId[nb]! >= 1 && !visited[nb]) {
              visited[nb] = 1;
              queue.push(nb);
            }
          }
        }
        waterbodies.push({
          id: wid,
          kind: 'freshwater-lake',
          surfaceElevationMeters: surfElev,
          polygonRings: extractContourPolygons(state, (id) => cells.waterbodyId[id] === wid),
        });
      }
    }
  }

  // 3. Downhill target per land cell & topological flux accumulation
  const downhill = new Int32Array(n);
  downhill.fill(-1);
  const order: number[] = [];
  for (let c = 0; c < n; c++) {
    if (cells.elevationMeters[c]! >= 0) order.push(c);
  }
  order.sort((a, b) => filled[b]! - filled[a]!);

  for (const c of order) {
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    let bestNb = -1;
    let bestH = filled[c]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (filled[nb]! < bestH) {
        bestH = filled[nb]!;
        bestNb = nb;
      }
    }
    downhill[c] = bestNb;
    // Approximate cell runoff in m^3/s
    cells.runoffFlux[c] = cells.runoffFlux[c]! + Math.max(0.1, cells.precipMm[c]! * 0.012);
    if (bestNb >= 0 && cells.elevationMeters[bestNb]! >= 0) {
      cells.runoffFlux[bestNb] = cells.runoffFlux[bestNb]! + cells.runoffFlux[c]!;
    }
  }

  // 4. Trace major rivers from high-flux headwaters to mouth while keeping pinned rivers intact
  const fluxThreshold = 8.5;
  const hasUpstream = new Uint8Array(n);
  for (const c of order) {
    if (cells.runoffFlux[c]! < fluxThreshold) continue;
    const dst = downhill[c]!;
    if (dst >= 0 && cells.runoffFlux[dst]! >= fluxThreshold) {
      hasUpstream[dst] = 1;
    }
  }

  const rivers: River[] = state.rivers.filter((r) => r.pinned);
  const visitedRiverCell = new Uint8Array(n);
  let nextRiverId = rivers.reduce((m, r) => Math.max(m, r.id), 0) + 1;

  const sources = order.filter((c) => cells.runoffFlux[c]! >= fluxThreshold && hasUpstream[c] === 0);
  for (const src of sources) {
    const chain: number[] = [];
    let cur = src;
    let mouthWid = 0;
    while (cur >= 0) {
      chain.push(cur);
      if (cells.elevationMeters[cur]! < 0) {
        mouthWid = 0;
        break;
      }
      if (visitedRiverCell[cur]) break;
      visitedRiverCell[cur] = 1;
      const nxt = downhill[cur]!;
      if (nxt < 0) break;
      cur = nxt;
    }

    if (chain.length < 3) continue;

    // Build gently meandering polyline with strictly non-decreasing discharge
    const coords: number[] = [];
    const discharges: number[] = [];
    let runningDischarge = 0;

    for (let i = 0; i < chain.length; i++) {
      const cid = chain[i]!;
      const lon = mesh.cellLon[cid]!;
      const lat = mesh.cellLat[cid]!;
      runningDischarge = Math.max(runningDischarge, cells.runoffFlux[cid]!);
      coords.push(lon, lat);
      discharges.push(runningDischarge);

      if (i < chain.length - 1) {
        const nid = chain[i + 1]!;
        const nLon = mesh.cellLon[nid]!;
        const nLat = mesh.cellLat[nid]!;
        const dx = nLon - lon;
        const dy = nLat - lat;
        const perpScale = (rng.next() - 0.5) * 0.22;
        const midLon = (lon + nLon) * 0.5 - dy * perpScale;
        const midLat = (lat + nLat) * 0.5 + dx * perpScale;
        const nextDis = Math.max(runningDischarge, (runningDischarge + cells.runoffFlux[nid]!) * 0.5);
        runningDischarge = nextDis;
        coords.push(midLon, midLat);
        discharges.push(runningDischarge);
      }
    }

    // Filter out tiny <5km creeks
    const totalLen = haversineMeters(
      coords[0]!,
      coords[1]!,
      coords[coords.length - 2]!,
      coords[coords.length - 1]!,
      meta.planetRadiusMeters,
    );
    if (totalLen < 5000) continue;

    rivers.push({
      id: nextRiverId++,
      name: `${rng.pick(SYLLABLES_A)}${rng.pick(SYLLABLES_B)} River`,
      coordinates: Float32Array.from(coords),
      dischargeAtVertex: Float32Array.from(discharges),
      mouthWaterbodyId: mouthWid,
      pinned: false,
    });
  }

  state.waterbodies = waterbodies;
  state.rivers = rivers;
  state.landmassPolygons = extractContourPolygons(state, (id) => cells.elevationMeters[id]! >= 0);
}

export function generateClimateAndHydrology(state: WorldState): void {
  generateClimate(state);
  generateHydrology(state);
}
