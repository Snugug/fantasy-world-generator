import { describe, expect, it } from 'vitest';
import {
  CITY_METER_SCALE,
  degToRad,
  lonLatToTileLocal,
  railStretchCapacities,
  type RealizedSettlementGeometry,
  type River,
  type Route,
  type Settlement,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildSettlementBBoxIndex,
  compileCityAdjustedMacroLines,
  indexMacroLineCollection,
} from '../src/index.js';
import { classifyPointInOceanOrLake, classifyPointInPolyList } from '../src/city-tile/city-local-water-index.js';
import { deflectPolylineToHub } from '../src/city-tile/clip-polyline-outside-convex.js';
import { classifyPointInRiver, getCityLocalRiverGuard } from '../src/city-tile/rail-river-guard.js';
import {
  classifySegmentCrossesRiverWater,
  RAIL_BRIDGE_SCALAR_B,
} from '../src/city-tile/tag-warped-rail-bridges.js';
import { PASSING_LOOP_SCALAR_B, type Point2D } from '../src/world-geojson/group-rings-into-polygons.js';
import type { WorldGeoJsonSourcesLandSeaRiverRoutes } from '../src/world-geojson/land-sea-river-routes.js';
import { worldGeoJsonSourcesRailServiceFeatures } from '../src/world-geojson/rail-service-features.js';
import { fixtureWorldMeta } from '../../core/test/fixtures/world-meta.js';

function lonLatToTileCoord(lon: number, lat: number, z: number): TileCoord {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = degToRad(lat);
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return { z, x, y };
}

function quantRing(pts: ReadonlyArray<[number, number]>): Int16Array {
  const out = new Int16Array(pts.length * 2);
  for (let i = 0; i < pts.length; i++) {
    out[i * 2] = Math.round(pts[i]![0] * CITY_METER_SCALE);
    out[i * 2 + 1] = Math.round(pts[i]![1] * CITY_METER_SCALE);
  }
  return out;
}

function makeLocalProjection(cityLon: number, cityLat: number, planetR: number) {
  const mPerDegLat = (planetR * Math.PI) / 180;
  const mPerDegLon = mPerDegLat * Math.cos(degToRad(cityLat));
  const toLonLat = (xm: number, ym: number): [number, number] => [
    cityLon + xm / mPerDegLon,
    cityLat + ym / mPerDegLat,
  ];
  return { mPerDegLat, mPerDegLon, toLonLat };
}

/** Pinsk: a coastal city with a harbour quay, a civic plaza and a station whose hub sits at (-140, 120) m. */
function pinskGeometry(): RealizedSettlementGeometry {
  return {
    version: 1,
    style: 'medieval-european',
    styleIndex: 1,
    scaleBand: 'city',
    boundsMeters: [-400, -400, 400, 400],
    wards: [],
    groundAreas: [
      // Civic plaza centered at (-80, -220), away from the station hub at (-140, 120).
      {
        id: 1,
        kind: 'plaza',
        wardId: 'w0',
        ring: quantRing([[-130, -270], [-30, -270], [-30, -170], [-130, -170]]),
        tone: 0,
        minZoom: 10,
        styleIndex: 1,
      },
    ],
    waterAreas: [
      // Harbor pier / quay along the eastern waterfront x in [-5, +55], y in [-140, -20].
      {
        id: 2,
        kind: 'quay',
        ring: quantRing([[-5, -140], [55, -140], [55, -20], [-5, -20]]),
        minZoom: 10,
      },
    ],
    waterLines: [],
    streets: [
      { id: 1, tier: 'rail-spur', widthMeters: 3.4, minZoom: 11, coords: quantRing([[-140, 30], [-140, 210]]) },
    ],
    walls: [],
    fortNodes: [],
    buildings: [],
    landmarks: [],
    labels: [],
    transitHubs: {
      roadHandOffRadiusM: 280,
      harborHubMeters: [25, -80],
      harborDeflectRadiusM: 400,
      railHubMeters: [-140, 120],
      railDeflectRadiusM: 900,
      railIsThrough: true,
      railAxisRad: Math.PI / 2,
      railThroatEndsM: { a: 90, b: 90 },
      skyportHubMeters: null,
      skyportDeflectRadiusM: 0,
      teleportHubMeters: null,
      teleportDeflectRadiusM: 0,
    },
  };
}

/**
 * Pinsk on a coast (open ocean east of x = +30 m) beside an inland lake, with no rivers, and one
 * rail route from the south to a macro rail node west of the station.
 */
function pinskWorld(meta: WorldState['meta'], toLonLat: (xm: number, ym: number) => [number, number], railCoords: Array<[number, number]>) {
  const cityLon = 14.2;
  const cityLat = 41.5;
  // Coastal landmass covers x in [-4000, +30], y in [-4000, +4000]; open ocean is x > +30 m!
  const landmassRing: Array<[number, number]> = [
    toLonLat(-4000, -4000),
    toLonLat(30, -4000),
    toLonLat(30, 4000),
    toLonLat(-4000, 4000),
    toLonLat(-4000, -4000),
  ];
  // Inland freshwater lake sits on the west side: x in [-520, -260], y in [-900, -420].
  const lakeRing: Array<[number, number]> = [
    toLonLat(-520, -900),
    toLonLat(-260, -900),
    toLonLat(-260, -420),
    toLonLat(-520, -420),
    toLonLat(-520, -900),
  ];
  const settlement = {
    id: 701,
    name: 'Pinsk',
    lon: cityLon,
    lat: cityLat,
    boundaryPolygon: [toLonLat(-350, -350), toLonLat(350, -350), toLonLat(350, 350), toLonLat(-350, 350)],
    institutions: [{ id: 'st-701', kind: 'rail-station', scale: 'regional', localizedLabel: 'Pinsk Station' }],
    realizedGeometry: pinskGeometry(),
  } as unknown as Settlement;
  const state = {
    meta,
    settlements: [settlement],
    rivers: [], // ZERO rivers — guard MUST still be active for ocean/lake/quay/plaza!
    landmassPolygons: [landmassRing],
    waterbodies: [
      { id: 0, kind: 'ocean', surfaceElevationMeters: 0, polygonRings: [] },
      { id: 1, kind: 'freshwater-lake', surfaceElevationMeters: 12, polygonRings: [lakeRing] },
    ],
    routes: [
      {
        id: 901,
        fromSettlementId: 700,
        toSettlementId: 701,
        medium: 'rail',
        coordinates: new Float32Array(railCoords.flatMap((p) => p)),
      },
    ],
    railServices: [],
  } as unknown as WorldState;
  return { state, settlement };
}

interface CityTileFrame {
  originX: number;
  originY: number;
  scale: number;
  guard: ReturnType<typeof getCityLocalRiverGuard>;
}

/** Every vertex of `features` stays out of ocean, lakes, quays and plazas; returns how many were checked. */
function expectRunsClearOfWaterAndPlazas(features: NonNullable<ReturnType<typeof compileCityAdjustedMacroLines>>, f: CityTileFrame): number {
  const { originX, originY, scale, guard } = f;
  let checked = 0;
  for (const feat of features) {
    for (const run of feat.geometry as Array<Array<[number, number]>>) {
      for (const [tx, ty] of run) {
        const xm = (tx - originX) / scale;
        const ym = (originY - ty) / scale;
        checked++;
        expect(classifyPointInOceanOrLake(guard.water, xm, ym, 7.5), `ocean/lake hit at (${xm.toFixed(1)}, ${ym.toFixed(1)})`).toBe(false);
        expect(classifyPointInPolyList(guard.water.quayPolys, xm, ym, 3.5), `quay hit at (${xm.toFixed(1)}, ${ym.toFixed(1)})`).toBe(false);
        expect(classifyPointInPolyList(guard.water.plazaPolys, xm, ym, 5.5), `plaza hit at (${xm.toFixed(1)}, ${ym.toFixed(1)})`).toBe(false);
      }
    }
  }
  return checked;
}

/** How many vertices of the Pinsk approach the unguarded hub warp pushes into ocean or lake water. */
function pinskUnguardedWaterHits(railCoords: Array<[number, number]>, coord: TileCoord, toLonLat: (xm: number, ym: number) => [number, number], f: CityTileFrame): number {
  const { originX, originY, scale, guard } = f;
  const rawTilePts = railCoords.map(([lo, la]) => lonLatToTileLocal(lo, la, coord, 4096));
  const [nodeTx, nodeTy] = lonLatToTileLocal(...toLonLat(-460, 100), coord, 4096);
  const hx = originX + -140 * scale;
  const hy = originY - 120 * scale;
  const sx = hx - nodeTx;
  const sy = hy - nodeTy;
  const bellR = Math.max(900 * scale, 2.5 * Math.hypot(sx, sy));
  const unguarded = deflectPolylineToHub(rawTilePts, nodeTx, nodeTy, sx, sy, bellR, 12 * scale);
  let unguardedOceanHits = 0;
  for (const [tx, ty] of unguarded) {
    const xm = (tx - originX) / scale;
    const ym = (originY - ty) / scale;
    if (classifyPointInOceanOrLake(guard.water, xm, ym, 0)) unguardedOceanHits++;
  }
  return unguardedOceanHits;
}

/** The 71 m wide Bech river, meandering roughly north-south near x = 0..+80 m. */
function bechRiver(toLonLat: (xm: number, ym: number) => [number, number]): River {
  const riverCenter: Array<[number, number]> = [
    [15, 1400],
    [60, 600],
    [20, 120],
    [75, -240],
    [30, -680],
    [15, -1400],
  ];
  const halfW = 35.5; // 71 m total channel width
  const leftEdge = riverCenter.map(([x, y]) => toLonLat(x - halfW, y));
  const rightEdge = [...riverCenter].reverse().map(([x, y]) => toLonLat(x + halfW, y));
  return {
    id: 88,
    name: 'Bech River',
    sourceCellId: 0,
    mouthCellId: 1,
    mouthWaterbodyId: 0,
    discharge: 220,
    lengthKm: 180,
    coordinates: new Float32Array(riverCenter.flatMap(([x, y]) => toLonLat(x, y))),
    dischargeAtVertex: new Float32Array(riverCenter.length).fill(110),
    widthMetersAtVertex: new Float32Array(riverCenter.length).fill(71),
    waterPolygons: [
      {
        outerRing: new Float32Array([...leftEdge, ...rightEdge].flatMap((p) => p)),
        outerMouthBlend: new Float32Array(riverCenter.length * 2),
        mouthTarget: 0,
        islands: [],
        islandKinds: [],
      },
    ],
  } as unknown as River;
}

function bechGeometry(): RealizedSettlementGeometry {
  // Station hub sits on the WEST bank at (-50, 0). Macro rail node sits further west at (-370, -20),
  // giving a massive +320 m eastward bell shift — FAR wider than the 71 m river!
  return {
    version: 1,
    style: 'medieval-european',
    styleIndex: 1,
    scaleBand: 'town',
    boundsMeters: [-400, -400, 400, 400],
    wards: [],
    groundAreas: [],
    waterAreas: [],
    waterLines: [],
    streets: [{ id: 1, tier: 'rail-spur', widthMeters: 3.4, minZoom: 11, coords: quantRing([[-50, -90], [-50, 90]]) }],
    walls: [],
    fortNodes: [],
    buildings: [],
    landmarks: [],
    labels: [],
    transitHubs: {
      roadHandOffRadiusM: 250,
      harborHubMeters: null,
      harborDeflectRadiusM: 0,
      railHubMeters: [-50, 0],
      railDeflectRadiusM: 920,
      railIsThrough: true,
      railAxisRad: Math.PI / 2,
      railThroatEndsM: { a: 90, b: 90 },
      skyportHubMeters: null,
      skyportDeflectRadiusM: 0,
      teleportHubMeters: null,
      teleportDeflectRadiusM: 0,
    },
  };
}

/** Bech on the west bank of its river, with a same-bank west approach (1001) and a river crossing (1002). */
function bechWorld(meta: WorldState['meta'], toLonLat: (xm: number, ym: number) => [number, number], sameBankWestCoords: Array<[number, number]>, crossRiverCoords: Array<[number, number]>) {
  const cityLon = 7.4;
  const cityLat = 44.1;
  const river = bechRiver(toLonLat);
  const settlement = {
    id: 702,
    name: 'Bech',
    lon: cityLon,
    lat: cityLat,
    boundaryPolygon: [toLonLat(-350, -350), toLonLat(350, -350), toLonLat(350, 350), toLonLat(-350, 350)],
    institutions: [{ id: 'st-702', kind: 'rail-station', scale: 'regional', localizedLabel: 'Bech Station' }],
    realizedGeometry: bechGeometry(),
  } as unknown as Settlement;
  const state = {
    meta,
    settlements: [settlement],
    rivers: [river],
    routes: [
      { id: 1001, fromSettlementId: 700, toSettlementId: 702, medium: 'rail', coordinates: new Float32Array(sameBankWestCoords.flatMap((p) => p)) },
      { id: 1002, fromSettlementId: 702, toSettlementId: 703, medium: 'rail', coordinates: new Float32Array(crossRiverCoords.flatMap((p) => p)) },
    ],
    railServices: [],
  } as unknown as WorldState;
  return { state, settlement };
}

/** How many vertices of the west approach the unguarded hub warp throws onto the dry east bank. */
function bechUnguardedFarBankJumps(sameBankWestCoords: Array<[number, number]>, coord: TileCoord, toLonLat: (xm: number, ym: number) => [number, number], f: CityTileFrame): number {
  const { originX, originY, scale, guard } = f;
  const rawTilePts = sameBankWestCoords.map(([lo, la]) => lonLatToTileLocal(lo, la, coord, 4096));
  const [nodeTx, nodeTy] = lonLatToTileLocal(...toLonLat(-370, -20), coord, 4096);
  const hx = originX + -50 * scale;
  const hy = originY;
  const sx = hx - nodeTx;
  const sy = hy - nodeTy;
  const bellR = Math.max(920 * scale, 2.5 * Math.hypot(sx, sy));
  const unguarded = deflectPolylineToHub(rawTilePts, nodeTx, nodeTy, sx, sy, bellR, 12 * scale);
  let jumpedToFarDryBank = 0;
  for (const [tx, ty] of unguarded) {
    const xm = (tx - originX) / scale;
    const ym = (originY - ty) / scale;
    if (ym < -120 && xm > 120 && !classifyPointInRiver(guard, xm, ym, 0).inWater) jumpedToFarDryBank++;
  }
  return jumpedToFarDryBank;
}

/** Every vertex of the west approach south of the station stays west of the river and dry; returns how many were checked. */
function expectStaysOnWestBank(westFeats: NonNullable<ReturnType<typeof compileCityAdjustedMacroLines>>, f: CityTileFrame): number {
  const { originX, originY, scale, guard } = f;
  let westChecked = 0;
  for (const feat of westFeats) {
    expect(Number(feat.tags?.scalarB ?? 0)).toBe(0);
    for (const run of feat.geometry as Array<Array<[number, number]>>) {
      for (const [tx, ty] of run) {
        const xm = (tx - originX) / scale;
        const ym = (originY - ty) / scale;
        if (ym < -95) {
          westChecked++;
          expect(xm, `Bech opposite-bank jump at y=${ym.toFixed(0)}m: x=${xm.toFixed(1)}m`).toBeLessThan(40);
          expect(classifyPointInRiver(guard, xm, ym, 7.5).inWater).toBe(false);
        }
      }
    }
  }
  return westChecked;
}

/** The crossing route has plain runs and one bridge deck whose dry abutments meet the plain runs exactly. */
function expectBridgeDeckAbutsPlainRuns(crossFeats: NonNullable<ReturnType<typeof compileCityAdjustedMacroLines>>, f: CityTileFrame): void {
  const { originX, originY, scale, guard } = f;
  const plainCross = crossFeats.filter((f) => Number(f.tags?.scalarB ?? 0) === 0);
  const bridgeCross = crossFeats.filter((f) => Number(f.tags?.scalarB ?? 0) === RAIL_BRIDGE_SCALAR_B);
  expect(plainCross.length).toBeGreaterThan(0);
  expect(bridgeCross.length).toBe(1);
  const bridgeRun = (bridgeCross[0]!.geometry as Array<Array<[number, number]>>)[0]!;
  expect(bridgeRun.length).toBeGreaterThanOrEqual(2);
  // Both bridge endpoints sit on dry land (the +6 m abutments)!
  for (const end of [bridgeRun[0]!, bridgeRun[bridgeRun.length - 1]!]) {
    const xm = (end[0] - originX) / scale;
    const ym = (originY - end[1]) / scale;
    expect(classifyPointInRiver(guard, xm, ym, 0).inWater).toBe(false);
  }
  // Bridge endpoints meet the plain runs with 0.0 px continuity!
  const plainRuns = plainCross.flatMap((f) => f.geometry as Array<Array<[number, number]>>);
  for (const end of [bridgeRun[0]!, bridgeRun[bridgeRun.length - 1]!]) {
    const minGap = Math.min(
      ...plainRuns.flatMap((r) => [
        Math.hypot(r[0]![0] - end[0], r[0]![1] - end[1]),
        Math.hypot(r[r.length - 1]![0] - end[0], r[r.length - 1]![1] - end[1]),
      ]),
    );
    expect(minGap).toBeLessThan(1e-3);
  }
}

/** Towns A and B at the ends of rail route 42 (`coords`), served by one passenger line, with the given bridge spans. */
function twoTownRailWorld(meta: WorldState['meta'], coords: Float32Array, bridgeSpans: Array<[number, number]>): WorldState {
  const nPts = coords.length / 2;
  const baseRoute = {
    id: 42,
    fromSettlementId: 1,
    toSettlementId: 2,
    medium: 'rail',
    surface: 'rail',
    traffic: { trade: 50, administrative: 10 },
    coordinates: coords,
    tunnelSpans: [],
    sharedSpans: [],
    bridgeSpans: [] as Array<[number, number]>,
  } as unknown as Route;

  return {
    meta,
    settlements: [
      { id: 1, name: 'A', lon: coords[0], lat: coords[1], population: 8000, institutions: [] },
      { id: 2, name: 'B', lon: coords[(nPts - 1) * 2], lat: coords[(nPts - 1) * 2 + 1], population: 8000, institutions: [] },
    ],
    routes: [{ ...baseRoute, bridgeSpans }],
    railServices: [
      {
        id: 1,
        name: 'Line 1',
        kind: 'passenger',
        stationIds: [1, 2],
        routeIds: [42],
        trainsPerDay: 14,
        express: false,
        shortWorkings: [],
      },
    ],
  } as unknown as WorldState;
}

describe('Wave 6C-TS rail guard, post-warp bridge tagging, and passing-loop bridge exclusion', () => {
  it('blocks ocean, lake, harbor-quay, and civic-plaza rail bows (Pinsk/Romassina class) even with zero rivers', () => {
    const cityLon = 14.2;
    const cityLat = 41.5;
    const meta = fixtureWorldMeta(601);
    const planetR = meta.planetRadiusMeters;
    const { toLonLat } = makeLocalProjection(cityLon, cityLat, planetR);
    // Rail approaches from the south strictly OUTSIDE the plaza (x <= -160 m) and east of the lake (x >= -240 m),
    // heading to a macro rail node west of the hub at (-460, 100). The +320 m eastward bell shift
    // bows the southern approach straight through the civic plaza, through the harbor quay, and out into open ocean!
    const railCoords: Array<[number, number]> = [
      toLonLat(-180, -1100),
      toLonLat(-165, -680),
      toLonLat(-165, -360),
      toLonLat(-165, -210),
      toLonLat(-165, -80),
      toLonLat(-460, 100),
    ];

    const { state, settlement } = pinskWorld(meta, toLonLat, railCoords);

    const coord = lonLatToTileCoord(cityLon, cityLat, 13);
    const [originX, originY] = lonLatToTileLocal(cityLon, cityLat, coord, 4096);
    const scale = (4096 * 2 ** coord.z) / (2 * Math.PI * planetR * Math.cos(degToRad(cityLat)));
    const guard = getCityLocalRiverGuard(state, settlement.id, cityLon, cityLat, 1400, settlement.realizedGeometry!);
    expect(guard.isEmpty).toBe(false);
    expect(guard.hasRivers).toBe(false);
    expect(guard.water.hasLocalOcean).toBe(true);
    expect(guard.water.lakePolys.length).toBe(1);
    expect(guard.water.quayPolys.length).toBe(1);
    expect(guard.water.plazaPolys.length).toBe(1);

    // Prove unguarded deflection WOULD push points into ocean / quay / plaza!
    expect(pinskUnguardedWaterHits(railCoords, coord, toLonLat, { originX, originY, scale, guard })).toBeGreaterThan(0);

    // Run guarded compilation for BOTH `rails` and `rail-services`.
    const railGeoJson: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          id: 901,
          type: 'Feature',
          properties: { category: 5, scalarB: 0, route: 901 },
          geometry: { type: 'LineString', coordinates: railCoords },
        },
      ],
    };
    const indexed = indexMacroLineCollection(railGeoJson);
    const bboxIdx = buildSettlementBBoxIndex(state);
    const compiledRails = compileCityAdjustedMacroLines('rails', indexed, coord, state, bboxIdx)!;
    const compiledServices = compileCityAdjustedMacroLines('rail-services', indexed, coord, state, bboxIdx)!;
    expect(compiledRails.length).toBeGreaterThan(0);
    expect(compiledServices.length).toBeGreaterThan(0);

    for (const features of [compiledRails, compiledServices]) {
      expect(expectRunsClearOfWaterAndPlazas(features, { originX, originY, scale, guard })).toBeGreaterThan(10);
    }

    // Exact 0.0 px co-location between rails and rail-services on every vertex outside the station throat.
    const railRun = (compiledRails[0]!.geometry as Array<Array<[number, number]>>)[0]!;
    const svcRun = (compiledServices[0]!.geometry as Array<Array<[number, number]>>)[0]!;
    expect(svcRun.slice(0, railRun.length)).toEqual(railRun);
  });

  it('prevents Bech-class opposite-bank chord jumps across a 71 m curving river meander while tagging genuine crossings as scalarB = 5 bridges', () => {
    const cityLon = 7.4;
    const cityLat = 44.1;
    const meta = fixtureWorldMeta(602);
    const planetR = meta.planetRadiusMeters;
    const { toLonLat } = makeLocalProjection(cityLon, cityLat, planetR);

    // Route 1001: same-bank WEST approach that gets shifted +320 m east by the cosine bell
    // (unguarded vertices jump COMPLETELY OVER the 71 m river onto the EAST dry bank x > +120 m!).
    const sameBankWestCoords: Array<[number, number]> = [
      toLonLat(-90, -1150),
      toLonLat(-45, -620),
      toLonLat(-30, -240),
      toLonLat(-120, -120),
      toLonLat(-370, -20),
    ];
    // Route 1002: genuine opposite-bank crossing from the WEST rail node across the river to the EAST bank (+360, +520).
    const crossRiverCoords: Array<[number, number]> = [
      toLonLat(-370, -20),
      toLonLat(-70, 200),
      toLonLat(220, 420),
      toLonLat(360, 620),
    ];

    const { state, settlement } = bechWorld(meta, toLonLat, sameBankWestCoords, crossRiverCoords);

    const coord = lonLatToTileCoord(cityLon, cityLat, 13);
    const [originX, originY] = lonLatToTileLocal(cityLon, cityLat, coord, 4096);
    const scale = (4096 * 2 ** coord.z) / (2 * Math.PI * planetR * Math.cos(degToRad(cityLat)));
    const guard = getCityLocalRiverGuard(state, settlement.id, cityLon, cityLat, 1300, settlement.realizedGeometry!);
    const frame: CityTileFrame = { originX, originY, scale, guard };

    // Confirm classifySegmentCrossesRiverWater reports a ~71 m wet span across the river at y = 260 m.
    const crossCheck = classifySegmentCrossesRiverWater(guard, -120, 260, 180, 260);
    expect(crossCheck.crosses).toBe(true);
    expect(crossCheck.wetLengthM).toBeGreaterThan(60);

    // Prove UNGUARDED deflection WOULD jump completely onto the far EAST bank (x > +120 m, dry)!
    expect(bechUnguardedFarBankJumps(sameBankWestCoords, coord, toLonLat, frame)).toBeGreaterThan(0);

    // Run guarded compilation (with un-tagged scalarB = 0 macro features).
    const railGeoJson: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        { id: 1001, type: 'Feature', properties: { category: 5, scalarB: 0 }, geometry: { type: 'LineString', coordinates: sameBankWestCoords } },
        { id: 1002, type: 'Feature', properties: { category: 5, scalarB: 0 }, geometry: { type: 'LineString', coordinates: crossRiverCoords } },
      ],
    };
    const indexed = indexMacroLineCollection(railGeoJson);
    const bboxIdx = buildSettlementBBoxIndex(state);
    const outFeats = compileCityAdjustedMacroLines('rails', indexed, coord, state, bboxIdx)!;

    // 1. Same-bank west route (1001): ZERO vertices jump to the east bank or enter river water!
    const westFeats = outFeats.filter((f) => f.id === 1001);
    expect(westFeats.length).toBeGreaterThan(0);
    expect(expectStaysOnWestBank(westFeats, frame)).toBeGreaterThan(5);

    // 2. Genuine opposite-bank crossing route (1002): emits BOTH scalarB = 0 plain runs AND scalarB = 5 bridge deck
    //    with dry-land abutments on both banks and 0.0 px endpoint continuity!
    const crossFeats = outFeats.filter((f) => f.id === 1002);
    expectBridgeDeckAbutsPlainRuns(crossFeats, frame);
  });

  it('excludes passing loops from rail river bridgeSpans (even short spans)', () => {
    const meta = fixtureWorldMeta(603);
    const planetR = meta.planetRadiusMeters;
    const { toLonLat } = makeLocalProjection(10, 40, planetR);

    // 18 km straight east-west rail line with dense 30 m vertices (600 segments) so a 30 m bridge span can sit right on a holding loop.
    const nPts = 601;
    const coords = new Float32Array(nPts * 2);
    for (let i = 0; i < nPts; i++) {
      const [lo, la] = toLonLat(i * 30, 0);
      coords[i * 2] = lo;
      coords[i * 2 + 1] = la;
    }

    const makeState = (bridgeSpans: Array<[number, number]>): WorldState => twoTownRailWorld(meta, coords, bridgeSpans);

    const stateNoBridge = makeState([]);
    const caps = railStretchCapacities(stateNoBridge);
    const cap = caps.get(42);
    expect(cap).toBeDefined();
    expect(cap!.holdingAlongM.length).toBeGreaterThan(0);

    const quantPt = (p: Point2D): string => `${Math.round(p[0] * 1e5)}:${Math.round(p[1] * 1e5)}`;
    const landPart = {
      landSeaRiverRoutes: [],
      meta,
      quantPt,
      routeFeatures: [],
      seenLandSegments: new Set<string>(),
      seenSeaSegments: new Set<string>(),
    } as unknown as WorldGeoJsonSourcesLandSeaRiverRoutes;

    const withoutBridge = worldGeoJsonSourcesRailServiceFeatures({ state: stateNoBridge }, landPart);
    const loopsWithout = withoutBridge.railFeatures.filter((f) => f.properties?.scalarB === PASSING_LOOP_SCALAR_B);
    expect(loopsWithout.length).toBeGreaterThan(0);

    // Place a short 30 m bridge span (1 segment!) directly on every holding-loop center!
    const bridgeSpans: Array<[number, number]> = cap!.holdingAlongM.map((sM) => {
      const seg = Math.max(0, Math.min(nPts - 2, Math.floor(sM / 30)));
      return [seg, seg + 1];
    });
    const withBridge = worldGeoJsonSourcesRailServiceFeatures({ state: makeState(bridgeSpans) }, landPart);
    const loopsWith = withBridge.railFeatures.filter((f) => f.properties?.scalarB === PASSING_LOOP_SCALAR_B);
    expect(loopsWith.length).toBe(0);
  });
});
