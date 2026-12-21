// `ActiveDrag`, `Subject`, `SubjectKind`, `FeatureInspectorProps`, `pendingFeatureInspectorProps`.
import type { HitTestResult } from '../../renderer/hit-types.js';
import type { Point } from '../../inspector-drag.js';
import type { MapA11yFeature } from '../../map-a11y/model.js';
import type { InspectedTerritory, WorldStudioStore } from '../../worldStore.svelte.js';

export interface ActiveDrag {
  pointerId: number;
  captureTarget: HTMLElement;
  fromHandle: boolean;
  startX: number;
  startY: number;
  originLeft: number;
  originTop: number;
  baseLeft: number;
  baseTop: number;
  currentLeft: number;
  currentTop: number;
  width: number;
  height: number;
  vpWidth: number;
  vpHeight: number;
  moved: boolean;
}

export type SubjectKind =
  | 'realm'
  | 'province'
  | 'municipality'
  | 'settlement'
  | 'rural-site'
  | 'peri-urban'
  | 'ward'
  | 'landmark'
  | 'building'
  | 'river'
  | 'waterfall'
  | 'route'
  | 'volcano'
  | 'natural-landmark'
  | 'open-ground'
  | 'water'
  | 'loading';

export type Subject = {
  kind: SubjectKind;
  icon: string | null;
  isAirship?: boolean;
  swatchHex?: string;
  title: string;
  kicker: string | null;
};

/** What FeatureInspector.svelte is given. */
export type FeatureInspectorProps = {
  store: WorldStudioStore;
  hit: HitTestResult | null;
  feature?: MapA11yFeature | null;
  territory?: InspectedTerritory | null;
  forcedVolcanoId?: number | null;
  forcedNaturalLandmarkId?: string | null;
  onclose: () => void;
  onkeydown?: (e: KeyboardEvent) => void;
  clearBadge?: boolean;
  customPos?: Point | null;
  onPositionChange?: (pos: Point) => void;
  onResetPosition?: () => void;
  onAnnounceMove?: (message: string) => void;
  onHoverWard?: (ward: { settlementId: number; wardId: string } | null) => void;
  el?: HTMLElement;
};

/** The props of the FeatureInspector being made: set by `createFeatureInspectorView` just before it makes one, read by the class as its first field. */
export const pendingFeatureInspectorProps: { now: FeatureInspectorProps | undefined } = {
  now: undefined,
};
