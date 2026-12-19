import type { Pt2 } from './clip-polygon-to-rect.js';
import type { StationThroat } from './split-at-throat.js';
import type { CityRailApproach, CityRailServicePath, RealizedSettlementGeometry } from '@fantasy-maps/core';

/** How one city bears on a macro transit source's lines in a tile (lengths in tile units). */
export interface ActiveCityHub {
  settlementId: number;
  lon: number;
  lat: number;
  originX: number;
  originY: number;
  scale: number;
  roadHandOffR: number;
  /** Realized dry-bank inhabited urban hull polygon in tile space (from `urban-pad`), or null if absent. */
  urbanHull: Pt2[] | null;
  urbanHullBox: [number, number, number, number] | null;
  /** Optional secondary handoff disk centered on realized urban bounds when asymmetric/single-banked. */
  realizedCenterX: number;
  realizedCenterY: number;
  realizedCoreR: number;
  hubShiftX: number;
  hubShiftY: number;
  deflectR: number;
  maxInfluence: number;
  hasHub: boolean;
  /** The station's throat, for rail drawn for it; null where it has none (or for other sources). */
  throat: StationThroat | null;
  /** The station proper in tile units, for regional roads (routes), which are never drawn across it; null where there is none. */
  station: Pt2[] | null;
  /** Train services' ways along the station's own tracks (rail-services), and the services they hold. */
  servicePaths: CityRailServicePath[] | null;
  /** Whether the station's own tracks may be told apart in this tile (its paths on them drawn); its paths on the goods branch and depot are drawn regardless. */
  stationPathsShown: boolean;
  /** Each service's band on the open line at the station's throat ends (openLineEndBands). */
  openEnds: ReadonlyMap<string, Array<[number, number]>>;
  servicesOnTracks: Set<number>;
  /** Authoritative throat end ('a' | 'b') per incoming rail route id from Rust station layout. */
  routeEnds: Readonly<Record<number, 'a' | 'b'>> | null;
  /** Authoritative Rust-solved dry minimum-radius approach curves keyed by route id, when matching throat ends. */
  railApproaches: ReadonlyMap<number, CityRailApproach> | null;
  /** Realized settlement geometry for local quay/plaza/station-outline rail guard indexing. */
  geom: RealizedSettlementGeometry | null;
}
