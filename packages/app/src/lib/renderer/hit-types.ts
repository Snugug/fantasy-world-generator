import type {
  Biome,
  CityBuildingKind,
  CityGroundKind,
  Culture,
  InstitutionKind,
  InstitutionScale,
  Language,
  Municipality,
  Polity,
  Province,
  RailServiceKind,
  RailServicePattern,
  Religion,
  River,
  RiverMouthKind,
  Route,
  RuralLandUseKind,
  RuralSite,
  SeismicHazardLevel,
  Settlement,
  TradeGood,
  UrbanDensity,
  Volcano,
  WardCultureTag,
  WardLandUse,
  Waterfall,
  WealthStratum,
} from '@fantasy-maps/core';
import type { MapStyleSpec } from '../map-style/types.js';
import type { ViewportCamera } from './camera.js';
import type { HtmlOverlayPlacement } from './html-focus-overlay.js';

export type { HtmlOverlayPlacement };

export interface HitWardDetails {
  id: string;
  name: string;
  landUse: WardLandUse;
  wealth: WealthStratum;
  density: UrbanDensity;
  cultureTag?: WardCultureTag;
  cultureId?: number;
}

export interface HitLandmarkDetails {
  institutionId: string;
  kind: InstitutionKind;
  localizedLabel: string;
  scale: InstitutionScale;
  ruined?: boolean;
}

export interface HitBuildingDetails {
  id: number;
  kind: CityBuildingKind;
  wardId: string;
  heightClass: 1 | 2 | 3;
}

export interface HitRailServiceSummary {
  id: number;
  kind: RailServiceKind;
  pattern: RailServicePattern;
  colorHex: string;
  trainsPerDay: number;
  stationIds: number[];
  stationNames: string[];
  totalDistanceKm: number;
}

export interface HitRiverMeta {
  lengthKm: number;
  approxWidthM: number;
  mouthKind: 'ocean' | 'freshwater-lake' | 'saltwater-lake' | 'confluence';
  mouthForm?: RiverMouthKind;
  confluenceRiverName?: string;
  tributaryCount: number;
  channelCount?: number;
  settlementIds: number[];
}

export interface HitTestResult {
  lon: number;
  lat: number;
  cellId: number;
  elevationMeters: number;
  tempMeanC: number;
  precipMm: number;
  biome: Biome;
  waterbodyKind?: 'ocean' | 'freshwater-lake' | 'saltwater-lake';
  waterbodyId?: number;
  polity: Polity | null;
  province: Province | null;
  municipality: Municipality | null;
  culture: Culture | null;
  /** Ordered living cultures present at this place (settlements and open ground). */
  cultures: Array<{ culture: Culture; share: number }>;
  /** Contiguous precursor or conquered former culture on this cell (when present). */
  substrateCulture: { culture: Culture; strength: number } | null;
  religion: Religion | null;
  secondaryReligion: { religion: Religion; share: number } | null;
  /** Ordered faiths present at this place (unbounded breakdown for both settlements and open ground). */
  religions: Array<{ religion: Religion; share: number }>;
  /** Ordered spoken languages present at this place (settlements and open ground). */
  languages: Array<{ language: Language; share: number }>;
  settlement: Settlement | null;
  ward: HitWardDetails | null;
  landmark: HitLandmarkDetails | null;
  building: HitBuildingDetails | null;
  river: River | null;
  riverMeta?: HitRiverMeta;
  waterfall: Waterfall | null;
  route: Route | null;
  volcano: Volcano | null;
  ruralLandUse: RuralLandUseKind;
  ruralSite: RuralSite | null;
  periUrbanKind: CityGroundKind | null;
  periUrbanLabel: string | null;
  periUrbanForm: string | null;
  periUrbanGood: TradeGood | null;
  seismicHazard: number;
  seismicHazardLevel: SeismicHazardLevel;
  tectonicPlateName: string | null;
  /** For a railway: what the train services over it carry (passengers, goods), each kind once. */
  routeServiceKinds?: RailServiceKind[];
  /** For a railway: whether an express (`pattern: 'express'`) runs over it. */
  routeHasExpress?: boolean;
  /** For a railway: ordered services running over this stretch with palette colors matching tiles. */
  railServices?: HitRailServiceSummary[];
}

export interface VisibleSymbolHit {
  /** Geographic coordinates of the drawn symbol's anchor. */
  lon: number;
  lat: number;
  /** Screen coordinates of the drawn symbol's anchor, CSS px. */
  anchorScreenX: number;
  anchorScreenY: number;
  /** Raw shader symbol category. */
  category: number;
  /** Clickable feature kind represented by this symbol. */
  kind: 'realm' | 'city' | 'ward' | 'landmark' | 'rural-site' | 'natural-landmark' | 'volcano';
  /** Style layer source that rendered this symbol. */
  source: string;
}

/** A drawn label's box on screen, CSS px. */
export interface DrawnNameBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface HighlightRingStyle {
  fillColor?: [number, number, number, number];
  casingColor?: [number, number, number, number];
  lineColor?: [number, number, number, number];
  casingWidthPx?: number;
  lineWidthPx?: number;
}

/** Minimal renderer interface consumed by `WorldStudioStore`, `MapViewport`, and `MapInspector`. */
export interface MapRendererLike {
  readonly camera: ViewportCamera;
  getStyle(): MapStyleSpec;
  setStyle(nextStyle: MapStyleSpec): void;
  setPlanetRadiusMeters(radiusMeters: number): void;
  setHighlightRing(ringLonLat: readonly number[] | null, style?: HighlightRingStyle): void;
  setLayerVisibility(layerId: string, visible: boolean): void;
  setLayerOpacity(layerId: string, opacity: number): void;
  syncHtmlFocusOverlay(element: HTMLElement): boolean;
  setHtmlFocusOverlay(placement: HtmlOverlayPlacement | null): void;
  queryVisibleSymbolAt(sx: number, sy: number, extraPadPx?: number): VisibleSymbolHit | null;
  drawnNameBoxAt(lon: number, lat: number): DrawnNameBox | null;
  renderFrame(nowMs?: number): void;
  destroy(): void;
}
