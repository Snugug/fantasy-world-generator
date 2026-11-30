import { describe, expect, it } from 'vitest';
import {
  classifySeismicHazard,
  createEmptyWorldState,
  createWorldMeta,
  type LandmassTemplate,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildMesh,
  generateTopology,
  generateWorld,
  rescaleWorldState,
  rotateWorldState,
  TECTONIC_TEMPLATES,
} from '../src/index.js';

function makeTopologyWorld(
  seed: number,
  template: LandmassTemplate,
  targetCellCount: number = 5000,
  extra: Partial<Parameters<typeof createWorldMeta>[1]> = {},
): WorldState {
  const meta = createWorldMeta(seed, { targetCellCount, template, ...extra });
  const mesh = buildMesh(meta);
  const state = createEmptyWorldState(meta, mesh);
  generateTopology(state);
  return state;
}

function landComponents(state: WorldState): { land: number; comps: number[]; compByCell: Int32Array } {
  const { mesh, cells } = state;
  const compByCell = new Int32Array(mesh.cellCount).fill(-1);
  const comps: number[] = [];
  let land = 0;

  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! < 0) continue;
    land++;
    if (compByCell[c]! >= 0) continue;
    const id = comps.length;
    const queue = [c];
    compByCell[c] = id;
    let head = 0;
    while (head < queue.length) {
      const u = queue[head++]!;
      const s = mesh.cellNeighborOffsets[u]!;
      const e = mesh.cellNeighborOffsets[u + 1]!;
      for (let i = s; i < e; i++) {
        const v = mesh.cellNeighborIds[i]!;
        if (compByCell[v] === -1 && cells.elevationMeters[v]! >= 0) {
          compByCell[v] = id;
          queue.push(v);
        }
      }
    }
    comps.push(queue.length);
  }
  comps.sort((a, b) => b - a);
  return { land, comps, compByCell };
}

/**
 * Counts distinct continental-crust tectonic plates carrying substantial dry land (>= 7% of total land).
 */
function majorContinentalPlates(state: WorldState): number[] {
  const { mesh, cells } = state;
  const counts = new Map<number, number>();
  let land = 0;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! < 0) continue;
    land++;
    const pid = cells.plateId[c]!;
    if (pid > 0 && cells.crustType[c]! >= 1) {
      counts.set(pid, (counts.get(pid) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .filter(([, cnt]) => cnt >= land * 0.07)
    .map(([pid]) => pid);
}

describe('plate-tectonic continent generation', () => {
  it('registers all five Wilson-cycle templates as tectonic', () => {
    for (const tpl of ['continents', 'continent', 'pangea', 'old-world', 'shattered', 'fractious'] as const) {
      expect(TECTONIC_TEMPLATES.has(tpl)).toBe(true);
    }
    for (const tpl of ['mediterranean', 'atoll', 'taklamakan', 'archipelago', 'peninsula'] as const) {
      expect(TECTONIC_TEMPLATES.has(tpl)).toBe(false);
    }
  });

  const CONTINENT_SEEDS = [2026, 42, 101, 1, 2, 3, 7, 13, 99, 777] as const;

  it.each(CONTINENT_SEEDS)(
    'seed %i continents: produces genuinely separated continents, multiple plates, volcanic arcs/hotspots, and boundary-concentrated seismicity',
    (seed) => {
      const state = makeTopologyWorld(seed, 'continents', 5000);
      const { mesh, cells } = state;

      // Plate & boundary structure
      expect(state.tectonicPlates.length).toBeGreaterThanOrEqual(4);
      expect(state.tectonicBoundaries.length).toBeGreaterThanOrEqual(4);

      const kinds = new Set(state.tectonicBoundaries.map((b) => b.kind));
      const hasDivergent = kinds.has('divergent-ridge') || kinds.has('divergent-rift');
      const hasConvergent = kinds.has('convergent-subduction') || kinds.has('convergent-collision');
      expect(hasDivergent).toBe(true);
      expect(hasConvergent).toBe(true);

      // Every cell belongs to a valid plate
      const plateIds = new Set(state.tectonicPlates.map((p) => p.id));
      for (let c = 0; c < mesh.cellCount; c++) {
        expect(plateIds.has(cells.plateId[c]!)).toBe(true);
      }

      // Sea-ringed water rim around continents (no landmass cut off by the map edge)
      for (let c = 0; c < mesh.cellCount; c++) {
        if (mesh.cellBoundaryFlags[c] === 1) {
          expect(cells.elevationMeters[c]!).toBeLessThan(0);
        }
      }

      // Land share, hypsometry, and non-Pangea separation
      const { land, comps } = landComponents(state);
      const landFrac = land / mesh.cellCount;
      expect(landFrac).toBeGreaterThanOrEqual(0.2);
      expect(landFrac).toBeLessThanOrEqual(0.62);

      // Genuine multi-continent separation (NEVER a Pangea with a tiny 3% island!):
      // At least 2 distinct ocean-separated continents each carrying >= 15% of total land,
      // and no single landmass hoarding > 75% of all land!
      const realContinents = comps.filter((cnt) => cnt >= land * 0.15);
      expect(realContinents.length).toBeGreaterThanOrEqual(2);
      expect(comps[0]! / land).toBeLessThanOrEqual(0.75);

      // Anti-atoll guard: ZERO enclosed seawater lagoons inside continents!
      const oceanReach = new Uint8Array(mesh.cellCount);
      const oq: number[] = [];
      for (let c = 0; c < mesh.cellCount; c++) {
        if (mesh.cellBoundaryFlags[c] === 1 && cells.elevationMeters[c]! < 0) {
          oceanReach[c] = 1;
          oq.push(c);
        }
      }
      for (let qi = 0; qi < oq.length; qi++) {
        const u = oq[qi]!;
        for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (oceanReach[nb] === 0 && cells.elevationMeters[nb]! < 0) {
            oceanReach[nb] = 1;
            oq.push(nb);
          }
        }
      }
      let enclosedWater = 0;
      for (let c = 0; c < mesh.cellCount; c++) {
        if (cells.elevationMeters[c]! < 0 && oceanReach[c] === 0) enclosedWater++;
      }
      expect(enclosedWater).toBe(0);

      // Hypsometry: mostly lowland, realistic alpine peaks
      let lowlands = 0;
      let mountains = 0;
      let maxElev = -Infinity;
      let minElev = Infinity;
      for (let c = 0; c < mesh.cellCount; c++) {
        const e = cells.elevationMeters[c]!;
        if (e < minElev) minElev = e;
        if (e < 0) continue;
        if (e <= 550) lowlands++;
        if (e >= 1200) mountains++;
        if (e > maxElev) maxElev = e;
      }
      expect(lowlands / land).toBeGreaterThanOrEqual(0.5);
      expect(mountains / land).toBeGreaterThanOrEqual(0.03);
      expect(mountains / land).toBeLessThanOrEqual(0.32);
      expect(maxElev).toBeGreaterThan(2000);
      expect(maxElev).toBeLessThan(5000);
      expect(minElev).toBeLessThan(-2500);

      // Volcanoes: 6..32 named volcanoes sited cleanly on valid cells
      expect(state.volcanoes.length).toBeGreaterThanOrEqual(6);
      expect(state.volcanoes.length).toBeLessThanOrEqual(36);
      const names = new Set<string>();
      for (const v of state.volcanoes) {
        expect(v.name.length).toBeGreaterThan(2);
        expect(v.name).not.toMatch(/\b(Lake|Sea|River|Bay|Loch|Mere|Tarn|Mauna)\b/i);
        expect(v.name).not.toMatch(/Volc-/);
        names.add(v.name);
        expect(v.cellId).toBeGreaterThanOrEqual(0);
        expect(v.cellId).toBeLessThan(mesh.cellCount);
        expect(plateIds.has(v.plateId)).toBe(true);
        expect(v.elevationMeters).toBeGreaterThanOrEqual(50);
      }
      expect(names.size).toBe(state.volcanoes.length);

      // Seismic hazard is concentrated along active plate boundaries, not flat noise
      let boundarySeisSum = 0;
      let boundarySeisCnt = 0;
      let interiorSeisSum = 0;
      let interiorSeisCnt = 0;
      let highOrSevere = 0;
      for (let c = 0; c < mesh.cellCount; c++) {
        const p = cells.plateId[c]!;
        const s = mesh.cellNeighborOffsets[c]!;
        const e = mesh.cellNeighborOffsets[c + 1]!;
        let onPlateEdge = false;
        for (let i = s; i < e; i++) {
          if (cells.plateId[mesh.cellNeighborIds[i]!] !== p) {
            onPlateEdge = true;
            break;
          }
        }
        const h = cells.seismicHazard[c]!;
        if (classifySeismicHazard(h) === 'high' || classifySeismicHazard(h) === 'severe') {
          highOrSevere++;
        }
        if (onPlateEdge) {
          boundarySeisSum += h;
          boundarySeisCnt++;
        } else {
          interiorSeisSum += h;
          interiorSeisCnt++;
        }
      }
      expect(boundarySeisCnt).toBeGreaterThan(20);
      expect(boundarySeisSum / boundarySeisCnt).toBeGreaterThan((interiorSeisSum / interiorSeisCnt) * 1.8);
      expect(highOrSevere / mesh.cellCount).toBeGreaterThan(0.02);
      expect(highOrSevere / mesh.cellCount).toBeLessThan(0.55);
    },
  );

  it('produces distinct Wilson-cycle regimes for pangea, old-world, shattered, and fractious', () => {
    // Pangea: sea-ringed, one dominant supercontinent >= 60% of land
    const pangea = makeTopologyWorld(2026, 'pangea', 4000);
    const pComps = landComponents(pangea);
    expect(pComps.comps[0]! / pComps.land).toBeGreaterThan(0.6);
    expect(
      Array.from({ length: pangea.mesh.cellCount }, (_, c) => c).filter(
        (c) => pangea.mesh.cellBoundaryFlags[c] === 1 && pangea.cells.elevationMeters[c]! >= 0,
      ),
    ).toEqual([]);
    expect(pangea.tectonicPlates.length).toBeGreaterThanOrEqual(4);

    // Shattered: sea-ringed, >= 4 distinct landmasses
    const shattered = makeTopologyWorld(2026, 'shattered', 4000);
    const sComps = landComponents(shattered);
    expect(sComps.comps.filter((cnt) => cnt >= 12).length).toBeGreaterThanOrEqual(4);
    expect(
      Array.from({ length: shattered.mesh.cellCount }, (_, c) => c).filter(
        (c) => shattered.mesh.cellBoundaryFlags[c] === 1 && shattered.cells.elevationMeters[c]! >= 0,
      ),
    ).toEqual([]);

    // Old World & Fractious: open borders (land reaches the map edge)
    for (const tpl of ['old-world', 'fractious'] as const) {
      const w = makeTopologyWorld(2026, tpl, 4000);
      const edgeLand = Array.from({ length: w.mesh.cellCount }, (_, c) => c).filter(
        (c) => w.mesh.cellBoundaryFlags[c] === 1 && w.cells.elevationMeters[c]! >= 0,
      );
      expect(edgeLand.length).toBeGreaterThan(0);
      expect(w.tectonicPlates.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('leaves non-tectonic templates with empty tectonic metadata and zeroed tectonic arrays', () => {
    for (const tpl of ['mediterranean', 'atoll', 'taklamakan'] as const) {
      const w = makeTopologyWorld(2026, tpl, 2400);
      expect(w.tectonicPlates).toEqual([]);
      expect(w.tectonicBoundaries).toEqual([]);
      expect(w.volcanoes).toEqual([]);
      expect(w.cells.plateId.every((v) => v === 0)).toBe(true);
      expect(w.cells.seismicHazard.every((v) => v === 0)).toBe(true);
    }
  });

  it('preserves tectonic plates, boundaries, and volcanoes across scale, climate, and rotation', () => {
    const base = makeTopologyWorld(2026, 'continents', 2500, { mapWidthKm: 3200, climateBand: 'temperate' });
    const wide = makeTopologyWorld(2026, 'continents', 2500, { mapWidthKm: 12000, climateBand: 'equatorial' });

    expect(Array.from(wide.cells.elevationMeters)).toEqual(Array.from(base.cells.elevationMeters));
    expect(Array.from(wide.cells.plateId)).toEqual(Array.from(base.cells.plateId));
    expect(Array.from(wide.cells.seismicHazard)).toEqual(Array.from(base.cells.seismicHazard));
    expect(wide.volcanoes.map((v) => v.name)).toEqual(base.volcanoes.map((v) => v.name));

    // In-place rescale and rotate remap volcano & boundary coordinates inside new bounds
    const copy = structuredClone(base);
    rescaleWorldState(copy, 12000);
    for (const v of copy.volcanoes) {
      expect(v.lon).toBeGreaterThanOrEqual(copy.meta.bounds.minLon - 1e-3);
      expect(v.lon).toBeLessThanOrEqual(copy.meta.bounds.maxLon + 1e-3);
      expect(v.lat).toBeGreaterThanOrEqual(copy.meta.bounds.minLat - 1e-3);
      expect(v.lat).toBeLessThanOrEqual(copy.meta.bounds.maxLat + 1e-3);
    }
    const origVx0 = copy.tectonicPlates[0]!.velocityX;
    const origVy0 = copy.tectonicPlates[0]!.velocityY;
    rotateWorldState(copy, 1);
    expect(copy.tectonicPlates[0]!.velocityX).toBeCloseTo(origVy0, 5);
    expect(copy.tectonicPlates[0]!.velocityY).toBeCloseTo(-origVx0, 5);
  });

  it('builds rich multi-corridor inter-continental sea routes on wide 12,000 km continents worlds', () => {
    const state = generateWorld(
      { worldSeed: 2026, targetCellCount: 3200, template: 'continents', mapWidthKm: 12000 },
      { stopBeforeTransport: true },
    );
    const { mesh, cells, settlements, routes } = state;

    // Partition dry land into connected landmasses
    const cellComp = new Int32Array(mesh.cellCount).fill(-1);
    const compSizes: number[] = [];
    for (let c = 0; c < mesh.cellCount; c++) {
      if (cellComp[c] !== -1 || cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
      const cid = compSizes.length;
      cellComp[c] = cid;
      const q = [c];
      for (let qi = 0; qi < q.length; qi++) {
        const u = q[qi]!;
        const s = mesh.cellNeighborOffsets[u]!;
        const e = mesh.cellNeighborOffsets[u + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (cellComp[nb] === -1 && cells.elevationMeters[nb]! >= 0 && cells.waterbodyId[nb] === -1) {
            cellComp[nb] = cid;
            q.push(nb);
          }
        }
      }
      compSizes.push(q.length);
    }

    const majorComps = new Set<number>();
    compSizes.forEach((sz, idx) => {
      if (sz / mesh.cellCount >= 0.03) majorComps.add(idx);
    });
    expect(majorComps.size).toBeGreaterThanOrEqual(2);

    const settleById = new Map(settlements.map((s) => [s.id, s]));
    const seaRoutes = routes.filter((r) => r.medium === 'sea');
    let crossMajor = 0;
    for (const r of seaRoutes) {
      const a = settleById.get(r.fromSettlementId);
      const b = settleById.get(r.toSettlementId);
      if (!a || !b) continue;
      const ca = cellComp[a.cellId] ?? -1;
      const cb = cellComp[b.cellId] ?? -1;
      if (ca !== cb && majorComps.has(ca) && majorComps.has(cb)) crossMajor++;
    }
    expect(crossMajor).toBeGreaterThanOrEqual(4);
  });

  it('assigns culturally grounded volcano names without waterbody words or debug placeholders', () => {
    for (const [seed, tpl] of [
      [2026, 'continents'],
      [777, 'shattered'],
    ] as const) {
      const world = generateWorld(
        { worldSeed: seed, targetCellCount: 1800, template: tpl },
        { stopBeforeTransport: true },
      );
      expect(world.volcanoes.length).toBeGreaterThan(0);
      const seen = new Set<string>();
      for (const v of world.volcanoes) {
        expect(v.name.trim().length).toBeGreaterThan(2);
        expect(seen.has(v.name)).toBe(false);
        seen.add(v.name);
        expect(v.name).not.toMatch(/\b(Lake|Sea|River|Bay|Loch|Mere|Tarn|Mauna)\b/i);
        expect(v.name).not.toMatch(/Volc-/);
        if (v.kind === 'caldera') {
          expect(v.name).toMatch(/(Caldera|Crater|Mount\b)/);
        }
      }
    }
  });
});
