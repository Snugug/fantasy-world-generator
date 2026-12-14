export type RiverMouthKind = 'confluence' | 'simple' | 'estuary' | 'ria' | 'delta' | 'lake';

export type RiverChannelKind = 'island-split' | 'anabranch' | 'braid' | 'delta';

export type RiverIslandKind = 'alluvial' | 'gravel-bar' | 'delta-lobe';

export type WaterfallKind = 'plunge' | 'cataract' | 'cascade' | 'rapids';

export interface RiverChannel {
  kind: RiverChannelKind;
  coordinates: Float32Array;
  /** Local channel flux (conserved across splits: sum of branches equals parent flux). */
  dischargeAtVertex: Float32Array;
  /** Calibrated bankfull width in meters at each vertex. */
  widthMetersAtVertex: Float32Array;
  /** 0..1 freshwater-to-ocean/lake color blend near mouths. */
  mouthBlendAtVertex?: Float32Array;
  /** -1 when rejoining the river; 0 for ocean; >= 1 for lakes. */
  mouthWaterbodyId: number;
  /** [leftBankPt, rightBankPt] where an ocean/lake distributary crosses the fractal coastline. */
  mouthOpeningSpan?: [[number, number], [number, number]];
  /** Whether boats and river trade routes can navigate this channel. */
  navigable: boolean;
}

export interface RiverWaterPolygon {
  /** Closed outer bank ring as flat [lon, lat, ...] (CCW). */
  outerRing: Float32Array;
  /** Per-vertex mouthBlend (0..1) aligned 1:1 with outerRing vertices. */
  outerMouthBlend: Float32Array;
  /** Target color for mouthBlend=1: 0 = ocean, 1 = freshwater-lake, 2 = saltwater-lake. */
  mouthTarget: 0 | 1 | 2;
  /** Strictly disjoint enclosed dry-land islands / gravel bars (CW closed rings as flat [lon, lat, ...]). */
  islands: Float32Array[];
  /** Substrate classification aligned 1:1 with `islands`. */
  islandKinds: RiverIslandKind[];
}

export interface River {
  id: number;
  name: string;
  coordinates: Float32Array;
  /** Cumulative basin discharge (monotonically non-decreasing along main stem). */
  dischargeAtVertex: Float32Array;
  /** Calibrated physical bankfull width in meters at each vertex. */
  widthMetersAtVertex?: Float32Array;
  /** 0..1 freshwater-to-ocean/lake color blend near mouths. */
  mouthBlendAtVertex?: Float32Array;
  /** -1 for tributaries ending at a confluence; 0 for ocean; >= 1 for lakes. */
  mouthWaterbodyId: number;
  mouthKind?: RiverMouthKind;
  /** Exact coastline opening [leftBankPt, rightBankPt] for ocean/lake mouth coastline clipping. */
  mouthOpeningSpan?: [[number, number], [number, number]];
  /** Waterbody ID of the lake from which this river originates (if lake-fed). */
  sourceLakeWaterbodyId?: number;
  /** Exact shoreline opening [leftBankPt, rightBankPt] where a lake outflow exits the lake. */
  sourceOpeningSpan?: [[number, number], [number, number]];
  /** Directed confluence link into parent river (present iff mouthWaterbodyId === -1). */
  parentRiverId?: number;
  confluenceVertexIndex?: number;
  /** Secondary split/rejoin channels, braided threads, and delta distributaries. */
  channels?: RiverChannel[];
  /** Explicit asymmetric bank polygons for wide trunks, estuaries, rias, splits, braids, and deltas. */
  waterPolygons?: RiverWaterPolygon[];
  pinned: boolean;
}

export interface Waterfall {
  id: number;
  name: string;
  riverId: number;
  vertexIndex: number;
  lon: number;
  lat: number;
  /** Downstream flow bearing in radians (east = 0, north = pi/2). */
  bearingRad: number;
  dropMeters: number;
  discharge: number;
  widthMeters: number;
  kind: WaterfallKind;
  /** True for major plunge/cataract falls that terminate upstream boat navigation. */
  blocksNavigation: boolean;
}
