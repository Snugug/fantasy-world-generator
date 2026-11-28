import {
  dequantizeCityMeters,
  localMetersToLonLat,
  lonLatToTileXY,
  pointInQuantizedPolygon,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld, synthesizeSettlementGeometry } from '@fantasy-maps/generator';
import { SpatialQueryEngine, TilePipeline, type CompiledTilePayload } from '../../src/index.js';

// One small world, its largest city and one tile pipeline are built once and shared: generating
// the world and indexing it take a few seconds. Rail stays on here, because the last tests are
// about roads and rail lines arriving at a city.
let shared: { world: WorldState; city: Settlement; geometry: RealizedSettlementGeometry; pipeline: TilePipeline } | undefined;
const payloads = new Map<number, CompiledTilePayload>();

// City streets and buildings are made the first time a city is needed, then kept on the settlement.
export const resolveGeometry = (state: WorldState, settlement: Settlement): RealizedSettlementGeometry =>
  (settlement.realizedGeometry ??= synthesizeSettlementGeometry(state, settlement));

export function fixture() {
  if (!shared) {
    const world = generateWorld({ worldSeed: 73, targetCellCount: 1800, polityCount: 5, settlementCount: 28 });
    const pipeline = new TilePipeline(world, undefined, resolveGeometry);
    const candidates = [...world.settlements]
      .sort((a, b) => b.population - a.population)
      .filter((s) => {
        const g = resolveGeometry(world, s);
        return g.landmarks.length > 0 && g.buildings.length > 0 && g.wards.length > 0;
      });
    // Prefer a city whose zoom-8 tile has no details and zoom-20 centre tile contains ground,
    // buildings, details, and labels (not an empty plaza or waterfront corner).
    const city =
      candidates.find((s) => {
        const z8 = pipeline.getTile(lonLatToTileXY(s.lon, s.lat, 8)).payload;
        if (z8.lines['city-details']!.vertices.length > 0) return false;
        const z20 = pipeline.getTile(lonLatToTileXY(s.lon, s.lat, 20)).payload;
        return (
          z20.polygons['city-ground']!.vertices.length > 0 &&
          z20.polygons['city-buildings']!.vertices.length > 0 &&
          z20.lines['city-streets']!.vertices.length > 0 &&
          z20.lines['city-details']!.vertices.length > 0 &&
          z20.symbols['city-micro-labels']!.vertices.length > 0
        );
      }) ?? candidates[0]!;
    shared = { world, city, geometry: resolveGeometry(world, city), pipeline };
  }
  return shared;
}

/** The tile over the city centre at this zoom. */
export function cityTile(zoom: number): CompiledTilePayload {
  let payload = payloads.get(zoom);
  if (!payload) {
    const { city, pipeline } = fixture();
    payload = pipeline.getTile(lonLatToTileXY(city.lon, city.lat, zoom)).payload;
    payloads.set(zoom, payload);
  }
  return payload;
}

export const median = (samples: number[]) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;

/** A point (metres from the city centre) inside one of these shapes and inside none of `avoid`. */
export function pointInside<T extends { ring: Int16Array; holes?: Int16Array[] }>(
  shapes: readonly T[],
  avoid: ReadonlyArray<{ ring: Int16Array; holes?: Int16Array[] }> = [],
): { shape: T; x: number; y: number } {
  for (const shape of shapes) {
    const corners = shape.ring.length / 2;
    let x = 0;
    let y = 0;
    for (let i = 0; i < corners; i++) {
      x += dequantizeCityMeters(shape.ring[i * 2]!) / corners;
      y += dequantizeCityMeters(shape.ring[i * 2 + 1]!) / corners;
    }
    const inShape = pointInQuantizedPolygon(x, y, shape.ring, shape.holes);
    if (inShape && !avoid.some((other) => pointInQuantizedPolygon(x, y, other.ring, other.holes))) return { shape, x, y };
  }
  throw new Error('no shape has its middle inside itself and clear of the shapes to avoid');
}

/** Metres from the city centre to lon/lat. */
export const lonLat = (x: number, y: number) => {
  const { world, city } = fixture();
  return localMetersToLonLat(city.lon, city.lat, x, y, world.meta.planetRadiusMeters);
};
/** A query engine over the shared world. */
export const engine = () => new SpatialQueryEngine(fixture().world, resolveGeometry);
/** Every part of the city's landmarks, with its landmark. */
export const landmarkParts = () => fixture().geometry.landmarks.flatMap((lm) => lm.parts.map((part) => ({ ...part, landmark: lm })));
