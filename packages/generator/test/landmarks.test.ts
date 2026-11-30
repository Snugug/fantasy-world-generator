import { describe, expect, it } from 'vitest';
import { CITY_METER_SCALE } from '@fantasy-maps/core';
import { LANDMARK_STREET_MARGIN_M, landmarkPartRing, polygonSegmentDistance } from '../src/city/landmarks.js';
import { OWNER_WORLD, RAIL_WORLDS, railWorld, sharedSettlementGeometry } from './helpers/rail-worlds.js';

// Owner 2026-11-25: a landmark never stands on a street (Yanovgorskol's Tavern stood on the station
// approach). Every landmark's parts keep clear of every street at ground level by half its width
// plus a footway (LANDMARK_STREET_MARGIN_M), in every town. A town square (plaza) is open ground the
// streets run into; the station building's forecourt is where its approach and the streets cut at
// it end, so it is only kept off them, not a footway from them.

type P = [number, number];

function decode(buf: Int16Array): P[] {
  const out: P[] = [];
  for (let i = 0; i + 1 < buf.length; i += 2) out.push([buf[i]! / CITY_METER_SCALE, buf[i + 1]! / CITY_METER_SCALE]);
  return out;
}

describe('landmarks stand off the streets', () => {
  it('no landmark part lies on a street or within a footway of one, in any town of the rail worlds', () => {
    const bad: string[] = [];
    let checked = 0;
    // Quantised to CITY_METER_SCALE on both sides.
    const tol = 2 / CITY_METER_SCALE;
    for (const name of Object.keys(RAIL_WORLDS)) {
      const world = railWorld(name);
      const stationIds = new Set<number>();
      for (const r of world.routes) if (r.medium === 'rail') stationIds.add(r.fromSettlementId).add(r.toSettlementId);
      const towns = name === OWNER_WORLD ? world.settlements : world.settlements.filter((s) => stationIds.has(s.id));
      for (const s of towns) {
        const geom = sharedSettlementGeometry(world, s);
        const streets = geom.streets
          .filter((st) => st.tier !== 'rail-spur' && st.tier !== 'subterranean')
          .map((st) => {
            const pts = decode(st.coords);
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const [px, py] of pts) {
              if (px < minX) minX = px;
              if (py < minY) minY = py;
              if (px > maxX) maxX = px;
              if (py > maxY) maxY = py;
            }
            return { tier: st.tier, pts, half: st.widthMeters / 2, minX, minY, maxX, maxY };
          });
        for (const lm of geom.landmarks) {
          if (lm.kind === 'plaza') continue;
          checked++;
          const margin = lm.kind === 'rail-station' ? 0 : LANDMARK_STREET_MARGIN_M;
          const [x0, y0, x1, y1] = lm.boundsMeters;
          const nearbyStreets = streets.filter((st) => {
            const reach = st.half + margin - tol;
            return st.maxX >= x0 - reach && st.minX <= x1 + reach && st.maxY >= y0 - reach && st.minY <= y1 + reach;
          });
          if (nearbyStreets.length === 0) continue;
          for (const part of lm.parts) {
            const ring = landmarkPartRing(part);
            for (const st of nearbyStreets) {
              const reach = st.half + margin - tol;
              for (let i = 0; i + 1 < st.pts.length; i++) {
                const a = st.pts[i]!;
                const b = st.pts[i + 1]!;
                if (Math.max(a[0], b[0]) < x0 - reach || Math.min(a[0], b[0]) > x1 + reach) continue;
                if (Math.max(a[1], b[1]) < y0 - reach || Math.min(a[1], b[1]) > y1 + reach) continue;
                const d = polygonSegmentDistance(ring, a[0], a[1], b[0], b[1]);
                if (d < reach) bad.push(`${name} ${s.name}: ${lm.kind} ${(d - st.half).toFixed(1)} m from a ${st.tier} street's edge`);
              }
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect([...new Set(bad)]).toEqual([]);
  });
});
