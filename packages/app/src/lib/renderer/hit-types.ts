export type {
  HitBuildingDetails,
  HitCultureShare,
  HitLandmarkDetails,
  HitLanguageShare,
  HitRailServiceSummary,
  HitReligionShare,
  HitRiverMeta,
  HitRiverMouthKind,
  HitSubstrateCulture,
  HitTestResult,
  HitWardDetails,
} from '@fantasy-maps/core';
import type { MapStyleSpec } from '../map-style/types.js';
import type { ViewportCamera } from './camera.js';
import type { HtmlOverlayPlacement } from './html-focus-overlay.js';

export type { HtmlOverlayPlacement };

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
  hasFreshVisibleSymbols?(): boolean;
  drawnNameBoxAt(lon: number, lat: number): DrawnNameBox | null;
  renderFrame(nowMs?: number): void;
  destroy(): void;
}
