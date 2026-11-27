import { haversineMeters, type WorldState } from '@fantasy-maps/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { groundProfileOfPiece } from '../src/rail-ground.js';
import { groundElevationAt } from '../src/terrain-ground.js';
import { railWorld } from './helpers/rail-worlds.js';

const EARTHWORKS = 30;
const TUNNEL_GRADE = 0.024;

interface Piece {
  lon0: number;
  lat0: number;
  lon1: number;
  lat1: number;
}

let world: WorldState;
let R: number;

/** The test's own 1 km sampling of the ground along a piece (ground clamped to >= 0). */
function sample(p: Piece): { h: number[]; length: number; step: number } {
  const length = haversineMeters(p.lon0, p.lat0, p.lon1, p.lat1, R);
  const n = Math.ceil(length / 1000);
  const h: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    h.push(Math.max(0, groundElevationAt(world, p.lon0 + (p.lon1 - p.lon0) * t, p.lat0 + (p.lat1 - p.lat0) * t)));
  }
  return { h, length, step: length / n };
}

/** Candidate pieces of a given length in a fixed fan of directions from cell centres. */
function candidates(lengthKm: number, every: number): Piece[] {
  const { cellLon, cellLat } = world.mesh;
  const out: Piece[] = [];
  const dLat = lengthKm / 111;
  for (let c = 0; c < cellLon.length; c += every) {
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const lon0 = cellLon[c]!;
      const lat0 = cellLat[c]!;
      out.push({
        lon0,
        lat0,
        lon1: lon0 + (Math.cos(a) * dLat) / Math.cos((lat0 * Math.PI) / 180),
        lat1: lat0 + Math.sin(a) * dLat,
      });
    }
  }
  return out;
}

const opts = { earthworksMeters: EARTHWORKS, tunnelGrade: TUNNEL_GRADE };
const profile = (p: Piece) => groundProfileOfPiece(world, p.lon0, p.lat0, p.lon1, p.lat1, opts);

describe('ground profile of a piece of line', () => {
  beforeAll(() => {
    world = railWorld('continents-2026');
    R = world.meta.planetRadiusMeters;
  });

  it("a piece's climb is the sum of the ground's rises and falls along it", () => {
    const p = candidates(20, 97).find((c) => {
      const { h } = sample(c);
      return Math.max(...h) - Math.min(...h) > 100;
    })!;
    const { h } = sample(p);
    let climb = 0;
    for (let i = 1; i < h.length; i++) climb += Math.abs(h[i]! - h[i - 1]!);
    expect(profile(p).climbMeters).toBeCloseTo(climb, 0);
  });

  it('the highest point is the highest ground sampled along the piece', () => {
    const p = candidates(20, 97).find((c) => Math.max(...sample(c).h) > 200)!;
    expect(profile(p).highestMeters).toBeCloseTo(Math.max(...sample(p).h), 3);
  });

  it('ground that never rises above the line the approaches can reach needs no tunnel', () => {
    const p = candidates(20, 31).find((c) => {
      const { h, step } = sample(c);
      if (Math.max(...h) < 5) return false;
      const last = h.length - 1;
      return h.every((v, i) => v <= Math.min(h[0]! + TUNNEL_GRADE * i * step, h[last]! + TUNNEL_GRADE * (last - i) * step));
    })!;
    expect(p).toBeDefined();
    expect(profile(p).tunnelMeters).toBe(0);
  });

  it('a hump between two level ends is tunnelled only where the ground stands above the approaches', () => {
    const isHump = (c: Piece) => {
      const { h, step } = sample(c);
      const last = h.length - 1;
      const ends = Math.max(h[0]!, h[last]!);
      if (Math.abs(h[0]! - h[last]!) >= 20 || Math.max(...h) <= ends + 300) return false;
      let under = 0;
      let above = 0;
      for (let i = 0; i <= last; i++) {
        if (h[i]! > ends) above++;
        const track = Math.min(h[0]! + TUNNEL_GRADE * i * step, h[last]! + TUNNEL_GRADE * (last - i) * step);
        if (h[i]! > track) under++;
      }
      return under > 0 && under < above;
    };
    const p = (candidates(30, 13).find(isHump) ?? candidates(30, 3).find(isHump) ?? candidates(45, 5).find(isHump))!;
    expect(p).toBeDefined();
    const { h, step } = sample(p);
    const higherEnd = Math.max(h[0]!, h[h.length - 1]!);
    const aboveHigherEnd = h.filter((v) => v > higherEnd).length * step;
    const tunnel = profile(p).tunnelMeters;
    const last = h.length - 1;
    let under = 0;
    for (let i = 0; i <= last; i++) {
      const track = Math.min(h[0]! + TUNNEL_GRADE * i * step, h[last]! + TUNNEL_GRADE * (last - i) * step);
      if (h[i]! > track) under++;
    }
    expect(tunnel).toBeGreaterThan(0);
    expect(tunnel).toBeLessThan(aboveHigherEnd);
    expect(tunnel).toBeCloseTo(under * step, 3);
  });

  it('sustained grade is the steepest rise or fall over 2 to 30 km, less the earthworks at both ends', () => {
    const p = candidates(20, 97).reduce((best, c) => {
      const r = (x: Piece) => Math.max(...sample(x).h) - Math.min(...sample(x).h);
      return r(c) > r(best) ? c : best;
    });
    const { h, step } = sample(p);
    let expected = 0;
    for (let i = 0; i < h.length; i++) {
      for (let j = i + 1; j < h.length; j++) {
        const run = (j - i) * step;
        if (run < 2000 || run > 30000) continue;
        expected = Math.max(expected, (Math.abs(h[j]! - h[i]!) - 2 * EARTHWORKS) / run);
      }
    }
    expect(expected).toBeGreaterThan(0.005);
    expect(profile(p).sustainedGrade).toBeCloseTo(expected, 6);
  });

  it('a flat piece has no sustained grade, the earthworks swallow its rise', () => {
    const p = candidates(20, 31).find((c) => {
      const { h } = sample(c);
      return Math.max(...h) > 5 && Math.max(...h) - Math.min(...h) < 2 * EARTHWORKS;
    })!;
    expect(p).toBeDefined();
    expect(profile(p).sustainedGrade).toBe(0);
  });

  it('a piece shorter than 2 km has no sustained grade', () => {
    const p = candidates(1.5, 97).find((c) => Math.max(...sample(c).h) > 50)!;
    expect(profile(p).sustainedGrade).toBe(0);
  });
});
