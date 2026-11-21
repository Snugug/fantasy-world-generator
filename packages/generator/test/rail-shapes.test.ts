import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { haversineMeters, type Route, type WorldState } from '@fantasy-maps/core';
import { loadRailShape, railShapeDefects } from './helpers/rail-shapes.js';
// The world helpers load the whole generator first, so rail-economics is read after rail.ts has loaded it.
import { RAIL_WORLDS, railWorld } from './helpers/rail-worlds.js';
import { rebuildTransportNetworks } from '../src/index.js';
import { RAIL_ECONOMICS, tunnelCapMeters } from '../src/rail-economics.js';
import { groundElevationAt } from '../src/terrain-ground.js';
import { findNearestCell } from '../src/voronoi-geom.js';

/**
 * The oracle for the spaghetti measure (rail round 5 fix 2): rail cut from earlier rounds that the
 * owner rejected must fail it, and clean junctions, a crossing and a clean network must pass it.
 * These fixtures are labelled by eye; they are not edited to fit the measure.
 */

const DIR = fileURLToPath(new URL('./fixtures/rail-shapes/', import.meta.url));
const files = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort();

describe('rail shapes: the spaghetti measure against labelled examples', () => {
  it('has bad and good examples', () => {
    expect(files.filter((f) => f.startsWith('bad-')).length).toBeGreaterThanOrEqual(4);
    expect(files.filter((f) => f.startsWith('good-junction-')).length).toBeGreaterThanOrEqual(3);
    expect(files.filter((f) => f.startsWith('good-crossing-')).length).toBeGreaterThanOrEqual(1);
  });

  it.each(files.filter((f) => f.startsWith('bad-')))('%s is spaghetti', (file) => {
    const fx = loadRailShape(DIR + file);
    expect(fx.verdict).toBe('bad');
    expect(railShapeDefects(fx.world, fx.focus), fx.label).not.toEqual([]);
  });

  it.each(files.filter((f) => f.startsWith('good-')))('%s is not spaghetti', (file) => {
    const fx = loadRailShape(DIR + file);
    expect(fx.verdict).toBe('good');
    expect(railShapeDefects(fx.world, fx.focus), fx.label).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Draw what was laid (Task 5; spec goals 1, 2 and 5; plan Review Focus 3 and 5).
// ---------------------------------------------------------------------------------------------

const railOfW = (w: WorldState): Route[] => w.routes.filter((r) => r.medium === 'rail');
const railNames = Object.keys(RAIL_WORLDS);
/** Plan Global Constraints: tunnel grade share 0.8 of the 0.03 ruling gradient; cap tolerance 5%. */
const TUNNEL_GRADE = 0.8 * 0.03;

describe('rail shapes: each line is drawn as laid over the ground', () => {
  // Review Focus 3. A tunnel's portals are where the track enters and leaves the ground. Inside, the
  // track holds the tunnel grade from each portal (it is as high as the lower of the two reaches,
  // the spec's tunnel definition), and the ground stands above it: otherwise that stretch would be
  // open line. The ground is read every 250 m; a dip under the track of up to the 30 m earthworks
  // allowance is a cutting the line's own earthworks make, not open line. No tunnel is longer than
  // the cap for where it lies (by maturity, doubled for a tunnelling people, 5% tolerance).
  it("a tunnel span's portals are points of the drawn line and the ground between them stands above the track", () => {
    const bad: string[] = [];
    let spans = 0;
    for (const name of railNames) {
      const w = railWorld(name);
      const R = w.meta.planetRadiusMeters;
      const tunnellerCultures = new Set(w.cultures.filter((c) => RAIL_ECONOMICS.tunnellerStyles.includes(c.architecturalStyle)).map((c) => c.id));
      const tunneller = new Set(w.polities.filter((p) => tunnellerCultures.has(p.dominantCultureId)).map((p) => p.id));
      for (const r of railOfW(w)) {
        const c = r.coordinates;
        const n = c.length / 2;
        for (const [a, b] of r.tunnelSpans ?? []) {
          spans++;
          if (!(Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b < n && a < b)) {
            bad.push(`${name} route ${r.id}: span [${a}, ${b}] is not two points of its ${n}-point line`);
            continue;
          }
          // Walk the line from portal to portal.
          const at: number[] = [];
          const h: number[] = [];
          const cellsUnder = new Set<number>();
          let walked = 0;
          let hint = r.cellPath[0]!;
          for (let k = a; k < b; k++) {
            const len = haversineMeters(c[2 * k]!, c[2 * k + 1]!, c[2 * k + 2]!, c[2 * k + 3]!, R);
            const m = Math.max(1, Math.ceil(len / 250));
            for (let i = k === a ? 0 : 1; i <= m; i++) {
              const lon = c[2 * k]! + ((c[2 * k + 2]! - c[2 * k]!) * i) / m;
              const lat = c[2 * k + 1]! + ((c[2 * k + 3]! - c[2 * k + 1]!) * i) / m;
              at.push(walked + (len * i) / m);
              h.push(Math.max(0, groundElevationAt(w, lon, lat)));
              hint = findNearestCell(w.mesh, lon, lat, hint);
              cellsUnder.add(hint);
            }
            walked += len;
          }
          const L = walked;
          const hA = h[0]!;
          const hB = h[h.length - 1]!;
          for (let i = 1; i + 1 < h.length; i++) {
            const track = Math.min(hA + TUNNEL_GRADE * at[i]!, hB + TUNNEL_GRADE * (L - at[i]!));
            if (h[i]! < track - 30) {
              bad.push(`${name} route ${r.id}: ground ${h[i]!.toFixed(0)} m stands under the track ${track.toFixed(0)} m ${(at[i]! / 1000).toFixed(2)} km into tunnel [${a}, ${b}]`);
              break;
            }
          }
          let cap = Infinity;
          for (const cell of cellsUnder) {
            cap = Math.min(cap, tunnelCapMeters(w.meta.params.transportTech.railMaturity, tunneller.has(w.cells.polityId[cell]!)) * (1 + RAIL_ECONOMICS.tunnelCapTolerance));
          }
          if (L > cap + 1) bad.push(`${name} route ${r.id}: tunnel [${a}, ${b}] is ${(L / 1000).toFixed(2)} km, over its ${(cap / 1000).toFixed(2)} km cap`);
        }
      }
    }
    expect(spans, 'tunnels on the rail worlds').toBeGreaterThan(0);
    expect(bad).toEqual([]);
  }, 1_800_000);

  // Review Focus 5: a pinned rail route keeps its stored geometry; stage 2 does not lay it again.
  it('a pinned rail route keeps its coordinates exactly', () => {
    const w = structuredClone(railWorld('continents-2026'));
    const pinned = railOfW(w).find((r) => (r.tunnelSpans ?? []).length === 0 && r.coordinates.length > 8)!;
    expect(pinned).toBeDefined();
    pinned.pinned = true;
    const coords = Array.from(pinned.coordinates);
    const cells = Array.from(pinned.cellPath);
    rebuildTransportNetworks(w, 'rail');
    const kept = w.routes.find((r) => r.id === pinned.id)!;
    expect(kept).toBeDefined();
    expect(Array.from(kept.coordinates)).toEqual(coords);
    expect(Array.from(kept.cellPath)).toEqual(cells);
  }, 900_000);

  // Spec goal 1 and owner ruling: no line is required to pass a cell centre. A vertex within 500 m
  // of the centre of the cell it lies in happens by chance with probability π·0.5² km² over the mean
  // cell area (computed below per world: about 0.4% on the owner's world, 180 km² a cell); a line
  // drawn by smoothing through centres puts a large share of its vertices there.
  it('no rail route vertex is forced onto a cell centre', () => {
    let near = 0;
    let all = 0;
    const expected: string[] = [];
    for (const name of railNames) {
      const w = railWorld(name);
      const R = w.meta.planetRadiusMeters;
      const { minLon, maxLon, minLat, maxLat } = w.meta.bounds;
      const midLat = ((minLat + maxLat) / 2) * (Math.PI / 180);
      const areaKm2 = ((((maxLon - minLon) * Math.PI) / 180) * Math.cos(midLat) * R * (((maxLat - minLat) * Math.PI) / 180) * R) / 1e6;
      expected.push(`${name} ${((100 * Math.PI * 0.25) / (areaKm2 / w.mesh.cellCount)).toFixed(2)}%`);
      for (const r of railOfW(w)) {
        const c = r.coordinates;
        const n = c.length / 2;
        let hint = r.cellPath[0]!;
        for (let k = 1; k + 1 < n; k++) {
          hint = findNearestCell(w.mesh, c[2 * k]!, c[2 * k + 1]!, hint);
          all++;
          if (haversineMeters(c[2 * k]!, c[2 * k + 1]!, w.mesh.cellLon[hint]!, w.mesh.cellLat[hint]!, R) < 500) near++;
        }
      }
    }
    expect(all).toBeGreaterThan(0);
    expect(near / all, `share of interior vertices within 500 m of a cell centre (chance: ${expected.join(', ')})`).toBeLessThan(0.05);
  }, 1_800_000);
});
