import type { WorldState } from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import { OWNER_WORLD, railWorld } from '../../generator/test/helpers/rail-worlds.js';
import { buildWorldGeoJsonSources, SpatialQueryEngine } from '../src/index.js';

// Owner, 2026-11-25: passenger and goods services are separate train lines over the same track,
// and goods trains are drawn apart from passenger ones. The worlds' services are all passenger
// until service levels give them kinds; here every third one carries goods.

function withGoods(world: WorldState): WorldState {
  return { ...world, railServices: (world.railServices ?? []).map((sv) => ({ ...sv, kind: sv.id % 3 === 0 ? 'goods' : 'passenger' })) };
}

type Line = GeoJSON.Feature<GeoJSON.LineString>;
const sourcesOf = (w: WorldState) => buildWorldGeoJsonSources(w) as unknown as Record<string, GeoJSON.FeatureCollection<GeoJSON.LineString>>;

describe('goods train services', () => {
  const baseWorld = railWorld(OWNER_WORLD);
  const world = withGoods(baseWorld);
  const sources = sourcesOf(world);
  const services = sources['rail-services']!.features as Line[];
  const goodsIds = new Set(world.railServices!.filter((sv) => sv.kind === 'goods').map((sv) => sv.id));

  it('are tagged as goods, and passenger services are not', () => {
    expect(services.some((f) => goodsIds.has(Number(f.id)))).toBe(true);
    for (const f of services) {
      const goods = goodsIds.has(Number(f.id));
      expect(f.properties?.goods === 1).toBe(goods);
      // An express (owner, 2026-11-25) is a passenger service drawn as its own class, category 10.
      const express = world.railServices!.find((sv) => sv.id === Number(f.id))?.pattern === 'express';
      expect(f.properties?.category).toBe(goods ? 9 : express ? 10 : 8);
      expect(f.properties?.express === 1).toBe(!goods && express);
    }
  });

  it('lie on the rail track', () => {
    const track = (sources['rails']!.features as Line[]).map((f) => f.geometry.coordinates);
    const onTrack = (p: GeoJSON.Position): boolean =>
      track.some((run) => {
        for (let i = 0; i + 1 < run.length; i++) {
          const [ax, ay] = run[i]!;
          const [bx, by] = run[i + 1]!;
          const l = (bx! - ax!) ** 2 + (by! - ay!) ** 2;
          const u = l > 0 ? Math.max(0, Math.min(1, ((p[0]! - ax!) * (bx! - ax!) + (p[1]! - ay!) * (by! - ay!)) / l)) : 0;
          if (Math.hypot(p[0]! - ax! - u * (bx! - ax!), p[1]! - ay! - u * (by! - ay!)) < 1e-7) return true;
        }
        return false;
      });
    const off = services.filter((f) => f.properties?.goods === 1 && !f.geometry.coordinates.every(onTrack)).map((f) => f.id);
    expect(off).toEqual([]);
  });

  it('never change the colours of the passenger services', () => {
    const passengerOnly = { ...world, railServices: world.railServices!.filter((sv) => !goodsIds.has(sv.id)) };
    const colours = (fs: Line[]) => new Map(fs.filter((f) => !goodsIds.has(Number(f.id))).map((f) => [f.id, f.properties?.scalarA]));
    expect(colours(services)).toEqual(colours(sourcesOf(passengerOnly)['rail-services']!.features as Line[]));
  });

  it('make a railway that only goods trains use read as a goods line when inspected', () => {
    // Inspected halfway along a stretch of track that trains run over.
    const route = world.routes.find((r) => r.medium === 'rail' && r.coordinates.length >= 8 && world.railServices!.some((sv) => sv.routeIds.includes(r.id)))!;
    const i = Math.floor(route.coordinates.length / 4) * 2;
    const lon = (route.coordinates[i]! + route.coordinates[i + 2]!) / 2;
    const lat = (route.coordinates[i + 1]! + route.coordinates[i + 3]!) / 2;
    const kinds = (w: WorldState) => {
      const hit = new SpatialQueryEngine(w).queryFeaturesAt(lon, lat, 10);
      return hit.route?.id === route.id ? hit.routeServiceKinds : 'missed';
    };
    const allGoods = { ...world, railServices: world.railServices!.map((sv) => ({ ...sv, kind: 'goods' as const })) };
    expect(kinds(allGoods)).toEqual(['goods']);
    // In the real world passenger trains run over this stretch (goods trains may too): not a goods-only line.
    expect(kinds(baseWorld)).toContain('passenger');
  });
});
