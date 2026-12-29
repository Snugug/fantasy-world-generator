// Issue #63: Settlements and rural industry sites must distribute naturally across habitable
// terrain on open-boundary templates without crowding along clipped rectangular map borders,
// while preserving authentic coastal cities on genuine water coastlines and closed-boundary parity.
import { describe, expect, it } from 'vitest';
import {
  getDefaultMapWidthKmForTemplate,
  haversineMeters,
  lonLatToMercatorNormalized,
  type GeoBounds,
  type LandmassTemplate,
  type MapAspectId,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';

const NO_TRANSPORT = { rail: false, airship: false, teleportation: false };

function normUV(world: WorldState, lon: number, lat: number): [number, number] {
  const b = world.meta.bounds;
  const [nxMin, nySouth] = lonLatToMercatorNormalized(b.minLon, b.minLat);
  const [nxMax, nyNorth] = lonLatToMercatorNormalized(b.maxLon, b.maxLat);
  const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
  return [(nx - nxMin) / (nxMax - nxMin), (ny - nySouth) / (nyNorth - nySouth)];
}

function edgeDist(u: number, v: number): number {
  return Math.min(u, 1 - u, v, 1 - v);
}

function isCoastalCell(world: WorldState, c: number): boolean {
  const { mesh, cells } = world;
  const s = mesh.cellNeighborOffsets[c]!;
  const e = mesh.cellNeighborOffsets[c + 1]!;
  for (let i = s; i < e; i++) {
    if (cells.waterbodyId[mesh.cellNeighborIds[i]!] === 0) return true;
  }
  return false;
}

interface DensitySummary {
  totDry: number;
  s2Dry: number;
  s5Dry: number;
  totSett: number;
  bndSett: number;
  s2Sett: number;
  s5Sett: number;
  coastalSett: number;
  totRural: number;
  bndRural: number;
  s2Rural: number;
  s5Rural: number;
  fakeEdgeSaltworks: number;
}

function measureWorlds(worlds: WorldState[]): DensitySummary {
  const m: DensitySummary = {
    totDry: 0,
    s2Dry: 0,
    s5Dry: 0,
    totSett: 0,
    bndSett: 0,
    s2Sett: 0,
    s5Sett: 0,
    coastalSett: 0,
    totRural: 0,
    bndRural: 0,
    s2Rural: 0,
    s5Rural: 0,
    fakeEdgeSaltworks: 0,
  };
  for (const w of worlds) {
    const { mesh, cells } = w;
    for (let c = 0; c < mesh.cellCount; c++) {
      if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
      m.totDry++;
      const [u, v] = normUV(w, mesh.cellLon[c]!, mesh.cellLat[c]!);
      const d = edgeDist(u, v);
      if (d <= 0.02) m.s2Dry++;
      if (d <= 0.05) m.s5Dry++;
    }
    for (const s of w.settlements) {
      m.totSett++;
      if (mesh.cellBoundaryFlags[s.cellId] === 1) m.bndSett++;
      if (isCoastalCell(w, s.cellId)) m.coastalSett++;
      const [u, v] = normUV(w, s.lon, s.lat);
      const d = edgeDist(u, v);
      if (d <= 0.02) m.s2Sett++;
      if (d <= 0.05) m.s5Sett++;
    }
    for (const r of w.ruralSites ?? []) {
      m.totRural++;
      if (mesh.cellBoundaryFlags[r.cellId] === 1) m.bndRural++;
      const [u, v] = normUV(w, r.lon, r.lat);
      const d = edgeDist(u, v);
      if (d <= 0.02) m.s2Rural++;
      if (d <= 0.05) m.s5Rural++;
      if (r.kind === 'saltworks' && d < 0.01 && !isCoastalCell(w, r.cellId)) {
        m.fakeEdgeSaltworks++;
      }
    }
  }
  return m;
}

function strip5Ratio(itemsInStrip: number, totalItems: number, dryInStrip: number, totalDry: number): number {
  const dryFrac = dryInStrip / Math.max(1, totalDry);
  if (dryFrac < 0.01) return 0;
  return (itemsInStrip / Math.max(1, totalItems)) / dryFrac;
}

describe('open-boundary edge crowding prevention (#63)', () => {
  const openTemplates: Array<{ template: LandmassTemplate; hasOceanCoast: boolean }> = [
    { template: 'mediterranean', hasOceanCoast: true },
    { template: 'peninsula', hasOceanCoast: true },
    { template: 'old-world', hasOceanCoast: true },
    { template: 'fractious', hasOceanCoast: true },
    { template: 'isthmus', hasOceanCoast: true },
    { template: 'taklamakan', hasOceanCoast: false },
  ];

  it.each(openTemplates)(
    '$template keeps boundary ring empty and 5% border-strip density balanced across seeds',
    ({ template, hasOceanCoast }) => {
      const seeds = [7, 42, 2026];
      const worlds = seeds.map((worldSeed) =>
        generateWorld({
          worldSeed,
          targetCellCount: 6000,
          template,
          aspectPreset: '16:9',
          transportTech: NO_TRANSPORT,
        }),
      );
      const m = measureWorlds(worlds);
      const settRatio = strip5Ratio(m.s5Sett, m.totSett, m.s5Dry, m.totDry);
      const ruralRatio = strip5Ratio(m.s5Rural, m.totRural, m.s5Dry, m.totDry);

      expect(m.bndSett).toBe(0);
      expect(m.bndRural).toBe(0);
      expect(m.fakeEdgeSaltworks).toBe(0);
      expect(m.totSett).toBeGreaterThanOrEqual(seeds.length * 50);
      expect(m.totRural).toBeGreaterThanOrEqual(seeds.length * 50);
      if (hasOceanCoast) {
        expect(m.coastalSett).toBeGreaterThanOrEqual(seeds.length * 8);
      }
      expect(settRatio).toBeLessThanOrEqual(1.2);
      expect(ruralRatio).toBeLessThanOrEqual(1.2);
      expect(strip5Ratio(m.s2Sett, m.totSett, m.s2Dry, m.totDry)).toBeLessThanOrEqual(1.05);
      expect(strip5Ratio(m.s2Rural, m.totRural, m.s2Dry, m.totDry)).toBeLessThanOrEqual(1.05);
    },
  );

  it('holds across landscape, square, portrait, and rotated/flipped open-edge worlds', () => {
    const squareBounds: GeoBounds = { minLon: -14, maxLon: 14, minLat: 28, maxLat: 52 };
    const configs: Array<{
      template: LandmassTemplate;
      aspectPreset?: MapAspectId;
      bounds?: GeoBounds;
      rotationQuarterTurns?: 0 | 1 | 2 | 3;
      flipHorizontal?: boolean;
    }> = [
      { template: 'mediterranean', aspectPreset: '9:16' },
      { template: 'mediterranean', bounds: squareBounds },
      { template: 'peninsula', aspectPreset: '9:16' },
      { template: 'old-world', aspectPreset: '16:9', rotationQuarterTurns: 1 },
      { template: 'old-world', aspectPreset: '16:9', flipHorizontal: true },
      { template: 'isthmus', aspectPreset: '9:16' },
      { template: 'fractious', bounds: squareBounds },
    ];

    for (const cfg of configs) {
      const w = generateWorld({
        worldSeed: 42,
        targetCellCount: 5000,
        ...cfg,
        transportTech: NO_TRANSPORT,
      });
      const m = measureWorlds([w]);
      expect(m.bndSett).toBe(0);
      expect(m.bndRural).toBe(0);
      expect(strip5Ratio(m.s5Sett, m.totSett, m.s5Dry, m.totDry)).toBeLessThanOrEqual(1.3);
      expect(strip5Ratio(m.s5Rural, m.totRural, m.s5Dry, m.totDry)).toBeLessThanOrEqual(1.3);
    }
  });

  it('does not regress closed-boundary templates (continents, pangea) or explicit settlement counts', () => {
    for (const template of ['continents', 'pangea'] as const) {
      const w = generateWorld({
        worldSeed: 2026,
        targetCellCount: 6000,
        template,
        aspectPreset: '16:9',
        transportTech: NO_TRANSPORT,
      });
      const m = measureWorlds([w]);
      expect(m.bndSett).toBe(0);
      expect(m.bndRural).toBe(0);
      expect(m.totSett).toBeGreaterThanOrEqual(80);
      expect(m.coastalSett).toBeGreaterThanOrEqual(20);
      expect(m.totRural).toBeGreaterThanOrEqual(80);
    }

    const exact = generateWorld({
      worldSeed: 42,
      targetCellCount: 4000,
      template: 'mediterranean',
      settlementCount: 45,
      transportTech: NO_TRANSPORT,
    });
    expect(exact.settlements).toHaveLength(45);
    expect(exact.settlements.every((s) => exact.mesh.cellBoundaryFlags[s.cellId] === 0)).toBe(true);
  });

  it('prevents displaced 2-5% inner-ring spikes at shipped 32k resolution on unseen seeds', () => {
    const cases: Array<{ template: LandmassTemplate; seeds: number[] }> = [
      { template: 'mediterranean', seeds: [51823, 34192] },
      { template: 'old-world', seeds: [34192, 11] },
    ];
    for (const { template, seeds } of cases) {
      const worlds = seeds.map((worldSeed) =>
        generateWorld({
          worldSeed,
          targetCellCount: 32_000,
          template,
          aspectPreset: '16:9',
          transportTech: NO_TRANSPORT,
        }),
      );
      const m = measureWorlds(worlds);
      expect(m.bndSett).toBe(0);
      expect(m.bndRural).toBe(0);
      expect(m.fakeEdgeSaltworks).toBe(0);
      expect(strip5Ratio(m.s2Sett, m.totSett, m.s2Dry, m.totDry)).toBeLessThanOrEqual(1.1);
      expect(strip5Ratio(m.s2Rural, m.totRural, m.s2Dry, m.totDry)).toBeLessThanOrEqual(1.1);
      expect(strip5Ratio(m.s5Sett - m.s2Sett, m.totSett, m.s5Dry - m.s2Dry, m.totDry)).toBeLessThanOrEqual(1.2);
      expect(strip5Ratio(m.s5Rural - m.s2Rural, m.totRural, m.s5Dry - m.s2Dry, m.totDry)).toBeLessThanOrEqual(1.25);
    }
  }, 60_000);

  it('prevents collinear per-side edge picket-fence lineups on 782171 mediterranean and unseen 32k seeds', () => {
    const cases: Array<{ template: LandmassTemplate; seed: number }> = [
      { template: 'mediterranean', seed: 782171 },
      { template: 'peninsula', seed: 613904 },
      { template: 'old-world', seed: 472819 },
    ];
    for (const { template, seed } of cases) {
      const w = generateWorld({
        worldSeed: seed,
        targetCellCount: 32_000,
        template,
        aspectPreset: '16:9',
        transportTech: NO_TRANSPORT,
      });
      const m = measureWorlds([w]);
      expect(m.bndSett).toBe(0);
      expect(m.bndRural).toBe(0);
      for (let side = 0; side < 4; side++) {
        const bins = new Array<number>(10).fill(0); // 0.5% UV strips across outer 5%
        for (const s of w.settlements) {
          const [u, v] = normUV(w, s.lon, s.lat);
          const d = side === 0 ? u : side === 1 ? 1 - u : side === 2 ? v : 1 - v;
          if (d >= 0 && d < 0.05) {
            bins[Math.min(9, Math.floor(d / 0.005))]! += 1;
          }
        }
        const outerMax = Math.max(bins[0]!, bins[1]!, bins[2]!, bins[3]!);
        expect(outerMax, `${template} seed ${seed} side ${side} outer 0.5% UV spike`).toBeLessThanOrEqual(10);
      }
    }
  }, 90_000);

  it('prevents synthetic SeaRescale cliffs and per-side 12km collinear lineups on 847939 and unseen 32k seeds', () => {
    const cases: Array<{ template: LandmassTemplate; seed: number; checkCliff: boolean }> = [
      { template: 'mediterranean', seed: 847939, checkCliff: true },
      { template: 'old-world', seed: 847939, checkCliff: true },
      { template: 'fractious', seed: 847939, checkCliff: true },
      { template: 'mediterranean', seed: 782171, checkCliff: true },
      { template: 'taklamakan', seed: 777001, checkCliff: true },
      { template: 'isthmus', seed: 424242, checkCliff: true },
      { template: 'old-world', seed: 314159, checkCliff: true },
    ];
    for (const { template, seed, checkCliff } of cases) {
      const w = generateWorld({
        worldSeed: seed,
        targetCellCount: 32_000,
        template,
        aspectPreset: '16:9',
        mapWidthKm: getDefaultMapWidthKmForTemplate(template),
        polityCount: 8,
        transportTech: NO_TRANSPORT,
      });
      assertNoCliffOrEdgeLineup(w, `${template}-${seed}`, checkCliff);
    }
  }, 180_000);

  it('prevents synthetic SeaRescale cliffs on closed-boundary templates (shattered, pangea)', () => {
    for (const [template, seed] of [
      ['shattered', 31337],
      ['pangea', 101],
    ] as const) {
      const w = generateWorld({
        worldSeed: seed,
        targetCellCount: 32_000,
        template,
        aspectPreset: '16:9',
        mapWidthKm: getDefaultMapWidthKmForTemplate(template),
        polityCount: 8,
        transportTech: NO_TRANSPORT,
      });
      assertNoSyntheticCliffs(w, `${template}-${seed}`);
    }
  }, 90_000);
});

function sideDistsKm(w: WorldState, lon: number, lat: number): [number, number, number, number] {
  const b = w.meta.bounds;
  const r = w.meta.planetRadiusMeters;
  return [
    haversineMeters(b.minLon, lat, lon, lat, r) / 1000,
    haversineMeters(lon, lat, b.maxLon, lat, r) / 1000,
    haversineMeters(lon, b.minLat, lon, lat, r) / 1000,
    haversineMeters(lon, lat, lon, b.maxLat, r) / 1000,
  ];
}

function assertNoSyntheticCliffs(w: WorldState, label: string): void {
  const { mesh, cells } = w;
  let midElev = 0;
  let cliffs = 0;
  for (let c = 0; c < mesh.cellCount; c++) {
    const el = cells.elevationMeters[c]!;
    if (el < 0 || cells.waterbodyId[c] !== -1) continue;
    if (el >= 100 && el < 400) midElev++;
    if (el < 80) {
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        const nel = cells.elevationMeters[mesh.cellNeighborIds[i]!]!;
        if (nel > 250 && nel < 550 && nel - el > 250) {
          cliffs++;
          break;
        }
      }
    }
  }
  expect(cliffs, `${label} synthetic SeaRescale cliff cells`).toBeLessThanOrEqual(120);
  expect(midElev, `${label} 100..400m elevation cells`).toBeGreaterThanOrEqual(500);
}

function assertNoCliffOrEdgeLineup(w: WorldState, label: string, checkCliff: boolean): void {
  if (checkCliff) assertNoSyntheticCliffs(w, label);
  expect(w.settlements.every((s) => w.mesh.cellBoundaryFlags[s.cellId] === 0)).toBe(true);
  for (let sIdx = 0; sIdx < 4; sIdx++) {
    let refSett = 0;
    const edgeDs: number[] = [];
    for (const st of w.settlements) {
      if (isCoastalCell(w, st.cellId)) continue;
      const d = sideDistsKm(w, st.lon, st.lat)[sIdx]!;
      if (d >= 60 && d < 200) refSett++;
      if (d < 60) edgeDs.push(d);
    }
    const refPer12 = (refSett / 140) * 12;
    for (let d0 = 0; d0 <= 12; d0 += 2) {
      const cnt = edgeDs.filter((d) => d >= d0 && d < d0 + 12).length;
      const ratio = refPer12 > 0.25 ? cnt / refPer12 : 0;
      expect(cnt >= 8 && ratio > 1.9, `${label} side ${sIdx} outer strip ${d0}..${d0 + 12}km (${cnt}, ${ratio.toFixed(2)}x)`).toBe(false);
    }
  }
}
