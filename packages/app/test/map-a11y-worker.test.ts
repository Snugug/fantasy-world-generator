import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  EARTH_RADIUS_METERS,
  localMetersToLonLat,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import {
  computePolityGeoSummaries,
  computeRingsAreaKm2,
  computeTerritoryGeographySummaries,
  extractCellsBoundaryRings,
  extractCityA11yDetails,
  extractNaturalLandmarks,
} from '../src/lib/map-a11y/worker-helpers.js';

describe('map-a11y worker helpers', () => {
  it('computes polity geographic bounds and anchor from land cells with capital fallback', () => {
    const state = {
      meta: { bounds: { minLon: -10, minLat: 30, maxLon: 10, maxLat: 50 } },
      polities: [
        { id: 1, name: 'Valtoria', capitalSettlementId: 101 },
        { id: 2, name: 'Isles', capitalSettlementId: 102 },
      ],
      settlements: [
        { id: 101, name: 'Valenhold', lon: 2, lat: 41 },
        { id: 102, name: 'Saltport', lon: -5, lat: 36 },
      ],
      mesh: {
        cellCount: 4,
        cellLon: new Float32Array([0, 4, 2, 8]),
        cellLat: new Float32Array([40, 44, 42, 48]),
      },
      cells: {
        elevationMeters: new Float32Array([100, 120, 150, -50]),
        polityId: new Uint16Array([1, 1, 1, 1]),
      },
    } as unknown as WorldState;

    const geo = computePolityGeoSummaries(state);
    expect(geo[1]).toBeDefined();
    expect(geo[1]!.bounds).toEqual({ minLon: 0, minLat: 40, maxLon: 4, maxLat: 44 });
    expect(geo[1]!.anchorLon).toBeCloseTo(2, 4);
    expect(geo[1]!.anchorLat).toBeCloseTo(42, 4);

    // Polity 2 has no land cells in mock -> falls back to capital coordinates
    expect(geo[2]).toBeDefined();
    expect(geo[2]!.anchorLon).toBe(-5);
    expect(geo[2]!.anchorLat).toBe(36);
    expect(geo[2]!.bounds.minLon).toBeLessThan(-5);
    expect(geo[2]!.bounds.maxLon).toBeGreaterThan(-5);
  });

  it('extracts street-level wards and landmarks with geographic coordinates', () => {
    const settlement = {
      id: 7,
      name: 'Highbridge',
      lon: 10.0,
      lat: 45.0,
    } as unknown as Settlement;

    const geom = {
      wards: [
        {
          wardId: 'w-1',
          name: 'Market Quarter',
          landUse: 'commercial',
          centroid: [250, -120] as [number, number],
          // A 100 m square with a corner on the town's centre (rings are in quarter metres).
          ring: new Int16Array([0, 0, 400, 0, 400, 400, 0, 400]),
        },
      ],
      landmarks: [
        {
          id: 1,
          institutionId: 'inst-1',
          wardId: 'w-1',
          kind: 'palace',
          localizedLabel: 'Sun Palace',
          scale: 'monumental',
          centroid: [-180, 300] as [number, number],
        },
      ],
    } as unknown as RealizedSettlementGeometry;

    const details = extractCityA11yDetails(settlement, geom, EARTH_RADIUS_METERS);
    expect(details.wards).toHaveLength(1);
    expect(details.wards[0]!.name).toBe('Market Quarter');
    const [expectedWardLon, expectedWardLat] = localMetersToLonLat(
      10,
      45,
      250,
      -120,
      EARTH_RADIUS_METERS,
    );
    expect(details.wards[0]!.lon).toBeCloseTo(expectedWardLon, 6);
    expect(details.wards[0]!.lat).toBeCloseTo(expectedWardLat, 6);
    // The ward's boundary, for its outline on the map: each corner where the map draws it.
    const outline = details.wards[0]!.outline;
    expect(outline).toHaveLength(8);
    expect(outline[0]).toBeCloseTo(10, 6);
    expect(outline[1]).toBeCloseTo(45, 6);
    const [cornerLon, cornerLat] = localMetersToLonLat(10, 45, 100, 100, EARTH_RADIUS_METERS);
    expect(outline[4]).toBeCloseTo(cornerLon, 6);
    expect(outline[5]).toBeCloseTo(cornerLat, 6);

    expect(details.landmarks).toHaveLength(1);
    expect(details.landmarks[0]!.localizedLabel).toBe('Sun Palace');
    const [expectedLmLon, expectedLmLat] = localMetersToLonLat(
      10,
      45,
      -180,
      300,
      EARTH_RADIUS_METERS,
    );
    expect(details.landmarks[0]!.lon).toBeCloseTo(expectedLmLon, 6);
    expect(details.landmarks[0]!.lat).toBeCloseTo(expectedLmLat, 6);
  });

  it('extracts merged and smoothed boundary rings including interior holes', () => {
    // Build a 3x3 regular quad grid of cells (16 vertices at coords 0..3 x 0..3)
    const vertexLon = new Float32Array(16);
    const vertexLat = new Float32Array(16);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const vid = r * 4 + c;
        vertexLon[vid] = c;
        vertexLat[vid] = r;
      }
    }
    const cellVertexIds = new Uint32Array(9 * 4);
    const cellVertexOffsets = new Uint32Array(10);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const cid = r * 3 + c;
        const off = cid * 4;
        cellVertexOffsets[cid] = off;
        const v00 = r * 4 + c;
        cellVertexIds[off] = v00;
        cellVertexIds[off + 1] = v00 + 1;
        cellVertexIds[off + 2] = v00 + 5;
        cellVertexIds[off + 3] = v00 + 4;
      }
    }
    cellVertexOffsets[9] = 36;
    const mesh = { cellVertexOffsets, cellVertexIds, vertexLon, vertexLat };

    // 2 adjacent horizontal cells [0, 1] -> interior shared edge cancels -> single 2x1 boundary (6 edges -> 12 Chaikin pts = 24 floats)
    const merged = extractCellsBoundaryRings(mesh, [0, 1]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toHaveLength(24);

    // 3x3 donut omitting center cell 4 -> outer loop + interior hole loop
    const donut = extractCellsBoundaryRings(mesh, [0, 1, 2, 3, 5, 6, 7, 8]);
    expect(donut).toHaveLength(2);
  });

  it('attaches area outlines and bounds to lakes and forests while keeping peaks as points', () => {
    // 3x3 quad grid of 9 cells (16 vertices):
    // Cells 0,1 = Lake (waterbodyId=7); Cells 2,3,5,6,7 = Temperate Deciduous Forest; Cell 8 = 2200m Peak (all polity 1)
    const vertexLon = new Float32Array(16);
    const vertexLat = new Float32Array(16);
    const cellLon = new Float32Array(9);
    const cellLat = new Float32Array(9);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const vid = r * 4 + c;
        vertexLon[vid] = c;
        vertexLat[vid] = r;
      }
    }
    const cellVertexIds = new Uint32Array(9 * 4);
    const cellVertexOffsets = new Uint32Array(10);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const cid = r * 3 + c;
        const off = cid * 4;
        cellVertexOffsets[cid] = off;
        const v00 = r * 4 + c;
        cellVertexIds[off] = v00;
        cellVertexIds[off + 1] = v00 + 1;
        cellVertexIds[off + 2] = v00 + 5;
        cellVertexIds[off + 3] = v00 + 4;
        cellLon[cid] = c + 0.5;
        cellLat[cid] = r + 0.5;
      }
    }
    cellVertexOffsets[9] = 36;

    // 4-neighbor adjacency for 3x3 grid
    const nbOffsets = new Uint32Array(10);
    const nbIds: number[] = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const cid = r * 3 + c;
        nbOffsets[cid] = nbIds.length;
        if (r > 0) nbIds.push((r - 1) * 3 + c);
        if (r < 2) nbIds.push((r + 1) * 3 + c);
        if (c > 0) nbIds.push(r * 3 + (c - 1));
        if (c < 2) nbIds.push(r * 3 + (c + 1));
      }
    }
    nbOffsets[9] = nbIds.length;

    const forestBiomeId = BIOMES.indexOf('temperate-deciduous-forest');
    const grassBiomeId = BIOMES.indexOf('temperate-grassland');
    const state = {
      meta: {
        worldSeed: 123,
        planetRadiusMeters: EARTH_RADIUS_METERS,
        bounds: { minLon: 0, minLat: 0, maxLon: 3, maxLat: 3 },
      },
      cultures: [{ id: 1, name: 'Sylvans', namebaseId: 'nb1' }],
      namebases: [{ id: 'nb1', name: 'Test', minLength: 4, maxLength: 7, d: '', repeatableLetters: 'lrs', words: ['sylva', 'grove', 'meren', 'tarn'] }],
      religions: [{ id: 1, name: 'Green Way', form: 'communion' }],
      volcanoes: [],
      waterbodies: [{ id: 7, kind: 'freshwater-lake', polygonRings: [] }],
      mesh: {
        cellCount: 9,
        cellLon,
        cellLat,
        cellVertexOffsets,
        cellVertexIds,
        vertexLon,
        vertexLat,
        cellNeighborOffsets: nbOffsets,
        cellNeighborIds: new Uint32Array(nbIds),
      },
      cells: {
        elevationMeters: new Float32Array([50, 50, 120, 130, 100, 140, 150, 160, 2200]),
        waterbodyId: new Int32Array([7, 7, -1, -1, -1, -1, -1, -1, -1]),
        biomeId: new Uint8Array([
          forestBiomeId,
          forestBiomeId,
          grassBiomeId,
          forestBiomeId,
          forestBiomeId,
          forestBiomeId,
          forestBiomeId,
          forestBiomeId,
          grassBiomeId,
        ]),
        polityId: new Uint16Array([0, 0, 1, 1, 1, 1, 1, 1, 1]),
        provinceId: new Uint16Array(9).fill(1),
        municipalityId: new Uint16Array(9).fill(1),
        religionId: new Uint16Array(9).fill(1),
        cultureId: new Uint16Array(9).fill(1),
      },
    } as unknown as WorldState;

    const { naturalLandmarks, lakeOutlines } = extractNaturalLandmarks(state);
    expect(lakeOutlines[7]).toBeDefined();
    expect(lakeOutlines[7]!.length).toBeGreaterThanOrEqual(1);

    const lake = naturalLandmarks.find((n) => n.kind === 'lake');
    const forest = naturalLandmarks.find((n) => n.kind === 'forest');
    const peak = naturalLandmarks.find((n) => n.kind === 'peak');
    expect(lake?.outlines?.length).toBeGreaterThanOrEqual(1);
    expect(lake?.bounds).toBeDefined();
    expect(forest?.outlines?.length).toBeGreaterThanOrEqual(1);
    expect(forest?.bounds).toBeDefined();
    expect(peak).toBeDefined();
    expect(peak?.outlines).toBeUndefined();
  });

  it('subdivides large contiguous forests into realistic tracts and names unclaimed peaks, forests, and lakes', () => {
    const rows = 6;
    const cols = 6;
    const cellCount = rows * cols;
    const stepDeg = 0.45; // ~50 km x 50 km -> ~2,500 km^2 per cell (~90,000 km^2 total)
    const vertexLon = new Float32Array((rows + 1) * (cols + 1));
    const vertexLat = new Float32Array((rows + 1) * (cols + 1));
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const vid = r * (cols + 1) + c;
        vertexLon[vid] = c * stepDeg;
        vertexLat[vid] = r * stepDeg;
      }
    }
    const cellLon = new Float32Array(cellCount);
    const cellLat = new Float32Array(cellCount);
    const cellVertexIds = new Uint32Array(cellCount * 4);
    const cellVertexOffsets = new Uint32Array(cellCount + 1);
    const nbOffsets = new Uint32Array(cellCount + 1);
    const nbIds: number[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cid = r * cols + c;
        const off = cid * 4;
        cellVertexOffsets[cid] = off;
        const v00 = r * (cols + 1) + c;
        cellVertexIds[off] = v00;
        cellVertexIds[off + 1] = v00 + 1;
        cellVertexIds[off + 2] = v00 + (cols + 1) + 1;
        cellVertexIds[off + 3] = v00 + (cols + 1);
        cellLon[cid] = (c + 0.5) * stepDeg;
        cellLat[cid] = (r + 0.5) * stepDeg;

        nbOffsets[cid] = nbIds.length;
        if (r > 0) nbIds.push((r - 1) * cols + c);
        if (r < rows - 1) nbIds.push((r + 1) * cols + c);
        if (c > 0) nbIds.push(r * cols + (c - 1));
        if (c < cols - 1) nbIds.push(r * cols + (c + 1));
      }
    }
    cellVertexOffsets[cellCount] = cellCount * 4;
    nbOffsets[cellCount] = nbIds.length;

    const forestBiomeId = BIOMES.indexOf('temperate-deciduous-forest');
    const grassBiomeId = BIOMES.indexOf('temperate-grassland');
    const biomeId = new Uint8Array(cellCount).fill(forestBiomeId);
    const elevationMeters = new Float32Array(cellCount).fill(180);
    const waterbodyId = new Int32Array(cellCount).fill(-1);
    const polityId = new Uint16Array(cellCount).fill(1);

    // Unclaimed lake in cell 0 surrounded by unclaimed shore cells (1 and cols)
    waterbodyId[0] = 9;
    elevationMeters[0] = 60;
    polityId[0] = 0;
    polityId[1] = 0;
    polityId[cols] = 0;
    biomeId[0] = grassBiomeId;

    // Unclaimed alpine peak in bottom-right corner (cell 35)
    elevationMeters[cellCount - 1] = 2450;
    polityId[cellCount - 1] = 0;
    biomeId[cellCount - 1] = grassBiomeId;

    // Unclaimed wilderness forest tract along row 5 cols 0..3 (cells 30..33)
    for (let c = 0; c <= 3; c++) polityId[5 * cols + c] = 0;

    const state = {
      meta: {
        worldSeed: 777,
        planetRadiusMeters: EARTH_RADIUS_METERS,
        bounds: { minLon: 0, minLat: 0, maxLon: cols * stepDeg, maxLat: rows * stepDeg },
      },
      cultures: [{ id: 1, name: 'Sylvans', namebaseId: 'nb1' }],
      namebases: [{ id: 'nb1', name: 'Test', minLength: 4, maxLength: 7, d: '', repeatableLetters: 'lrs', words: ['eldar', 'thorn', 'meren', 'bram'] }],
      religions: [],
      rivers: [
        {
          id: 4,
          name: 'Silverwash',
          coordinates: new Float32Array([0, 1.35, 2.7, 1.35]),
          dischargeAtVertex: new Float32Array([120, 260]),
          mouthWaterbodyId: 9,
        },
      ],
      volcanoes: [],
      waterbodies: [{ id: 9, kind: 'freshwater-lake', polygonRings: [] }],
      mesh: {
        cellCount,
        cellLon,
        cellLat,
        cellVertexOffsets,
        cellVertexIds,
        vertexLon,
        vertexLat,
        cellNeighborOffsets: nbOffsets,
        cellNeighborIds: new Uint32Array(nbIds),
      },
      cells: {
        elevationMeters,
        waterbodyId,
        biomeId,
        polityId,
        provinceId: new Uint16Array(cellCount).fill(1),
        municipalityId: new Uint16Array(cellCount).fill(1),
        religionId: new Uint16Array(cellCount).fill(0),
        cultureId: new Uint16Array(cellCount).fill(1),
      },
    } as unknown as WorldState;

    const { naturalLandmarks, lakeNames } = extractNaturalLandmarks(state);
    const forests = naturalLandmarks.filter((n) => n.kind === 'forest');
    const peaks = naturalLandmarks.filter((n) => n.kind === 'peak');
    const lakes = naturalLandmarks.filter((n) => n.kind === 'lake');

    expect(forests.length).toBeGreaterThanOrEqual(4);
    for (const f of forests) {
      expect(f.areaKm2).toBeGreaterThan(1000);
      expect(f.areaKm2).toBeLessThan(25000);
      expect(f.outlines?.length).toBeGreaterThanOrEqual(1);
      expect(f.bounds).toBeDefined();
    }
    expect(forests.some((f) => f.polityId === 0)).toBe(true);
    expect(peaks).toHaveLength(1);
    expect(peaks[0]!.polityId).toBe(0);
    expect(peaks[0]!.name.length).toBeGreaterThan(2);
    expect(lakes).toHaveLength(1);
    expect(lakes[0]!.polityId).toBe(0);
    expect(lakeNames[9]).toBe(lakes[0]!.name);
  });

  it('selects sparse theology-grounded sacred natural sites (including volcanoes & shared frontier peaks) without blanket-tagging communion forests', () => {
    const rows = 6;
    const cols = 10;
    const cellCount = rows * cols;
    const stepDeg = 0.45;
    const vertexLon = new Float32Array((rows + 1) * (cols + 1));
    const vertexLat = new Float32Array((rows + 1) * (cols + 1));
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const vid = r * (cols + 1) + c;
        vertexLon[vid] = c * stepDeg;
        vertexLat[vid] = r * stepDeg;
      }
    }
    const cellLon = new Float32Array(cellCount);
    const cellLat = new Float32Array(cellCount);
    const cellVertexIds = new Uint32Array(cellCount * 4);
    const cellVertexOffsets = new Uint32Array(cellCount + 1);
    const nbOffsets = new Uint32Array(cellCount + 1);
    const nbIds: number[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cid = r * cols + c;
        const off = cid * 4;
        cellVertexOffsets[cid] = off;
        const v00 = r * (cols + 1) + c;
        cellVertexIds[off] = v00;
        cellVertexIds[off + 1] = v00 + 1;
        cellVertexIds[off + 2] = v00 + (cols + 1) + 1;
        cellVertexIds[off + 3] = v00 + (cols + 1);
        cellLon[cid] = (c + 0.5) * stepDeg;
        cellLat[cid] = (r + 0.5) * stepDeg;

        nbOffsets[cid] = nbIds.length;
        if (r > 0) nbIds.push((r - 1) * cols + c);
        if (r < rows - 1) nbIds.push((r + 1) * cols + c);
        if (c > 0) nbIds.push(r * cols + (c - 1));
        if (c < cols - 1) nbIds.push(r * cols + (c + 1));
      }
    }
    cellVertexOffsets[cellCount] = cellCount * 4;
    nbOffsets[cellCount] = nbIds.length;

    const forestBiomeId = BIOMES.indexOf('temperate-deciduous-forest');
    const grassBiomeId = BIOMES.indexOf('temperate-grassland');
    const biomeId = new Uint8Array(cellCount).fill(forestBiomeId);
    const elevationMeters = new Float32Array(cellCount).fill(180);
    const waterbodyId = new Int32Array(cellCount).fill(-1);
    const polityId = new Uint16Array(cellCount).fill(1);
    const religionId = new Uint16Array(cellCount);

    // West half (cols 0..4): Religion 1 (doctrinal communion, Weave-style)
    // East half (cols 5..9): Religion 2 (animism with Sacred Groves + Highland Sanctuaries)
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        religionId[r * cols + c] = c < 5 ? 1 : 2;
      }
    }

    // Commanding shared peak on border at (row 2, col 5) neighbored by col 4 (rel 1) & col 6 (rel 2)
    const sharedPeakCell = 2 * cols + 5;
    elevationMeters[sharedPeakCell] = 3600;
    biomeId[sharedPeakCell] = grassBiomeId;

    // Active volcano inside animist zone at (row 4, col 8)
    const volcCell = 4 * cols + 8;
    elevationMeters[volcCell] = 2900;
    biomeId[volcCell] = grassBiomeId;

    const state = {
      meta: {
        worldSeed: 901,
        planetRadiusMeters: EARTH_RADIUS_METERS,
        bounds: { minLon: 0, minLat: 0, maxLon: cols * stepDeg, maxLat: rows * stepDeg },
      },
      cultures: [{ id: 1, name: 'Vael', namebaseId: 'nb1' }],
      namebases: [{ id: 'nb1', name: 'Test', minLength: 4, maxLength: 7, d: '', repeatableLetters: 'lrs', words: ['kalyug', 'sylva', 'ash', 'varn'] }],
      settlements: [
        { id: 101, name: 'KalyugHearth', cellId: 2 * cols + 3, lon: cellLon[2 * cols + 3]!, lat: cellLat[2 * cols + 3]!, cultureId: 1 },
        { id: 102, name: 'GroveHearth', cellId: 1 * cols + 7, lon: cellLon[1 * cols + 7]!, lat: cellLat[1 * cols + 7]!, cultureId: 1 },
      ],
      religions: [
        {
          id: 1,
          name: 'Weave of Kalyug',
          form: 'communion',
          tenets: ['Shared Chorus', 'Consensus Rites'],
          deities: [{ id: 'd1', name: 'First Harmony', kind: 'deity', sphere: 'Shared Mind & Consensus', rank: 'supreme' }],
          centerSettlementId: 101,
          holySiteSettlementIds: [],
          colorHex: '#3e7db0',
        },
        {
          id: 2,
          name: 'Old Root Ways',
          form: 'animism',
          tenets: ['Sacred Landmarks', 'Sacred Groves'],
          deities: [{ id: 'd2', name: 'Sap Mother', kind: 'spirit', sphere: 'Groves & Roots', rank: 'supreme' }],
          centerSettlementId: 102,
          holySiteSettlementIds: [],
          colorHex: '#4e9a62',
        },
      ],
      rivers: [],
      volcanoes: [
        {
          id: 55,
          name: 'Ashspire',
          kind: 'stratovolcano',
          activity: 'active',
          tectonicSetting: 'subduction-arc',
          cellId: volcCell,
          lon: cellLon[volcCell]!,
          lat: cellLat[volcCell]!,
          elevationMeters: 2900,
          plateId: 1,
        },
      ],
      waterbodies: [],
      mesh: {
        cellCount,
        cellLon,
        cellLat,
        cellVertexOffsets,
        cellVertexIds,
        vertexLon,
        vertexLat,
        cellNeighborOffsets: nbOffsets,
        cellNeighborIds: new Uint32Array(nbIds),
      },
      cells: {
        elevationMeters,
        waterbodyId,
        biomeId,
        polityId,
        provinceId: new Uint16Array(cellCount).fill(1),
        municipalityId: new Uint16Array(cellCount).fill(1),
        religionId,
        cultureId: new Uint16Array(cellCount).fill(1),
      },
    } as unknown as WorldState;

    const { naturalLandmarks, volcanoSacredReligionIds } = extractNaturalLandmarks(state);
    const forests = naturalLandmarks.filter((n) => n.kind === 'forest');

    // Doctrinal communion faith must NEVER blanket-mark ordinary forests inside its borders
    const sacredForRel1 = naturalLandmarks.filter(
      (n) => n.sacredReligionIds?.includes(1) || n.sacredReligionId === 1,
    );
    expect(sacredForRel1.length).toBeLessThanOrEqual(1);
    expect(forests.filter((f) => f.sacredReligionIds?.includes(1))).toHaveLength(0);

    // Animist Sacred Groves faith stays bounded (<= 2 sites on this 30-cell domain) & only sacred woods carry 'Grove'/'Sacred Wood'/'Sanctuary Wood'
    const sacredForestsRel2 = forests.filter((f) => f.sacredReligionIds?.includes(2));
    expect(sacredForestsRel2.length).toBeGreaterThanOrEqual(1);
    expect(sacredForestsRel2.length).toBeLessThanOrEqual(2);
    const ordinaryForests = forests.filter((f) => !(f.sacredReligionIds?.length));
    expect(ordinaryForests.length).toBeGreaterThanOrEqual(2);
    for (const f of ordinaryForests) {
      expect(f.name).not.toMatch(/\b(Grove|Sacred Wood|Sanctuary Wood)\b/);
    }

    // Active volcano or border peak can be venerated (and border peak shares 2 religions when both qualify)
    const peak = naturalLandmarks.find((n) => n.kind === 'peak')!;
    const totalRel2Sacred =
      naturalLandmarks.filter((n) => n.sacredReligionIds?.includes(2)).length +
      ((volcanoSacredReligionIds[55] ?? []).includes(2) ? 1 : 0);
    expect(totalRel2Sacred).toBeGreaterThanOrEqual(1);
    expect(totalRel2Sacred).toBeLessThanOrEqual(3);
    expect(peak.sacredReligionIds?.length ?? 0).toBeLessThanOrEqual(2);
  });

  it('avoids volcano name collisions and uses only landform-appropriate generics for lakes, peaks, and forests', () => {
    const forestBiomeId = BIOMES.indexOf('temperate-deciduous-forest');
    const grassBiomeId = BIOMES.indexOf('temperate-grassland');
    const rows = 4;
    const cols = 4;
    const cellCount = rows * cols;
    const vertexLon = new Float32Array((rows + 1) * (cols + 1));
    const vertexLat = new Float32Array((rows + 1) * (cols + 1));
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        vertexLon[r * (cols + 1) + c] = c;
        vertexLat[r * (cols + 1) + c] = r;
      }
    }
    const cellLon = new Float32Array(cellCount);
    const cellLat = new Float32Array(cellCount);
    const cellVertexIds = new Uint32Array(cellCount * 4);
    const cellVertexOffsets = new Uint32Array(cellCount + 1);
    const nbOffsets = new Uint32Array(cellCount + 1);
    const nbIds: number[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cid = r * cols + c;
        const off = cid * 4;
        cellVertexOffsets[cid] = off;
        const v00 = r * (cols + 1) + c;
        cellVertexIds[off] = v00;
        cellVertexIds[off + 1] = v00 + 1;
        cellVertexIds[off + 2] = v00 + cols + 2;
        cellVertexIds[off + 3] = v00 + cols + 1;
        cellLon[cid] = c + 0.5;
        cellLat[cid] = r + 0.5;
        nbOffsets[cid] = nbIds.length;
        if (r > 0) nbIds.push((r - 1) * cols + c);
        if (r < rows - 1) nbIds.push((r + 1) * cols + c);
        if (c > 0) nbIds.push(r * cols + (c - 1));
        if (c < cols - 1) nbIds.push(r * cols + (c + 1));
      }
    }
    cellVertexOffsets[cellCount] = cellCount * 4;
    nbOffsets[cellCount] = nbIds.length;

    const elevationMeters = new Float32Array(cellCount).fill(140);
    elevationMeters[3 * cols + 3] = 2400; // Peak away from volcano at (0,0)
    const waterbodyId = new Int32Array(cellCount).fill(-1);
    waterbodyId[1 * cols + 1] = 10;
    waterbodyId[1 * cols + 2] = 10;
    const biomeId = new Uint8Array(cellCount).fill(grassBiomeId);
    for (const c of [2 * cols + 0, 2 * cols + 1, 2 * cols + 2, 3 * cols + 0, 3 * cols + 1]) {
      biomeId[c] = forestBiomeId;
    }

    const baseState = {
      meta: {
        worldSeed: 909,
        planetRadiusMeters: EARTH_RADIUS_METERS,
        bounds: { minLon: 0, minLat: 0, maxLon: cols, maxLat: rows },
      },
      cultures: [{ id: 1, name: 'Highlanders', namebaseId: 'nb1' }],
      namebases: [
        {
          id: 'nb1',
          name: 'Test',
          minLength: 4,
          maxLength: 7,
          d: '',
          repeatableLetters: 'lrns',
          words: ['kald', 'veln', 'mora', 'tarn', 'sylva', 'thyr'],
        },
      ],
      religions: [],
      settlements: [],
      volcanoes: [],
      waterbodies: [{ id: 10, kind: 'freshwater-lake', polygonRings: [] }],
      mesh: {
        cellCount,
        cellLon,
        cellLat,
        cellVertexOffsets,
        cellVertexIds,
        vertexLon,
        vertexLat,
        cellNeighborOffsets: nbOffsets,
        cellNeighborIds: new Uint32Array(nbIds),
      },
      cells: {
        elevationMeters,
        waterbodyId,
        biomeId,
        polityId: new Uint16Array(cellCount).fill(1),
        provinceId: new Uint16Array(cellCount).fill(1),
        municipalityId: new Uint16Array(cellCount).fill(1),
        religionId: new Uint16Array(cellCount).fill(0),
        cultureId: new Uint16Array(cellCount).fill(1),
      },
    } as unknown as WorldState;

    const firstPass = extractNaturalLandmarks(baseState);
    const firstPeakName = firstPass.naturalLandmarks.find((n) => n.kind === 'peak')!.name;

    const collidedState = {
      ...baseState,
      volcanoes: [
        {
          id: 1,
          name: firstPeakName,
          kind: 'stratovolcano',
          activity: 'active',
          tectonicSetting: 'subduction-arc',
          cellId: 0,
          lon: cellLon[0]!,
          lat: cellLat[0]!,
          elevationMeters: 2100,
          plateId: 1,
        },
      ],
    } as unknown as WorldState;

    const secondPass = extractNaturalLandmarks(collidedState);
    const volcanoNames = new Set(collidedState.volcanoes.map((v) => v.name));
    for (const nl of secondPass.naturalLandmarks) {
      expect(volcanoNames.has(nl.name)).toBe(false);
      if (nl.kind === 'lake') {
        expect(nl.name).toMatch(/\b(Lake|Mere|Tarn|Loch)\b/);
        expect(nl.name).not.toMatch(/\b(Mount|Peak|Crag|Caldera|Fissure|Forest)\b/);
      } else if (nl.kind === 'peak') {
        expect(nl.name).toMatch(/\b(Mount|Peak|Crag|Spire|Horn|Tor)\b/);
        expect(nl.name).not.toMatch(/\b(Lake|Mere|Tarn|Loch|Forest|Grove)\b/);
      } else if (nl.kind === 'forest') {
        expect(nl.name).toMatch(/\b(Forest|Wood|Weald|Timberland)\b/);
        expect(nl.name).not.toMatch(/\b(Lake|Mere|Mount|Caldera)\b/);
      }
    }
  });

  it('keeps contiguous physical forests unified across realm borders and indexes them in every overlapping realm', () => {
    const forestBiomeId = BIOMES.indexOf('temperate-deciduous-forest');
    const rows = 2;
    const cols = 4;
    const cellCount = rows * cols;
    const stepDeg = 0.25;
    const vertexLon = new Float32Array((rows + 1) * (cols + 1));
    const vertexLat = new Float32Array((rows + 1) * (cols + 1));
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        vertexLon[r * (cols + 1) + c] = c * stepDeg;
        vertexLat[r * (cols + 1) + c] = r * stepDeg;
      }
    }
    const cellLon = new Float32Array(cellCount);
    const cellLat = new Float32Array(cellCount);
    const cellVertexIds = new Uint32Array(cellCount * 4);
    const cellVertexOffsets = new Uint32Array(cellCount + 1);
    const nbOffsets = new Uint32Array(cellCount + 1);
    const nbIds: number[] = [];
    const polityId = new Uint16Array(cellCount);
    const provinceId = new Uint16Array(cellCount);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cid = r * cols + c;
        const off = cid * 4;
        cellVertexOffsets[cid] = off;
        const v00 = r * (cols + 1) + c;
        cellVertexIds[off] = v00;
        cellVertexIds[off + 1] = v00 + 1;
        cellVertexIds[off + 2] = v00 + cols + 2;
        cellVertexIds[off + 3] = v00 + cols + 1;
        cellLon[cid] = (c + 0.5) * stepDeg;
        cellLat[cid] = (r + 0.5) * stepDeg;
        // West half in Polity 1 / Province 1, East half in Polity 2 / Province 2
        polityId[cid] = c < 2 ? 1 : 2;
        provinceId[cid] = c < 2 ? 1 : 2;
        nbOffsets[cid] = nbIds.length;
        if (r > 0) nbIds.push((r - 1) * cols + c);
        if (r < rows - 1) nbIds.push((r + 1) * cols + c);
        if (c > 0) nbIds.push(r * cols + (c - 1));
        if (c < cols - 1) nbIds.push(r * cols + (c + 1));
      }
    }
    cellVertexOffsets[cellCount] = cellCount * 4;
    nbOffsets[cellCount] = nbIds.length;

    const state = {
      meta: {
        worldSeed: 515,
        planetRadiusMeters: EARTH_RADIUS_METERS,
        bounds: { minLon: 0, minLat: 0, maxLon: cols * stepDeg, maxLat: rows * stepDeg },
      },
      polities: [
        { id: 1, name: 'Westwood', capitalSettlementId: 1 },
        { id: 2, name: 'Eastmark', capitalSettlementId: 2 },
      ],
      provinces: [
        { id: 1, name: 'West Marches', polityId: 1, seatSettlementId: 1 },
        { id: 2, name: 'East Marches', polityId: 2, seatSettlementId: 2 },
      ],
      municipalities: [],
      settlements: [
        { id: 1, name: 'Weston', polityId: 1, cultureId: 1, cellId: 0, lon: cellLon[0]!, lat: cellLat[0]!, population: 5000, administrativeTier: 'capital' },
        { id: 2, name: 'Easton', polityId: 2, cultureId: 1, cellId: 3, lon: cellLon[3]!, lat: cellLat[3]!, population: 5000, administrativeTier: 'capital' },
      ],
      cultures: [{ id: 1, name: 'Borderlanders', namebaseId: 'nb1' }],
      namebases: [{ id: 'nb1', name: 'Test', minLength: 4, maxLength: 7, d: '', repeatableLetters: 'lrns', words: ['arden', 'veln', 'bram', 'wold'] }],
      religions: [],
      volcanoes: [],
      waterbodies: [],
      rivers: [],
      mesh: {
        cellCount,
        cellLon,
        cellLat,
        cellVertexOffsets,
        cellVertexIds,
        vertexLon,
        vertexLat,
        cellNeighborOffsets: nbOffsets,
        cellNeighborIds: new Uint32Array(nbIds),
      },
      cells: {
        elevationMeters: new Float32Array(cellCount).fill(210),
        waterbodyId: new Int32Array(cellCount).fill(-1),
        biomeId: new Uint8Array(cellCount).fill(forestBiomeId),
        tempMeanC: new Float32Array(cellCount).fill(12),
        precipMm: new Float32Array(cellCount).fill(950),
        seismicHazard: new Uint8Array(cellCount).fill(0),
        polityId,
        provinceId,
        municipalityId: new Uint16Array(cellCount).fill(0),
        religionId: new Uint16Array(cellCount).fill(0),
        cultureId: new Uint16Array(cellCount).fill(1),
      },
    } as unknown as WorldState;

    const { naturalLandmarks } = extractNaturalLandmarks(state);
    const forests = naturalLandmarks.filter((n) => n.kind === 'forest');
    expect(forests).toHaveLength(1);
    expect(forests[0]!.polityIds).toEqual(expect.arrayContaining([1, 2]));

    const polityGeo = computePolityGeoSummaries(state);
    const summaries = computeTerritoryGeographySummaries(state, polityGeo, naturalLandmarks);
    expect(summaries['polity:1']?.naturalLandmarkIds).toContain(forests[0]!.id);
    expect(summaries['polity:2']?.naturalLandmarkIds).toContain(forests[0]!.id);
  });

  it('computes spherical ring area with latitude scaling and interior holes, giving distinct areas to equal-cell forests', () => {
    // 1x1 deg square at equator: R^2 * dLon * (sin(1) - sin(0)) ~= 12,364 km^2
    const eqRing = [0, 0, 1, 0, 1, 1, 0, 1];
    const eqArea = computeRingsAreaKm2([eqRing], EARTH_RADIUS_METERS);
    expect(eqArea).toBeGreaterThan(12_250);
    expect(eqArea).toBeLessThan(12_450);

    // 1x1 deg square centered near 60 deg N scales roughly by cos(60) = 0.5
    const hiRing = [0, 59.5, 1, 59.5, 1, 60.5, 0, 60.5];
    const hiArea = computeRingsAreaKm2([hiRing], EARTH_RADIUS_METERS);
    expect(hiArea).toBeGreaterThan(6_050);
    expect(hiArea).toBeLessThan(6_300);

    // Interior CW hole subtracts accurately from outer CCW ring
    const cwHole = [0.25, 0.25, 0.25, 0.75, 0.75, 0.75, 0.75, 0.25];
    const withHoleArea = computeRingsAreaKm2([eqRing, cwHole], EARTH_RADIUS_METERS);
    expect(withHoleArea).toBeLessThan(eqArea * 0.78);
    expect(withHoleArea).toBeGreaterThan(eqArea * 0.72);

    // Two 2-cell forests with different cell geometry and latitude yield distinct areaKm2
    const forestBiomeId = BIOMES.indexOf('temperate-deciduous-forest');
    const grassBiomeId = BIOMES.indexOf('temperate-grassland');
    const nr = 4;
    const nc = 3;
    const nCells = (nr - 1) * (nc - 1); // 6 cells (3 rows x 2 cols)
    const gridLon = [0, 1, 3]; // col 0 = 1 deg wide, col 1 = 2 deg wide
    const gridLat = [5, 6, 30, 60]; // row 0 = 1 deg at ~5.5N, row 2 = 30 deg at 30..60N
    const gVLon = new Float32Array(nr * nc);
    const gVLat = new Float32Array(nr * nc);
    for (let r = 0; r < nr; r++) {
      for (let c = 0; c < nc; c++) {
        gVLon[r * nc + c] = gridLon[c]!;
        gVLat[r * nc + c] = gridLat[r]!;
      }
    }
    const cLon = new Float32Array(nCells);
    const cLat = new Float32Array(nCells);
    const cVIds = new Uint32Array(nCells * 4);
    const cVOff = new Uint32Array(nCells + 1);
    const nbOff = new Uint32Array(nCells + 1);
    const nbIds: number[] = [];
    const rowsN = nr - 1;
    const colsN = nc - 1;
    for (let r = 0; r < rowsN; r++) {
      for (let c = 0; c < colsN; c++) {
        const cid = r * colsN + c;
        cVOff[cid] = cid * 4;
        const v00 = r * nc + c;
        cVIds[cid * 4] = v00;
        cVIds[cid * 4 + 1] = v00 + 1;
        cVIds[cid * 4 + 2] = v00 + nc + 1;
        cVIds[cid * 4 + 3] = v00 + nc;
        cLon[cid] = (gridLon[c]! + gridLon[c + 1]!) * 0.5;
        cLat[cid] = (gridLat[r]! + gridLat[r + 1]!) * 0.5;
        nbOff[cid] = nbIds.length;
        if (r > 0) nbIds.push((r - 1) * colsN + c);
        if (r < rowsN - 1) nbIds.push((r + 1) * colsN + c);
        if (c > 0) nbIds.push(r * colsN + (c - 1));
        if (c < colsN - 1) nbIds.push(r * colsN + (c + 1));
      }
    }
    cVOff[nCells] = nCells * 4;
    nbOff[nCells] = nbIds.length;

    // Row 0 (cells 0,1) = south 2-cell forest; Row 1 (cells 2,3) = grassland barrier; Row 2 (cells 4,5) = north 2-cell forest
    const state = {
      meta: {
        worldSeed: 314,
        planetRadiusMeters: EARTH_RADIUS_METERS,
        bounds: { minLon: 0, minLat: 5, maxLon: 3, maxLat: 60 },
      },
      cultures: [{ id: 1, name: 'Test', namebaseId: 'nb1' }],
      namebases: [{ id: 'nb1', name: 'Test', minLength: 4, maxLength: 7, d: '', repeatableLetters: 'lrns', words: ['arden', 'bram', 'kald', 'meren'] }],
      religions: [],
      volcanoes: [],
      waterbodies: [],
      rivers: [],
      mesh: {
        cellCount: nCells,
        cellLon: cLon,
        cellLat: cLat,
        cellVertexOffsets: cVOff,
        cellVertexIds: cVIds,
        vertexLon: gVLon,
        vertexLat: gVLat,
        cellNeighborOffsets: nbOff,
        cellNeighborIds: new Uint32Array(nbIds),
      },
      cells: {
        elevationMeters: new Float32Array(nCells).fill(180),
        waterbodyId: new Int32Array(nCells).fill(-1),
        biomeId: new Uint8Array([
          forestBiomeId,
          forestBiomeId,
          grassBiomeId,
          grassBiomeId,
          forestBiomeId,
          forestBiomeId,
        ]),
        polityId: new Uint16Array(nCells).fill(1),
        provinceId: new Uint16Array(nCells).fill(1),
        municipalityId: new Uint16Array(nCells).fill(0),
        religionId: new Uint16Array(nCells).fill(0),
        cultureId: new Uint16Array(nCells).fill(1),
      },
    } as unknown as WorldState;

    const forests = extractNaturalLandmarks(state).naturalLandmarks.filter((n) => n.kind === 'forest');
    expect(forests).toHaveLength(2);
    expect(forests[0]!.areaKm2).not.toBe(forests[1]!.areaKm2);
  });

  it('avoids placing a forest anchor directly behind an occupied rural site or settlement cell', () => {
    const forestBiomeId = BIOMES.indexOf('temperate-deciduous-forest');
    const rows = 3;
    const cols = 3;
    const cellCount = rows * cols;
    const stepDeg = 0.25;
    const vertexLon = new Float32Array((rows + 1) * (cols + 1));
    const vertexLat = new Float32Array((rows + 1) * (cols + 1));
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        vertexLon[r * (cols + 1) + c] = c * stepDeg;
        vertexLat[r * (cols + 1) + c] = r * stepDeg;
      }
    }
    const cellLon = new Float32Array(cellCount);
    const cellLat = new Float32Array(cellCount);
    const cellVertexIds = new Uint32Array(cellCount * 4);
    const cellVertexOffsets = new Uint32Array(cellCount + 1);
    const nbOffsets = new Uint32Array(cellCount + 1);
    const nbIds: number[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cid = r * cols + c;
        const off = cid * 4;
        cellVertexOffsets[cid] = off;
        const v00 = r * (cols + 1) + c;
        cellVertexIds[off] = v00;
        cellVertexIds[off + 1] = v00 + 1;
        cellVertexIds[off + 2] = v00 + cols + 2;
        cellVertexIds[off + 3] = v00 + cols + 1;
        cellLon[cid] = (c + 0.5) * stepDeg;
        cellLat[cid] = (r + 0.5) * stepDeg;
        nbOffsets[cid] = nbIds.length;
        if (r > 0) nbIds.push((r - 1) * cols + c);
        if (r < rows - 1) nbIds.push((r + 1) * cols + c);
        if (c > 0) nbIds.push(r * cols + (c - 1));
        if (c < cols - 1) nbIds.push(r * cols + (c + 1));
      }
    }
    cellVertexOffsets[cellCount] = cellCount * 4;
    nbOffsets[cellCount] = nbIds.length;

    const state = {
      meta: {
        worldSeed: 616,
        planetRadiusMeters: EARTH_RADIUS_METERS,
        bounds: { minLon: 0, minLat: 0, maxLon: cols * stepDeg, maxLat: rows * stepDeg },
      },
      cultures: [{ id: 1, name: 'Test', namebaseId: 'nb1' }],
      namebases: [{ id: 'nb1', name: 'Test', minLength: 4, maxLength: 7, d: '', repeatableLetters: 'lrns', words: ['arden', 'bram', 'kald'] }],
      religions: [],
      settlements: [],
      ruralSites: [
        {
          id: 1,
          name: 'Uglichereyat Brewery',
          category: 'industry',
          kind: 'brewery',
          specialty: 'Ale',
          polityId: 1,
          provinceId: 1,
          cellId: 4, // geometric center of the 3x3 tract
          lon: cellLon[4]!,
          lat: cellLat[4]!,
        },
      ],
      volcanoes: [],
      waterbodies: [],
      rivers: [],
      mesh: {
        cellCount,
        cellLon,
        cellLat,
        cellVertexOffsets,
        cellVertexIds,
        vertexLon,
        vertexLat,
        cellNeighborOffsets: nbOffsets,
        cellNeighborIds: new Uint32Array(nbIds),
      },
      cells: {
        elevationMeters: new Float32Array(cellCount).fill(180),
        waterbodyId: new Int32Array(cellCount).fill(-1),
        biomeId: new Uint8Array(cellCount).fill(forestBiomeId),
        polityId: new Uint16Array(cellCount).fill(1),
        provinceId: new Uint16Array(cellCount).fill(1),
        municipalityId: new Uint16Array(cellCount).fill(0),
        religionId: new Uint16Array(cellCount).fill(0),
        cultureId: new Uint16Array(cellCount).fill(1),
      },
    } as unknown as WorldState;

    const forests = extractNaturalLandmarks(state).naturalLandmarks.filter((n) => n.kind === 'forest');
    expect(forests).toHaveLength(1);
    expect(forests[0]!.cellId).not.toBe(4);
  });
});
