import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  CITY_LINE_KIND,
  CITY_METER_SCALE,
  CITY_POLY_ROLE,
  createEmptyWorldCells,
  degToRad,
  lonLatToTileLocal,
  type RealizedSettlementGeometry,
  type River,
  type Settlement,
  type TileCoord,
  type Waterfall,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildRuralSiteBBoxIndex,
  buildSettlementBBoxIndex,
  compileCityAdjustedMacroLines,
  compileCityTileLayers,
  indexMacroLineCollection,
  SpatialQueryEngine,
} from '../src/index.js';
import { deflectPolylineToHub } from '../src/city-tile/clip-polyline-outside-convex.js';
import { classifyPointInRiver, getCityLocalRiverGuard } from '../src/city-tile/rail-river-guard.js';
import {
  CROSSING_RAILS_LINE_KIND,
  FREIGHT_TRACK_LINE_KIND,
  LEVEL_CROSSING_LINE_KIND,
  mapOntoStationAxis,
  PLATFORM_EDGE_LINE_KIND,
  RAIL_BRIDGE_DECK_LINE_KIND,
  RAIL_BRIDGE_LINE_KIND,
} from '../src/city-tile/split-at-throat.js';
import { buildSdfGlyphAtlas } from '../src/sdf-atlas.js';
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

function collectLineKinds(verts: Float32Array): Set<number> {
  const kinds = new Set<number>();
  for (let i = 9; i < verts.length; i += 10) {
    kinds.add(Math.round(verts[i]!));
  }
  return kinds;
}

function collectPolyRoles(verts: Float32Array): Set<number> {
  const roles = new Set<number>();
  for (let i = 4; i < verts.length; i += 6) {
    roles.add(Math.round(verts[i]!));
  }
  return roles;
}

/** A 5×5 grid of cells 0.08° apart around (10°E, 40°N), joined to their eight neighbours, falling 360 m west to east. */
function eastwardFallingGrid() {
  const nx = 5;
  const ny = 5;
  const cellCount = nx * ny;
  const stepDeg = 0.08;
  const cellLon = new Float32Array(cellCount);
  const cellLat = new Float32Array(cellCount);
  const elevationMeters = new Float32Array(cellCount);
  const offsets = new Uint32Array(cellCount + 1);
  const neighborIds: number[] = [];

  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const id = iy * nx + ix;
      cellLon[id] = 10.0 + (ix - 2) * stepDeg;
      cellLat[id] = 40.0 + (iy - 2) * stepDeg;
      elevationMeters[id] = 480 - ix * 90; // drops 360 m west -> east
      offsets[id] = neighborIds.length;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const jx = ix + dx;
          const jy = iy + dy;
          if (jx >= 0 && jx < nx && jy >= 0 && jy < ny) {
            neighborIds.push(jy * nx + jx);
          }
        }
      }
    }
  }
  offsets[cellCount] = neighborIds.length;
  return { cellCount, cellLon, cellLat, elevationMeters, offsets, neighborIds };
}

function makeWaterfallGridWorld(): {
  state: WorldState;
  wf: Waterfall;
  centerCell: number;
  mPerDegLon: number;
  mPerDegLat: number;
} {
  const centerLon = 10.0;
  const centerLat = 40.0;
  const { cellCount, cellLon, cellLat, elevationMeters, offsets, neighborIds } = eastwardFallingGrid();

  const meta = fixtureWorldMeta(2026);
  meta.bounds = { minLon: centerLon - 0.3, maxLon: centerLon + 0.3, minLat: centerLat - 0.3, maxLat: centerLat + 0.3 };
  const mPerDegLat = (meta.planetRadiusMeters * Math.PI) / 180;
  const mPerDegLon = mPerDegLat * Math.cos(degToRad(centerLat));

  const wf: Waterfall = {
    id: 11,
    name: 'Burbors Falls',
    riverId: 1,
    vertexIndex: 2,
    lon: centerLon,
    lat: centerLat,
    bearingRad: 0, // due east
    dropMeters: 64,
    discharge: 110,
    widthMeters: 34,
    kind: 'plunge',
    blocksNavigation: true,
  };

  const cells = createEmptyWorldCells(cellCount);
  cells.elevationMeters.set(elevationMeters);
  cells.tempMeanC.fill(14);
  cells.precipMm.fill(850);
  cells.biomeId.fill(BIOMES.indexOf('temperate-deciduous-forest'));
  cells.waterbodyId.fill(-1);

  const state = {
    meta,
    mesh: {
      cellCount,
      cellLon,
      cellLat,
      cellNeighborOffsets: offsets,
      cellNeighborIds: new Uint32Array(neighborIds),
      voronoiPolygons: [],
      cellAreaKm2: new Float32Array(cellCount).fill(45),
    },
    cells,
    landmassPolygons: [],
    waterbodies: [],
    polities: [],
    provinces: [],
    municipalities: [],
    cultures: [],
    languages: [],
    religions: [],
    tectonicPlates: [],
    settlements: [],
    rivers: [],
    routes: [],
    volcanoes: [],
    waterfalls: [wf],
    ruralSites: [],
  } as unknown as WorldState;

  return { state, wf, centerCell: 12, mPerDegLon, mPerDegLat };
}

/** Ordinary city ground: urban pad, plaza, a ward park (minZoom 10) and a styled canopy. */
function cityGroundAreas(): RealizedSettlementGeometry['groundAreas'] {
  return [
    // Normal unconditional city ground: urban-pad, plaza, normal ward park (minZoom 10), normal canopy (styleIndex defined)
    {
      id: 1,
      kind: 'urban-pad',
      wardId: 'w0',
      ring: quantRing([[-240, -240], [240, -240], [240, 240], [-240, 240]]),
      tone: 0,
      minZoom: 7,
      styleIndex: 1,
    },
    {
      id: 2,
      kind: 'plaza',
      wardId: 'w0',
      ring: quantRing([[-40, -40], [40, -40], [40, 40], [-40, 40]]),
      tone: 0,
      minZoom: 10,
      styleIndex: 1,
    },
    {
      id: 3,
      kind: 'park',
      wardId: 'w0',
      ring: quantRing([[-160, 80], [-90, 80], [-90, 140], [-160, 140]]),
      tone: 2, // Normal ward park with tone 2 still stays in city-ground because minZoom === 10
      minZoom: 10,
      styleIndex: 1,
    },
    {
      id: 4,
      kind: 'canopy-zone',
      wardId: 'w0',
      ring: quantRing([[100, 100], [130, 100], [130, 130], [100, 130]]),
      tone: 3,
      minZoom: 10,
      styleIndex: 1,
    },
  ];
}

/** Rail ground: a station platform, an embankment greenway (minZoom 9) and an unstyled trackside canopy. */
function railGroundAreas(): RealizedSettlementGeometry['groundAreas'] {
  return [
    // Rail-specific ground: station platform, rail embankment greenway (minZoom 9, tone 2), rail trackside canopy (styleIndex undefined)
    {
      id: 5,
      kind: 'platform',
      wardId: 'w0',
      ring: quantRing([[-80, -10], [80, -10], [80, 10], [-80, 10]]),
      tone: 0,
      minZoom: 7,
      styleIndex: 1,
    },
    {
      id: 6,
      kind: 'park',
      wardId: 'w0',
      ring: quantRing([[-220, -20], [-90, -20], [-90, 20], [-220, 20]]),
      tone: 2,
      minZoom: 9,
      styleIndex: 1,
    },
    {
      id: 7,
      kind: 'canopy-zone',
      wardId: 'w0',
      ring: quantRing([[-180, 22], [-165, 22], [-165, 35], [-180, 35]]),
      tone: 3,
      minZoom: 10,
    },
  ];
}

function railTownStreets(): RealizedSettlementGeometry['streets'] {
  return [
    // Normal streets
    { id: 10, tier: 'arterial', widthMeters: 10, minZoom: 7, coords: quantRing([[-200, -80], [200, -80]]) },
    { id: 11, tier: 'secondary', widthMeters: 6, minZoom: 10, coords: quantRing([[0, -180], [0, 180]]) },
    { id: 12, tier: 'bridge', widthMeters: 10, minZoom: 8, coords: quantRing([[50, -120], [50, -40]]) },
    // Station tracks, freight branch, and railway bridge deck (emitted track BEFORE deck to verify sort puts deck first!)
    { id: 20, tier: 'rail-spur', widthMeters: 3.4, minZoom: 7, coords: quantRing([[-120, 0], [120, 0]]) },
    { id: 21, tier: 'rail-spur', widthMeters: 3.4, minZoom: 7, freight: true, coords: quantRing([[60, 0], [180, 40]]) },
    { id: 22, tier: 'rail-spur', widthMeters: 6.5, minZoom: 7, freight: true, railBridge: true, coords: quantRing([[100, 13], [140, 27]]) },
    // Road overpass & level crossing over railway
    { id: 30, tier: 'arterial', widthMeters: 10, minZoom: 10, railCrossing: 'bridge', coords: quantRing([[-20, -25], [-20, 25]]) },
    { id: 31, tier: 'secondary', widthMeters: 6, minZoom: 10, railCrossing: 'level', coords: quantRing([[30, -15], [30, 15]]) },
    { id: 32, tier: 'secondary', widthMeters: 3.4, minZoom: 10, railCrossing: 'rails', coords: quantRing([[25, 0], [35, 0]]) },
  ];
}

/** A town whose one ward holds ordinary ground, streets and a building beside a station, its tracks, a freight branch, a rail bridge and road crossings. */
function railTownGeometry(): RealizedSettlementGeometry {
  return {
    version: 1,
    style: 'medieval-european',
    styleIndex: 1,
    scaleBand: 'town',
    boundsMeters: [-350, -350, 350, 350],
    wards: [
      {
        wardId: 'w0',
        name: 'Central',
        landUse: 'civic',
        wealth: 'affluent',
        density: 'dense',
        enclosureRank: 1,
        ring: quantRing([[-200, -200], [200, -200], [200, 200], [-200, 200]]),
        centroid: [0, 0],
        styleIndex: 1,
      },
    ],
    groundAreas: [...cityGroundAreas(), ...railGroundAreas()],
    waterAreas: [],
    waterLines: [],
    streets: railTownStreets(),
    walls: [],
    fortNodes: [],
    buildings: [
      {
        id: 40,
        wardId: 'w0',
        kind: 'commercial',
        ring: quantRing([[-30, -120], [30, -120], [30, -95], [-30, -95]]),
        roofTone: 1,
        heightClass: 2,
        minZoom: 10,
        styleIndex: 1,
      },
    ],
    landmarks: [],
    labels: [],
  };
}

/** A world holding only the rail town `Rens` at (`lon`, `lat`). */
function railTownWorld(lon: number, lat: number): WorldState {
  const meta = fixtureWorldMeta(2026);
  const settlement = {
    id: 1,
    name: 'Rens',
    lon,
    lat,
    boundaryPolygon: [
      [lon - 0.01, lat - 0.01],
      [lon + 0.01, lat - 0.01],
      [lon + 0.01, lat + 0.01],
      [lon - 0.01, lat + 0.01],
    ],
    institutions: [],
    realizedGeometry: railTownGeometry(),
  } as unknown as Settlement;

  return {
    meta,
    settlements: [settlement],
    ruralSites: [],
  } as unknown as WorldState;
}

function expectRailGroundSeparated(compiled: ReturnType<typeof compileCityTileLayers>): void {
  // 1. city-ground keeps urban-pad, plaza, normal ward park, normal canopy — ZERO platforms!
  const groundRoles = collectPolyRoles(compiled.polygons['city-ground'].vertices);
  expect(groundRoles.has(CITY_POLY_ROLE['urban-pad'])).toBe(true);
  expect(groundRoles.has(CITY_POLY_ROLE.plaza)).toBe(true);
  expect(groundRoles.has(CITY_POLY_ROLE.park)).toBe(true);
  expect(groundRoles.has(CITY_POLY_ROLE['canopy-zone'])).toBe(true);
  expect(groundRoles.has(CITY_POLY_ROLE.platform)).toBe(false);

  // 2. city-rail-ground receives platforms, rail greenway embankment, and trackside canopy!
  const railGroundRoles = collectPolyRoles(compiled.polygons['city-rail-ground'].vertices);
  expect(railGroundRoles.has(CITY_POLY_ROLE.platform)).toBe(true);
  expect(railGroundRoles.has(CITY_POLY_ROLE.park)).toBe(true);
  expect(railGroundRoles.has(CITY_POLY_ROLE['canopy-zone'])).toBe(true);
}

function expectRailLinesSeparated(compiled: ReturnType<typeof compileCityTileLayers>): void {
  // 3. city-streets receives ONLY non-rail streets — ZERO rail spurs, freight tracks, rail bridge decks, or platform coping!
  const streetKinds = collectLineKinds(compiled.lines['city-streets'].vertices);
  expect(streetKinds.has(CITY_LINE_KIND.arterial)).toBe(true);
  expect(streetKinds.has(CITY_LINE_KIND.secondary)).toBe(true);
  expect(streetKinds.has(CITY_LINE_KIND.bridge)).toBe(true);
  expect(streetKinds.has(CITY_LINE_KIND['rail-spur'])).toBe(false);
  expect(streetKinds.has(FREIGHT_TRACK_LINE_KIND)).toBe(false);
  expect(streetKinds.has(RAIL_BRIDGE_DECK_LINE_KIND)).toBe(false);
  expect(streetKinds.has(PLATFORM_EDGE_LINE_KIND)).toBe(false);

  // 4. city-rail-tracks receives rail spurs, freight tracks, and rail bridge decks (with deck drawn FIRST)!
  const railTrackVerts = compiled.lines['city-rail-tracks'].vertices;
  const railTrackKinds = collectLineKinds(railTrackVerts);
  expect(railTrackKinds.has(CITY_LINE_KIND['rail-spur'])).toBe(true);
  expect(railTrackKinds.has(FREIGHT_TRACK_LINE_KIND)).toBe(true);
  expect(railTrackKinds.has(RAIL_BRIDGE_DECK_LINE_KIND)).toBe(true);
  expect(Math.round(railTrackVerts[9]!)).toBe(RAIL_BRIDGE_DECK_LINE_KIND);

  // 5. city-details receives normal building outlines — ZERO rail crossings or platform coping!
  const detailKinds = collectLineKinds(compiled.lines['city-details'].vertices);
  expect(detailKinds.has(CITY_LINE_KIND['building-outline'])).toBe(true);
  expect(detailKinds.has(PLATFORM_EDGE_LINE_KIND)).toBe(false);
  expect(detailKinds.has(RAIL_BRIDGE_LINE_KIND.arterial)).toBe(false);
  expect(detailKinds.has(LEVEL_CROSSING_LINE_KIND.secondary)).toBe(false);
  expect(detailKinds.has(CROSSING_RAILS_LINE_KIND)).toBe(false);

  // 6. city-rail-details receives platform coping, rail overpass bridges, level crossings, and crossing rails!
  const railDetailKinds = collectLineKinds(compiled.lines['city-rail-details'].vertices);
  expect(railDetailKinds.has(PLATFORM_EDGE_LINE_KIND)).toBe(true);
  expect(railDetailKinds.has(RAIL_BRIDGE_LINE_KIND.arterial)).toBe(true);
  expect(railDetailKinds.has(LEVEL_CROSSING_LINE_KIND.secondary)).toBe(true);
  expect(railDetailKinds.has(CROSSING_RAILS_LINE_KIND)).toBe(true);
}

const ANCON_LON = 9.19;
const ANCON_LAT = 35.9;

/** Lon/lat of a point `xm` metres east and `ym` metres north of the centre of Ancon. */
function anconLonLat(xm: number, ym: number): [number, number] {
  const mPerDegLat = (fixtureWorldMeta(2026).planetRadiusMeters * Math.PI) / 180;
  const mPerDegLon = mPerDegLat * Math.cos(degToRad(ANCON_LAT));
  return [ANCON_LON + xm / mPerDegLon, ANCON_LAT + ym / mPerDegLat];
}

/** A 56 m wide river running north-south through Ancon along x = +20 m. */
function anconRiver(): River {
  const toLonLat = anconLonLat;
  // River flowing straight north-south along x = +20 m (width 56 m, water polygon covering x in [-8 m, +48 m]).
  // SW/West bank is x < -8 m; NE/East bank is x > +48 m.
  const riverCoords = new Float32Array([
    ...toLonLat(20, 1200),
    ...toLonLat(20, 0),
    ...toLonLat(20, -1200),
  ]);
  const riverPolyOuter = new Float32Array([
    ...toLonLat(-8, 1200),
    ...toLonLat(48, 1200),
    ...toLonLat(48, -1200),
    ...toLonLat(-8, -1200),
  ]);
  return {
    id: 77,
    name: 'Ancon River',
    sourceCellId: 0,
    mouthCellId: 1,
    mouthWaterbodyId: 0,
    discharge: 180,
    lengthKm: 120,
    coordinates: riverCoords,
    dischargeAtVertex: new Float32Array([60, 60, 60]),
    widthMetersAtVertex: new Float32Array([56, 56, 56]),
    waterPolygons: [
      {
        outerRing: riverPolyOuter,
        outerMouthBlend: new Float32Array([0, 0, 0, 0]),
        mouthTarget: 0,
        islands: [],
        islandKinds: [],
      },
    ],
  } as unknown as River;
}

function anconGeometry(): RealizedSettlementGeometry {
  // Station sits on the WEST bank near the river at hub (-35, 0), axis due north (+pi/2), throat ends a=90, b=90.
  // Rail node sits west of the hub at (-220, -20), with deflect radius 640 m, so the cosine-bell shift (+185 m east)
  // bows a west-bank south approach eastward INTO the river water polygon (x in [-8, +48]) and back onto the west bank!
  return {
    version: 1,
    style: 'medieval-european',
    styleIndex: 1,
    scaleBand: 'town',
    boundsMeters: [-350, -350, 350, 350],
    wards: [],
    groundAreas: [],
    waterAreas: [],
    waterLines: [],
    streets: [
      { id: 1, tier: 'rail-spur', widthMeters: 3.4, minZoom: 11, coords: quantRing([[-35, -90], [-35, 90]]) },
    ],
    walls: [],
    fortNodes: [],
    buildings: [],
    landmarks: [],
    labels: [],
    transitHubs: {
      roadHandOffRadiusM: 250,
      harborHubMeters: null,
      harborDeflectRadiusM: 0,
      railHubMeters: [-35, 0],
      railDeflectRadiusM: 640,
      railIsThrough: true,
      railAxisRad: Math.PI / 2, // north-south along x = -35 m (west bank!)
      railThroatEndsM: { a: 90, b: 90 },
      skyportHubMeters: null,
      skyportDeflectRadiusM: 0,
      teleportHubMeters: null,
      teleportDeflectRadiusM: 0,
    },
  };
}

function anconSettlement(): Settlement {
  const toLonLat = anconLonLat;
  const cityLon = ANCON_LON;
  const cityLat = ANCON_LAT;
  return {
    id: 501,
    name: 'Ancon',
    lon: cityLon,
    lat: cityLat,
    boundaryPolygon: [
      toLonLat(-300, -300),
      toLonLat(300, -300),
      toLonLat(300, 300),
      toLonLat(-300, 300),
    ],
    institutions: [{ id: 'st-1', kind: 'rail-station', scale: 'regional', localizedLabel: 'Ancon Station' }],
    realizedGeometry: anconGeometry(),
  } as unknown as Settlement;
}

/**
 * Ancon, its river, and two rail routes: a south approach kept to the west bank, and a north
 * departure that crosses to the east bank.
 */
function anconScene() {
  const toLonLat = anconLonLat;
  const meta = fixtureWorldMeta(2026);
  const settlement = anconSettlement();
  const river = anconRiver();
  // South approach (route 101, 500 -> 501) runs strictly on the WEST bank (x <= -32 m) into the rail node (-220, -20).
  // North departure (route 102, 501 -> 502) leaves the rail node (-220, -20) and genuinely crosses the river to the EAST bank (+260, +950).
  const southCoordsLonLat: Array<[number, number]> = [
    toLonLat(-55, -950),
    toLonLat(-38, -560),
    toLonLat(-34, -360),
    toLonLat(-90, -180),
    toLonLat(-220, -20),
  ];
  const northCoordsLonLat: Array<[number, number]> = [
    toLonLat(-220, -20),
    toLonLat(-60, 180),
    toLonLat(120, 480),
    toLonLat(260, 950),
  ];
  const railRoute = (id: number, from: number, coords: Array<[number, number]>) => ({
    id,
    fromSettlementId: from,
    toSettlementId: from + 1,
    medium: 'rail',
    coordinates: new Float32Array(coords.flatMap((p) => p)),
  });
  const southRoute = railRoute(101, 500, southCoordsLonLat);
  const northRoute = railRoute(102, 501, northCoordsLonLat);
  const state = {
    meta,
    settlements: [settlement],
    rivers: [river],
    routes: [southRoute, northRoute],
    railServices: [],
  } as unknown as WorldState;

  const railGeoJson: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: [
      {
        id: 101,
        type: 'Feature',
        properties: { category: 1, scalarB: 0 },
        geometry: { type: 'LineString', coordinates: southCoordsLonLat },
      },
      {
        id: 102,
        type: 'Feature',
        properties: { category: 1, scalarB: 0 },
        geometry: { type: 'LineString', coordinates: northCoordsLonLat },
      },
    ],
  };
  return { state, settlement, southCoordsLonLat, railGeoJson };
}

interface AnconTileFrame {
  coord: ReturnType<typeof lonLatToTileCoord>;
  originX: number;
  originY: number;
  scale: number;
  guard: ReturnType<typeof getCityLocalRiverGuard>;
}

/** How many vertices of the south approach the unguarded hub warp bends into the river south of the station. */
function unguardedSouthWetCount(southCoordsLonLat: Array<[number, number]>, f: AnconTileFrame): number {
  const { coord, originX, originY, scale, guard } = f;
  const toLonLat = anconLonLat;
  const rawTilePts = southCoordsLonLat.map(([lo, la]) => lonLatToTileLocal(lo, la, coord, 4096));
  const [nodeTx, nodeTy] = lonLatToTileLocal(...toLonLat(-220, -20), coord, 4096);
  const hx = originX + -35 * scale;
  const hy = originY;
  const sx = hx - nodeTx;
  const sy = hy - nodeTy;
  const bellR = Math.max(640 * scale, 2.5 * Math.hypot(sx, sy));
  const unguardedBent = deflectPolylineToHub(rawTilePts, nodeTx, nodeTy, sx, sy, bellR, 12 * scale);
  const throat = {
    cx: nodeTx,
    cy: nodeTy,
    sx,
    sy,
    bellR,
    hx,
    hy,
    ux: 0,
    uy: -1,
    la: 90 * scale,
    lb: 90 * scale,
    lead: 60 * scale,
    bend: 320 * scale,
    reach: 470 * scale,
    between: 'cut' as const,
  };
  const unguardedAxis = unguardedBent.map((p) => mapOntoStationAxis(throat, p[0], p[1]));
  let unguardedSouthWet = 0;
  for (const [tx, ty] of unguardedAxis) {
    const xm = (tx - originX) / scale;
    const ym = (originY - ty) / scale;
    if (ym < -95 && classifyPointInRiver(guard, xm, ym, 4).inWater) unguardedSouthWet++;
  }
  return unguardedSouthWet;
}

/** Where the guarded rail lines run: south-approach vertices (and those in water), and which banks the north leg reaches. */
function guardedRailBanks(outFeats: NonNullable<ReturnType<typeof compileCityAdjustedMacroLines>>, f: AnconTileFrame) {
  const { originX, originY, scale, guard } = f;
  let guardedSouthPts = 0;
  let guardedSouthWet = 0;
  let northHasWestSide = false;
  let northHasEastSide = false;
  for (const feat of outFeats) {
    for (const run of feat.geometry as Array<Array<[number, number]>>) {
      for (const [tx, ty] of run) {
        const xm = (tx - originX) / scale;
        const ym = (originY - ty) / scale;
        if (ym < -95 && ym > -900) {
          guardedSouthPts++;
          if (classifyPointInRiver(guard, xm, ym, 4).inWater) guardedSouthWet++;
        }
        if (ym >= 88) {
          if (xm < -10) northHasWestSide = true;
          if (xm > 55) northHasEastSide = true;
        }
      }
    }
  }
  return { guardedSouthPts, guardedSouthWet, northHasWestSide, northHasEastSide };
}

describe('Wave 5B invariants: rail layer gating, continuous inspector elevation, and river deflection guard', () => {
  it('separates city rail ground, tracks, and details into dedicated Rail-toggle-gated tile layers with zero leak', () => {
    const lon = 5.9;
    const lat = 37.72;
    const state = railTownWorld(lon, lat);
    const coord = lonLatToTileCoord(lon, lat, 14);
    const compiled = compileCityTileLayers(
      state,
      coord,
      buildSettlementBBoxIndex(state),
      buildSdfGlyphAtlas('A'),
      undefined,
      buildRuralSiteBBoxIndex(state),
    );
    expectRailGroundSeparated(compiled);
    expectRailLinesSeparated(compiled);
  });

  it('SpatialQueryEngine.queryFeaturesAt returns continuous monotonically dropping elevation across a waterfall inside one Voronoi cell', () => {
    const { state, wf, centerCell, mPerDegLon } = makeWaterfallGridWorld();
    const engine = new SpatialQueryEngine(state);

    // Prime cache once, then probe every 50 m across [-900 m, +900 m] strictly inside the single center Voronoi cell.
    engine.queryFeaturesAt(wf.lon, wf.lat, 14);
    const t0 = performance.now();
    const samples: Array<{ s: number; elev: number; cellId: number }> = [];
    for (let s = -900; s <= 900; s += 50) {
      const lon = wf.lon + s / mPerDegLon;
      const hit = engine.queryFeaturesAt(lon, wf.lat, 14);
      samples.push({ s, elev: hit.elevationMeters, cellId: hit.cellId });
    }
    const elapsedMs = performance.now() - t0;

    // Every probe sits inside the exact same Voronoi cell (cell spacing ~6.8 km, +-900 m is well inside!).
    expect(samples.every((x) => x.cellId === centerCell)).toBe(true);
    // Monotonically downhill everywhere (zero flat integer Voronoi step and zero dipole bump!).
    for (let i = 1; i < samples.length; i++) {
      expect(
        samples[i]!.elev,
        `s=${samples[i]!.s}m (${samples[i]!.elev.toFixed(2)}) > s=${samples[i - 1]!.s}m (${samples[i - 1]!.elev.toFixed(2)})`,
      ).toBeLessThanOrEqual(samples[i - 1]!.elev + 0.05);
    }
    // Distinct continuous cliff drop across +-200 m (old discrete Voronoi returned identical 300 m everywhere!).
    const up200 = samples.find((x) => x.s === -200)!;
    const dn200 = samples.find((x) => x.s === 200)!;
    expect(up200.elev - dn200.elev).toBeGreaterThan(15);

    // Pure-incision check: elevation with waterfall never exceeds elevation without waterfall (zero upstream dipole mound!).
    const engineNoWf = new SpatialQueryEngine({ ...state, waterfalls: [] });
    for (const sample of samples) {
      const lon = wf.lon + sample.s / mPerDegLon;
      const baseHit = engineNoWf.queryFeaturesAt(lon, wf.lat, 14);
      expect(sample.elev - baseHit.elevationMeters, `positive bump at s=${sample.s}m`).toBeLessThanOrEqual(0.01);
    }

    // Sub-millisecond per query (37 queries well under 50 ms).
    expect(elapsedMs).toBeLessThan(50);
  });

  it('guards same-bank rail deflection from looping into river water (Ancon class) while preserving opposite-bank crossings', () => {
    const { state, settlement, southCoordsLonLat, railGeoJson } = anconScene();
    const coord = lonLatToTileCoord(ANCON_LON, ANCON_LAT, 13);
    const [originX, originY] = lonLatToTileLocal(ANCON_LON, ANCON_LAT, coord, 4096);
    const planetR = state.meta.planetRadiusMeters;
    const scale = (4096 * 2 ** coord.z) / (2 * Math.PI * planetR * Math.cos(degToRad(ANCON_LAT)));
    const guard = getCityLocalRiverGuard(state, settlement.id, ANCON_LON, ANCON_LAT, 1200);
    const frame: AnconTileFrame = { coord, originX, originY, scale, guard };

    // First prove the unguarded warp WOULD bow the south west-bank approach INTO the river water polygon!
    expect(unguardedSouthWetCount(southCoordsLonLat, frame)).toBeGreaterThan(0);

    // Now run compileCityAdjustedMacroLines (guarded!) and verify:
    // 1. ZERO vertices on the same-bank southern approach (y < -95 m) intrude into river water!
    // 2. The opposite-bank northern leg (y > +95 m, crossing from west bank to east bank) STILL crosses the river cleanly!
    const indexed = indexMacroLineCollection(railGeoJson);
    const bboxIdx = buildSettlementBBoxIndex(state);
    const outFeats = compileCityAdjustedMacroLines('rails', indexed, coord, state, bboxIdx);
    expect(outFeats).not.toBeNull();
    expect(outFeats!.length).toBeGreaterThan(0);

    const { guardedSouthPts, guardedSouthWet, northHasWestSide, northHasEastSide } = guardedRailBanks(outFeats!, frame);
    expect(guardedSouthPts).toBeGreaterThan(5);
    expect(guardedSouthWet).toBe(0);
    expect(northHasWestSide).toBe(true);
    expect(northHasEastSide).toBe(true);
  });
});
